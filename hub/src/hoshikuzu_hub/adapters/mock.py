"""Hub の中で動くモック。tools/mock_agent.py と同じステップ・say・割り込みへの返答をする。

設定で次のことを起こせる（テストと、pi 以外のヒロイン用）。agent の設定 `scenario`（hub.toml の
`[agents.<id>.scenario]`）か、submit の `params.scenario`（ゲーム側の結合テスト用。mock だけが読む）に書く。

    scenario.turns = [ Turn, ... ]   # i 番目のターンは、そのタスクの i 回目のプロンプトで使う（足りなければ最後を繰り返す）

    Turn:
      steps          [{name, say}] または [名前...]   進捗の段階（省略なら既定の4段階）
      step_seconds   1段階の秒数
      permission     {text, options?:[{id,label,kind?}], detail?}  途中で権限の確認を出し、答えが来るまで止まる
                     （複数なら配列）。options 省略なら 許可/却下
      final          ターンの最後のメッセージ。{prompt} {permission} {turn} は置き換える
      clarify        {question, choices?:[…]}  final の末尾に QUESTION: / CHOICES: を付ける（確認の質問）
      usage          {input, output, cache_write, cache_read}  そのターンの消費
      fail           true なら ok=false で終わる
      error          文字列があればエラーで終わる
      hold           true ならキャンセルされるまで止まる

    scenario.resume_fail = true   session/load の再開が失敗する（新しいセッションに切り替わるのを試す）
    agent の capabilities（permission_requests, clarify, resume, usage, multi_turn）も設定で変えられる。

scenario が無ければ、従来どおりの4段階の進捗と「…が終わったよ！」で1ターン終わる。
"""
from __future__ import annotations

import asyncio
from typing import Any

from .base import Adapter, AdapterError, DEFAULT_CAPABILITIES

DEFAULT_STEPS = [
    {"name": "リポジトリを読む", "say": "まずはリポジトリを読んでみるね。どこに何があるかな…"},
    {"name": "計画を立てる", "say": "よし、手順が見えてきた。計画を立てよう。"},
    {"name": "実装", "say": "カタカタ…いま実装してるところ！"},
    {"name": "テスト", "say": "テストを回してみる。緑になりますように…"},
]
DEFAULT_PERMISSION_OPTIONS = [
    {"id": "allow", "label": "許可する", "kind": "allow_once"},
    {"id": "deny", "label": "却下する", "kind": "reject_once"},
]


def reply_to(text: str, step: str) -> str:
    return "「%s」だね、了解！いまは『%s』の途中だから、そこに反映するよ。" % (text, step or "準備")


def _steps(raw: Any) -> list[dict[str, str]]:
    steps = []
    for s in raw or []:
        if isinstance(s, dict) and s.get("name"):
            steps.append({"name": str(s["name"]), "say": str(s.get("say", ""))})
        elif isinstance(s, str) and s:
            steps.append({"name": s, "say": ""})
    return steps


