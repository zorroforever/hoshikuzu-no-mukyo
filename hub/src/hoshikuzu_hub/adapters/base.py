"""アダプタの共通インターフェース。CLI ごとにこれを実装し、adapters/__init__.py の ADAPTERS に登録する。"""
from __future__ import annotations

import abc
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
    emit: Callable[[dict[str, Any]], Awaitable[None]]
    pending_interrupts: list[str] = field(default_factory=list)

    async def progress(self, pct: float, step: str) -> None:
        await self.emit({"type": "progress", "pct": round(max(0.0, min(100.0, pct)), 1), "step": step})

    async def say(self, text: str) -> None:
        await self.emit({"type": "say", "text": text})

    def log_raw(self, stream: str, line: str) -> None:
        """CLI の生出力をすべて logs/<task_id>.jsonl に残す。"""
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": round(time.time(), 3), "stream": stream, "line": line}, ensure_ascii=False) + "\n")


@dataclass
class Outcome:
    ok: bool
    summary: str


class Adapter(abc.ABC):
    #: 実際の CLI を動かすなら True（承認が必要）
    requires_approval: bool = False
    #: worktree を作って中で動かすなら True（クエストに project があるときだけ）
    uses_worktree: bool = True

    def __init__(self, ctx: TaskContext):
        self.ctx = ctx

    def describe(self) -> dict[str, Any]:
        """承認リクエストに載せる実行内容（permission_mode, allowed_tools など）。"""
        return {}

    @abc.abstractmethod
    async def run(self) -> Outcome:
        """作業を最後まで行う。イベントは ctx.emit で出す。キャンセルは CancelledError で届く。"""

    async def interrupt(self, text: str) -> str:
        """プレイヤーの発言を渡す。戻り値は 'delivered' / 'queued' / 'dropped'。"""
        return "dropped"

    async def cancel(self) -> None:
        """プロセスツリーごと止める（run を包むタスクの cancel と併せて呼ばれる）。"""
