"""アダプタの共通インターフェース。CLI ごとにこれを実装し、adapters/__init__.py の ADAPTERS に登録する。

設計は docs/design/agent-workflow.md §3.4。アダプタは `ctx.send()` でイベントを流し、TaskManager がそれを1つずつ読む：

  say(text) / progress(pct, step) / question(key, kind, text, options, allow_text, detail)
  usage(input, output, cache_write, cache_read, total)  … そのターンに増えた分
  turn_end(final_text, ok)                              … 1ターンの終わり
  error(message) / exited(code)

操作は start / prompt / answer / cancel / close。実行の仕方が「最後まで走って結果を返す」だけの CLI
（claude-code の stream-json 直接起動）は `run()` を実装すればよい（RunAdapter）。
"""
from __future__ import annotations

import abc
import asyncio
import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

SAY_LIMIT = 60


def short(text: str, limit: int = SAY_LIMIT) -> str:
    """吹き出し用に短くする（改行は空白に）。"""
    t = " ".join(text.split())
    return t if len(t) <= limit else t[: limit - 1] + "…"


#: エージェントの能力（welcome の agents[].capabilities）。設定の [agents.<id>.capabilities] で上書きできる。
#:   permission_requests: 権限の確認（ACP の session/request_permission）を送ってくる
#:   clarify:             QUESTION: / CHOICES: の規約に従って確認の質問を書ける（プロンプトに規約を付ける）
#:   resume:              閉じたあとにセッションを再開できる（ACP の session/load）
#:   usage:               消費トークンを報告する
#:   mid_turn_input:      ターンの途中で入力（割り込み）を受け付ける
#:   multi_turn:          同じプロセスで次のターンを送れる（差し戻し・確認の回答を同じ文脈で続けられる）
DEFAULT_CAPABILITIES: dict[str, bool] = {
    "permission_requests": False, "clarify": True, "resume": False, "usage": False,
    "mid_turn_input": False, "multi_turn": False,
}


@dataclass
class TaskContext:
    """アダプタに渡す、1タスク分の情報と出口。"""
    task_id: str
    agent: dict[str, Any]
    quest: dict[str, Any]
    params: dict[str, Any]
    cwd: Path | None
    prompt: str
    log_path: Path
    #: イベントの出口。None ならアダプタの events キューに積む（TaskManager が読む）
    emit: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    pending_interrupts: list[str] = field(default_factory=list)
    #: このタスクで、これまでにエージェントへ送ったプロンプトの数（新しいセッションでも通し番号になる）
    turn_index: int = 0
    events: asyncio.Queue = field(default_factory=asyncio.Queue)

    async def send(self, ev: dict[str, Any]) -> None:
        if self.emit is not None:
            await self.emit(ev)
        else:
            self.events.put_nowait(ev)

    async def progress(self, pct: float, step: str) -> None:
        await self.send({"type": "progress", "pct": round(max(0.0, min(100.0, pct)), 1), "step": step})

    async def say(self, text: str) -> None:
        await self.send({"type": "say", "text": text})

    def log_raw(self, stream: str, line: str) -> None:
        """CLI の生出力をすべて logs/<task_id>.jsonl に残す。"""
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": round(time.time(), 3), "stream": stream, "line": line}, ensure_ascii=False) + "\n")


@dataclass
class Outcome:
    ok: bool
    summary: str


class AdapterError(Exception):
    """起動・再開・送信に失敗した（メッセージは日本語でゲームの履歴に出る）。"""


class Adapter(abc.ABC):
    #: 実際の CLI を動かすなら True（承認が必要）
    requires_approval: bool = False
    #: worktree を作って中で動かすなら True（project があるときだけ）
    uses_worktree: bool = True
    #: ゲームが submit の params で動作を決めてよいのは mock だけ
    accepts_params: bool = False
    capabilities: dict[str, bool] = DEFAULT_CAPABILITIES

    def __init__(self, ctx: TaskContext):
        self.ctx = ctx

    @property
    def events(self) -> asyncio.Queue:
        return self.ctx.events

    @classmethod
    def capabilities_for(cls, agent: dict[str, Any]) -> dict[str, bool]:
        """設定で上書きしたあとの能力。"""
        caps = {**DEFAULT_CAPABILITIES, **cls.capabilities}
        for k, v in (agent.get("capabilities") or {}).items():
            if k in caps:
                caps[k] = bool(v)
        return caps

    def describe(self) -> dict[str, Any]:
        """承認の質問に載せる実行内容（permission_mode, allowed_tools など）。"""
        return {}

    # ------------------------------------------------------------ 操作
    @abc.abstractmethod
    async def start(self, prompt: str, resume: dict[str, Any] | None = None) -> None:
        """プロセスを起動して最初のターンを始める。resume があればそのセッションを再開してから prompt を送る。
        起動・再開に失敗したら AdapterError。ターンの進行は events に流れる。"""

    async def prompt(self, text: str) -> None:
        """同じセッションで次のターンを始める（multi_turn のときだけ）。"""
        raise AdapterError("このエージェントは続きの入力を受け付けません")

    async def answer(self, key: str, option_id: str | None, text: str | None) -> None:
        """question イベント（権限の確認）への答え。key は question イベントの key。"""

    async def interrupt(self, text: str) -> str:
        """プレイヤーの発言を渡す。戻り値は 'delivered' / 'queued' / 'dropped'。"""
        return "dropped"

    async def cancel(self) -> None:
        """いまのターンとプロセスツリーをすぐに止める。"""

    async def close(self) -> None:
        """プロセスを閉じる（セッションは再開できるなら残る）。"""

    @property
    def alive(self) -> bool:
        """同じプロセスに次のターンを送れるか。"""
        return False

    def session_info(self) -> dict[str, Any]:
        """再開に使う情報（TaskManager が DB に残す）。"""
        return {}


class RunAdapter(Adapter):
    """`run()`（作業を最後まで行って Outcome を返す）だけを実装すればよいアダプタ。1ターンで終わる。"""

    def __init__(self, ctx: TaskContext):
        super().__init__(ctx)
        self._run_task: asyncio.Task | None = None

    @abc.abstractmethod
    async def run(self) -> Outcome:
        """作業を最後まで行う。イベントは ctx.send で出す。キャンセルは CancelledError で届く。"""

    async def start(self, prompt: str, resume: dict[str, Any] | None = None) -> None:
        if prompt:
            self.ctx.prompt = prompt
        self._run_task = asyncio.create_task(self._wrap(), name=f"run-{self.ctx.task_id}")

    async def _wrap(self) -> None:
        try:
            outcome = await self.run()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            await self.ctx.send({"type": "error", "message": f"{type(e).__name__}: {e}"})
            return
        await self.ctx.send({"type": "turn_end", "final_text": outcome.summary, "ok": outcome.ok})

    async def cancel(self) -> None:
        await self.close()

    async def close(self) -> None:
        t, self._run_task = self._run_task, None
        if t is not None and not t.done():
            t.cancel()
            try:
                await t
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