class MockAdapter(Adapter):
    requires_approval = False
    accepts_params = True
    capabilities = {**DEFAULT_CAPABILITIES, "permission_requests": True, "clarify": True, "resume": True,
                    "usage": True, "multi_turn": True}

    def __init__(self, ctx):
        super().__init__(ctx)
        self.current_step = ""
        p: dict[str, Any] = {**(ctx.quest.get("params") or {}), **(ctx.params or {})}
        self.p = p
        agent = ctx.agent
        scenario = p.get("scenario") if isinstance(p.get("scenario"), dict) else agent.get("scenario")
        self.scenario: dict[str, Any] = scenario if isinstance(scenario, dict) else {}
        self.turns: list[dict[str, Any]] = [t for t in self.scenario.get("turns") or [] if isinstance(t, dict)]
        self.caps = type(self).capabilities_for(agent)
        self.title = str(ctx.quest.get("title") or p.get("title") or "おしごと")
        self.turn = int(ctx.turn_index)
        self.session_id = f"mock-{ctx.task_id}"
        self._alive = False
        self._turn_task: asyncio.Task | None = None
        self._perm: dict[str, asyncio.Future] = {}
        self._perm_seq = 0
        self.last_permission = ""
        self.last_prompt = ""
        #: テスト用：受け取ったプロンプトと権限の答え
        self.prompts: list[str] = []
        self.permission_answers: list[str | None] = []

    # ------------------------------------------------------------ 設定の読み取り
    def _turn_def(self, index: int) -> dict[str, Any]:
        if not self.turns:
            return {}
        return self.turns[min(index, len(self.turns) - 1)]

    def _step_seconds(self, t: dict[str, Any]) -> float:
        sec = t.get("step_seconds", self.p.get("step_seconds", self.ctx.agent.get("step_seconds", 3.5)))
        if self.ctx.agent.get("force_step_seconds") is not None:
            sec = self.ctx.agent["force_step_seconds"]
        return max(0.01, float(sec))

    # ------------------------------------------------------------ 操作
    async def start(self, prompt: str, resume: dict[str, Any] | None = None) -> None:
        if resume:
            if not self.caps["resume"] or self.scenario.get("resume_fail"):
                raise AdapterError("セッションを再開できませんでした（mock）")
            self.session_id = str(resume.get("session_id") or self.session_id)
        self._alive = True
        await self._begin(prompt)

    async def prompt(self, text: str) -> None:
        if not self.caps["multi_turn"]:
            raise AdapterError("このエージェントは続きの入力を受け付けません")
        if not self._alive:
            raise AdapterError("セッションが閉じています")
        await self._begin(text)

    async def _begin(self, text: str) -> None:
        self.last_prompt = text
        self.prompts.append(text)
        index = self.turn
        self.turn += 1
        self._turn_task = asyncio.create_task(self._run_turn(index, text), name=f"mock-{self.ctx.task_id}-{index}")

    @property
    def alive(self) -> bool:
        return self._alive

    def session_info(self) -> dict[str, Any]:
        return {"session_id": self.session_id}

    async def answer(self, key: str, option_id: str | None, text: str | None) -> None:
        fut = self._perm.get(key)
        if fut is not None and not fut.done():
            fut.set_result(option_id)

    async def interrupt(self, text: str) -> str:
        await self.ctx.say(reply_to(text, self.current_step))
        return "delivered"

    async def cancel(self) -> None:
        await self.close()

    async def close(self) -> None:
        self._alive = False
        t, self._turn_task = self._turn_task, None
        for fut in self._perm.values():
            if not fut.done():
                fut.set_result(None)
        if t is not None and not t.done() and t is not asyncio.current_task():
            t.cancel()
            try:
                await t
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    # ------------------------------------------------------------ 1ターン
    async def _run_turn(self, index: int, prompt: str) -> None:
        try:
            await self._turn(index, prompt)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            await self.ctx.send({"type": "error", "message": f"mock: {type(e).__name__}: {e}"})

    async def _turn(self, index: int, prompt: str) -> None:
        ctx = self.ctx
        t = self._turn_def(index)
        steps = _steps(t.get("steps")) or _steps(self.p.get("steps")) or list(DEFAULT_STEPS)
        sec = self._step_seconds(t)
        tick = min(0.5, max(0.02, sec / 5))
        n = len(steps)
        perms = t.get("permission")
        perms = perms if isinstance(perms, list) else ([perms] if isinstance(perms, dict) else [])
        loop = asyncio.get_running_loop()
        for i, step in enumerate(steps):
            self.current_step = step["name"]
            if step["say"]:
                await ctx.say(step["say"])
            # 権限の確認は、最初の段階の途中で出す（答えが来るまで作業は止まる）
            if i == 0:
                for pdef in perms:
                    await self._ask_permission(pdef)
            start = loop.time()
            while True:
                frac = min(1.0, (loop.time() - start) / sec)
                await ctx.progress(min(99, round((i + frac) / n * 100)), step["name"])
                if frac >= 1.0:
                    break
                await asyncio.sleep(tick)
        if t.get("hold"):
            await asyncio.Event().wait()
        await ctx.progress(100 if not ctx.quest.get("acceptance") else 95, "完了")
        if isinstance(t.get("usage"), dict):
            u = t["usage"]
            await ctx.send({"type": "usage", "input": int(u.get("input", 0)), "output": int(u.get("output", 0)),
                            "cache_write": int(u.get("cache_write", 0)), "cache_read": int(u.get("cache_read", 0))})
        if t.get("error"):
            await ctx.send({"type": "error", "message": str(t["error"])})
            return
        ok = not (t.get("fail") or self.p.get("fail"))
        default = ("「%s」が終わったよ！" if ok else "「%s」はうまくいかなかった…") % self.title
        final = str(t.get("final") or default)
        final = (final.replace("{prompt}", prompt).replace("{permission}", self.last_permission)
                 .replace("{turn}", str(index)))
        clarify = t.get("clarify")
        if isinstance(clarify, dict) and clarify.get("question"):
            final += "\nQUESTION: " + str(clarify["question"])
            if clarify.get("choices"):
                final += "\nCHOICES: " + " | ".join(str(c) for c in clarify["choices"])
        await ctx.send({"type": "turn_end", "final_text": final, "ok": ok})

    async def _ask_permission(self, pdef: dict[str, Any]) -> None:
        self._perm_seq += 1
        key = f"perm-{self._perm_seq}"
        fut = asyncio.get_running_loop().create_future()
        self._perm[key] = fut
        options = [{"id": str(o["id"]), "label": str(o.get("label", o["id"])), "kind": str(o.get("kind", ""))}
                   for o in pdef.get("options") or [] if isinstance(o, dict) and o.get("id")]
        await self.ctx.send({"type": "question", "key": key, "kind": "permission",
                             "text": str(pdef.get("text") or "この操作を実行してもよいですか？"),
                             "options": options or DEFAULT_PERMISSION_OPTIONS, "allow_text": False,
                             "detail": pdef.get("detail") or {}})
        chosen = await fut
        self.permission_answers.append(chosen)
        self.last_permission = chosen or "cancelled"
        if chosen is None:
            raise asyncio.CancelledError
        if chosen.startswith(("deny", "reject")):
            await self.ctx.say("許可されなかったので、その操作は飛ばすね。")
