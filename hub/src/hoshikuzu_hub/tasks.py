"""タスクの一生：受付 → 承認 → worktree → アダプタ実行 → 受け入れ確認 → result → ack。"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import store as st
from .adapters import ADAPTERS, Adapter, TaskContext
from .config import HubConfig
from .procutil import run_shell
from .worktree import GitError, add_worktree, branch_name, diff_stat

log = logging.getLogger(__name__)

TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


class RequestError(Exception):
    """クライアントに error として返す。"""

    def __init__(self, message: str, task_id: str | None = None):
        super().__init__(message)
        self.task_id = task_id


class Running:
    def __init__(self, adapter: Adapter, ctx: TaskContext):
        self.adapter = adapter
        self.ctx = ctx
        self.task: asyncio.Task | None = None


class TaskManager:
    def __init__(self, cfg: HubConfig, store: st.TaskStore, broadcast: Callable[[dict[str, Any]], Awaitable[None]]):
        self.cfg = cfg
        self.store = store
        self.broadcast = broadcast
        self.running: dict[str, Running] = {}
        self.pending_interrupts: dict[str, list[str]] = {}

    # ------------------------------------------------------------ 起動・停止
    def recover(self) -> None:
        """起動時：実行中のまま残っていたタスクは失敗にする（承認待ちはそのまま残す）。"""
        for t in self.store.by_status(st.RUNNING):
            self.store.update(t["task_id"], status=st.FAILURE, summary="Hub が再起動したため中断しました。", acked=0)
            log.info("中断扱いにしました: %s", t["task_id"])

    async def shutdown(self, graceful: bool = True) -> None:
        """graceful=False は異常終了の模擬（DB を書き換えない）。"""
        for task_id, r in list(self.running.items()):
            try:
                await r.adapter.cancel()
            except Exception:  # noqa: BLE001
                log.exception("停止時の後片付けに失敗: %s", task_id)
            if r.task:
                r.task.cancel()
            if graceful:
                self.store.update(task_id, status=st.FAILURE, summary="Hub を停止したため中断しました。", acked=0)
        for r in list(self.running.values()):
            if r.task:
                try:
                    await r.task
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
        self.running.clear()

    # ------------------------------------------------------------ snapshot
    def snapshot(self) -> dict[str, Any]:
        tasks = []
        for t in self.store.visible():
            e = {k: t[k] for k in ("task_id", "quest_id", "agent", "status", "pct", "step", "last_say", "summary")}
            if t["status"] == st.AWAITING_APPROVAL and t["approval"]:
                e["pending_approval"] = t["approval"]
            tasks.append(e)
        return {"type": "snapshot", "tasks": tasks}

    # ------------------------------------------------------------ 受付
    def _resolve(self, quest_id: str, agent_id: str | None, params: dict[str, Any]) -> tuple[dict, dict]:
        quest = self.cfg.quest(quest_id)
        if quest is not None:
            qa = quest.get("agent") or "mock"
            if agent_id and agent_id != qa:
                raise RequestError(f"クエスト {quest_id} の担当エージェントは {qa} です")
            agent_id = qa
        else:
            agent_id = agent_id or "mock"
            quest = {"id": quest_id, "title": str(params.get("title") or quest_id), "params": {}}
        agent = self.cfg.agents.get(agent_id)
        if agent is None:
            raise RequestError(f"不明なエージェントです: {agent_id}")
        cls = ADAPTERS.get(agent["adapter"])
        if cls is None:
            raise RequestError(f"不明なアダプタです: {agent['adapter']}")
        if self.cfg.quest(quest_id) is None and cls.requires_approval:
            raise RequestError("Hub に定義されていないクエストは mock でしか動かせません")
        return quest, agent

    async def submit(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        if not TASK_ID_RE.match(task_id):
            raise RequestError("task_id は英数字と . _ - の64文字以内にしてください", task_id or None)
        if self.store.exists(task_id):
            raise RequestError("この task_id は既に使われています", task_id)
        quest_id = str(msg.get("quest_id") or "")
        if not quest_id:
            raise RequestError("quest_id がありません", task_id)
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        try:
            quest, agent = self._resolve(quest_id, msg.get("agent"), params)
        except RequestError as e:
            e.task_id = task_id
            raise
        cls = ADAPTERS[agent["adapter"]]
        plan: dict[str, Any] = {
            "prompt": str(quest.get("prompt") or quest.get("title") or ""),
            "acceptance": quest.get("acceptance"),
            "acceptance_timeout_sec": float(quest.get("acceptance_timeout_sec") or self.cfg.acceptance_timeout_sec),
        }
        if quest.get("project") and cls.uses_worktree:
            plan.update({
                "project": str(Path(quest["project"]).expanduser()),
                "base": str(quest.get("base") or "HEAD"),
                "branch": branch_name(task_id),
                "worktree": str(self.cfg.worktrees_dir / task_id),
            })
        needs_approval = needs_approval_for(self.cfg, agent)
        status = st.AWAITING_APPROVAL if needs_approval else st.RUNNING
        self.store.create(task_id, quest_id, agent["id"], status, params, plan)
        log.info("受付: %s quest=%s agent=%s", task_id, quest_id, agent["id"])
        if needs_approval:
            ctx = self._context(task_id)
            detail = {"agent": agent["id"], "project": plan.get("project", ""), "base": plan.get("base", ""),
                      "branch": plan.get("branch", ""), "worktree": plan.get("worktree", ""),
                      "prompt": plan["prompt"], "acceptance": plan.get("acceptance") or "",
                      **{k: v for k, v in cls(ctx).describe().items()}}
            detail.setdefault("permission_mode", "")
            detail.setdefault("allowed_tools", [])
            req = {"request_id": uuid.uuid4().hex[:12],
                   "title": f"{agent.get('name', agent['id'])} に「{quest.get('title', quest_id)}」を任せますか？",
                   "detail": detail}
            self.store.update(task_id, approval=req)
            await self.broadcast({"type": "approval_request", "task_id": task_id, **req})
        else:
            self._start(task_id)

    async def approve(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        if t["status"] != st.AWAITING_APPROVAL or not t["approval"]:
            raise RequestError("承認待ちではありません", task_id)
        if msg.get("request_id") != t["approval"]["request_id"]:
            raise RequestError("request_id が一致しません", task_id)
        decision = msg.get("decision")
        if decision == "allow":
            self.store.update(task_id, status=st.RUNNING, approval=None)
            log.info("承認: %s", task_id)
            self._start(task_id)
        elif decision == "deny":
            log.info("却下: %s", task_id)
            await self._finish(task_id, st.FAILURE, "却下されました。")
        else:
            raise RequestError('decision は "allow" か "deny" にしてください', task_id)

    # ------------------------------------------------------------ 実行
    def _context(self, task_id: str) -> TaskContext:
        t = self.store.get(task_id)
        assert t is not None
        quest = self.cfg.quest(t["quest_id"]) or {"id": t["quest_id"], "title": t["params"].get("title", ""), "params": {}}
        agent = dict(self.cfg.agents[t["agent"]])
        agent.setdefault("interrupt_idle_close_sec", self.cfg.interrupt_idle_close_sec)
        plan = t["plan"]
        return TaskContext(task_id=task_id, agent=agent, quest=quest, params=t["params"],
                           cwd=Path(plan["worktree"]) if plan.get("worktree") else None,
                           prompt=plan.get("prompt", ""), log_path=self.cfg.logs_dir / f"{task_id}.jsonl",
                           emit=lambda ev, _id=task_id: self._on_event(_id, ev),
                           pending_interrupts=self.pending_interrupts.pop(task_id, []))

    def _start(self, task_id: str) -> None:
        ctx = self._context(task_id)
        t = self.store.get(task_id)
        adapter = ADAPTERS[self.cfg.agents[t["agent"]]["adapter"]](ctx)
        r = Running(adapter, ctx)
        self.running[task_id] = r
        r.task = asyncio.create_task(self._run(task_id, r), name=f"task-{task_id}")

    async def _run(self, task_id: str, r: Running) -> None:
        t = self.store.get(task_id)
        plan = t["plan"]
        try:
            await self._on_event(task_id, {"type": "started", "agent": t["agent"]})
            if plan.get("worktree"):
                await r.ctx.progress(1, "worktree を作成")
                await add_worktree(Path(plan["project"]), Path(plan["worktree"]), plan["branch"], plan["base"])
                r.ctx.log_raw("hub", f"worktree: {plan['worktree']} branch: {plan['branch']}")
            outcome = await r.adapter.run()
            ok, summary = outcome.ok, outcome.summary
            acceptance = plan.get("acceptance")
            if ok and acceptance:
                if plan.get("worktree"):
                    await r.ctx.progress(95, "受け入れ確認")
                    code, out = await run_shell(acceptance, Path(plan["worktree"]), plan["acceptance_timeout_sec"])
                    r.ctx.log_raw("acceptance", f"exit={code}\n{out}")
                    if code is None:
                        ok, summary = False, f"受け入れコマンドが {int(plan['acceptance_timeout_sec'])} 秒で終わりませんでした。"
                    elif code != 0:
                        tail = " ".join(out.strip().splitlines()[-3:])[:200]
                        ok, summary = False, f"受け入れコマンドが失敗しました（終了コード {code}）: {tail}"
                    else:
                        summary += "（受け入れ確認 OK）"
                else:
                    summary += "（project が無いため受け入れ確認は省略）"
            if plan.get("worktree"):
                stat = await diff_stat(Path(plan["worktree"]), plan["base"])
                summary += f"\nブランチ: {plan['branch']}\n{stat or '（base からの変更なし）'}"
            await self._finish(task_id, st.SUCCESS if ok else st.FAILURE, summary)
        except asyncio.CancelledError:
            raise
        except GitError as e:
            await self._finish(task_id, st.FAILURE, f"worktree を作れませんでした: {e}")
        except Exception as e:  # noqa: BLE001
            log.exception("タスク %s でエラー", task_id)
            await self._finish(task_id, st.FAILURE, f"Hub 内部のエラー: {type(e).__name__}: {e}")
        finally:
            if self.running.get(task_id) is r:
                self.running.pop(task_id, None)

    async def _on_event(self, task_id: str, ev: dict[str, Any]) -> None:
        t = ev.get("type")
        if t == "progress":
            self.store.update(task_id, pct=float(ev["pct"]), step=str(ev["step"]))
        elif t == "say":
            self.store.update(task_id, last_say=str(ev["text"]))
        await self.broadcast({**ev, "task_id": task_id})

    async def _finish(self, task_id: str, status: str, summary: str) -> None:
        t = self.store.get(task_id)
        if t is None or t["status"] in st.FINISHED:
            return
        fields: dict[str, Any] = {"status": status, "summary": summary, "approval": None, "acked": 0}
        if status == st.SUCCESS:
            fields["pct"] = 100.0
        self.store.update(task_id, **fields)
        log.info("終了: %s %s", task_id, status)
        await self.broadcast({"type": "result", "task_id": task_id, "status": status, "summary": summary})

    # ------------------------------------------------------------ 割り込み・キャンセル・ack
    async def interrupt(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        text = str(msg.get("text") or "").strip()
        t = self.store.get(task_id)
        if t is None or t["status"] not in st.ACTIVE:
            raise RequestError("作業中のタスクではありません", task_id or None)
        if not text:
            raise RequestError("text が空です", task_id)
        r = self.running.get(task_id)
        if r is None:
            # 承認待ち：始まったら最初に渡す
            self.pending_interrupts.setdefault(task_id, []).append(text)
            result = "queued"
            acks = True
        else:
            acks = getattr(r.adapter, "acks_interrupts", False)
            if acks:
                await self._on_event(task_id, {"type": "say", "text": f"「{_clip(text)}」、受け取ったよ。"})
            result = await r.adapter.interrupt(text)
        if acks:
            follow = {"queued": "作業が始まったら伝えるね。",
                      "delivered": "作業の区切りで伝えるね。",
                      "dropped": "ごめん、もう仕上げに入っていて伝えられなかった…"}[result]
            await self._on_event(task_id, {"type": "say", "text": follow})
        r2 = self.running.get(task_id)
        if r2:
            r2.ctx.log_raw("hub", f"interrupt {result}: {text}")

    async def cancel(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None or t["status"] not in st.ACTIVE:
            raise RequestError("作業中のタスクではありません", task_id or None)
        r = self.running.pop(task_id, None)
        if r is not None:
            await r.adapter.cancel()
            if r.task:
                r.task.cancel()
                try:
                    await r.task
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
        self.pending_interrupts.pop(task_id, None)
        await self._finish(task_id, st.CANCELLED, "キャンセルしました。")

    async def ack(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        if t["status"] not in st.FINISHED:
            raise RequestError("まだ終わっていないタスクです", task_id)
        if not t["acked"]:
            self.store.update(task_id, acked=1)


def needs_approval_for(cfg: HubConfig, agent: dict[str, Any]) -> bool:
    """承認が要るか。実際の CLI は既定で要る。エージェントごとに require_approval で上書きできる
    （ただし Hub 全体の require_approval = false なら要らない）。"""
    cls = ADAPTERS[agent["adapter"]]
    return bool(cfg.require_approval and agent.get("require_approval", cls.requires_approval))


def _clip(text: str, n: int = 30) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"
