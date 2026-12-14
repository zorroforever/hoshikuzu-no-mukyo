"""Hub の中で動くモック。tools/mock_agent.py と同じステップ・say・割り込みへの返答をする。"""
from __future__ import annotations

import asyncio
from typing import Any

from .base import Adapter, Outcome

DEFAULT_STEPS = [
    {"name": "リポジトリを読む", "say": "まずはリポジトリを読んでみるね。どこに何があるかな…"},
    {"name": "計画を立てる", "say": "よし、手順が見えてきた。計画を立てよう。"},
    {"name": "実装", "say": "カタカタ…いま実装してるところ！"},
    {"name": "テスト", "say": "テストを回してみる。緑になりますように…"},
]


def reply_to(text: str, step: str) -> str:
    return "「%s」だね、了解！いまは『%s』の途中だから、そこに反映するよ。" % (text, step or "準備")


class MockAdapter(Adapter):
    requires_approval = False

    def __init__(self, ctx):
        super().__init__(ctx)
        self.current_step = ""
        p: dict[str, Any] = {**(ctx.quest.get("params") or {}), **(ctx.params or {})}
        steps = []
        for s in p.get("steps") or []:
            if isinstance(s, dict) and s.get("name"):
                steps.append({"name": str(s["name"]), "say": str(s.get("say", ""))})
            elif isinstance(s, str) and s:
                steps.append({"name": s, "say": ""})
        self.steps = steps or list(DEFAULT_STEPS)
        sec = p.get("step_seconds", ctx.agent.get("step_seconds", 3.5))
        if ctx.agent.get("force_step_seconds") is not None:
            sec = ctx.agent["force_step_seconds"]
        self.step_seconds = max(0.01, float(sec))
        self.fail = bool(p.get("fail", False))
        self.title = str(ctx.quest.get("title") or p.get("title") or "おしごと")

    async def run(self) -> Outcome:
        tick = min(0.5, max(0.02, self.step_seconds / 5))
        n = len(self.steps)
        for i, step in enumerate(self.steps):
            self.current_step = step["name"]
            if step["say"]:
                await self.ctx.say(step["say"])
            loop = asyncio.get_running_loop()
            start = loop.time()
            while True:
                frac = min(1.0, (loop.time() - start) / self.step_seconds)
                await self.ctx.progress(min(99, round((i + frac) / n * 100)), step["name"])
                if frac >= 1.0:
                    break
                await asyncio.sleep(tick)
        await self.ctx.progress(100 if not self.ctx.quest.get("acceptance") else 95, "完了")
        if self.fail:
            return Outcome(False, "「%s」はうまくいかなかった…" % self.title)
        return Outcome(True, "「%s」が終わったよ！" % self.title)

    async def interrupt(self, text: str) -> str:
        await self.ctx.say(reply_to(text, self.current_step))
        return "delivered"
