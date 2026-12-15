"""タスクの一生（docs/design/agent-workflow.md §3）。

  submit → 質問（始めていい？）→ answer → worktree → アダプタ実行（途中で権限の確認・確認の質問）→
  受け入れ確認 → result_ready → review（revise なら次のターン / approve なら result）→ ack

- 状態が変わるたびに SQLite に書く。質問は Future で待つ（ポーリングしない）。
- hello の protocol 2 のクライアントが submit したタスク（proto=2）は、従来どおり1ターンで result まで進む
  （確認の質問の読み取りも、レビュー待ちも無い）。
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import store as st
from .adapters import ADAPTERS, Adapter, AdapterError, TaskContext
from .config import HubConfig
from .convention import answer_prompt, fresh_prompt, parse_clarify, revision_prompt, with_rules
from .procutil import run_shell
from .worktree import GitError, add_worktree, branch_name, diff_stat

log = logging.getLogger(__name__)

TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
MAX_REVISION_CHARS = 4000
MAX_ANSWER_CHARS = 4000
ACCEPTANCE_TAIL_CHARS = 800
SUMMARY_CHARS = 2000


class RequestError(Exception):
    """クライアントに error として返す。"""

    def __init__(self, message: str, task_id: str | None = None):
        super().__init__(message)
        self.task_id = task_id


@dataclass
class Answer:
    option_id: str | None
    text: str | None


class Live:
    """動いているタスクのプロセス側の状態（DB には残らない）。"""

    def __init__(self, adapter: Adapter, ctx: TaskContext):
        self.adapter = adapter
        self.ctx = ctx
        self.driver: asyncio.Task | None = None
        self.waiter: tuple[str, asyncio.Future] | None = None
        self.idle: asyncio.TimerHandle | None = None
        self.last_final = ""


def public_question(q: dict[str, Any]) -> dict[str, Any]:
    """送る質問（内部用の _ で始まる項目を除く）。"""
    return {k: v for k, v in q.items() if not k.startswith("_")}


def public_usage(u: dict[str, Any] | None) -> dict[str, Any]:
    u = u or {}
    parts = [int(u.get(k, 0)) for k in ("input", "output", "cache_write", "cache_read")]
    total = sum(parts) + int(u.get("extra", 0))
    return {"total_tokens": total, "known": bool(u.get("known")), "input_tokens": parts[0],
            "output_tokens": parts[1], "cache_write_tokens": parts[2], "cache_read_tokens": parts[3]}


def needs_approval_for(cfg: HubConfig, agent: dict[str, Any]) -> bool:
    """承認が要るか。実際の CLI は既定で要る。エージェントごとに require_approval で上書きできる
    （ただし Hub 全体の require_approval = false なら要らない）。"""
    cls = ADAPTERS[agent["adapter"]]
    return bool(cfg.require_approval and agent.get("require_approval", cls.requires_approval))


def _clip(text: str, n: int = 30) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


class TaskManager:
    def __init__(self, cfg: HubConfig, store: st.TaskStore, broadcast: Callable[[dict[str, Any]], Awaitable[None]]):
        self.cfg = cfg
        self.store = store
        self.broadcast = broadcast
        self.live: dict[str, Live] = {}
        self.pending_interrupts: dict[str, list[str]] = {}
        self.timers: dict[str, asyncio.TimerHandle] = {}
        self._bg: set[asyncio.Task] = set()

    # ------------------------------------------------------------ 起動・停止
    def recover(self) -> None:
        """起動時：エージェントのプロセスは Hub と一緒に終わっているので、動いていたタスクは失敗にする。
        何も起動していない承認待ち（始めていい？）と、レビュー待ちは残す（差し戻しはセッションの再開で続ける）。"""
        for t in self.store.by_status(st.RUNNING, st.VERIFYING):
            self._fail_on_restart(t["task_id"])
        for t in self.store.by_status(st.WAITING_INPUT):
            q = t["question"] or {}
            if q.get("kind") == "approval" and not t["plan"].get("started"):
                remaining = self.cfg.question_timeout_sec - (_now() - float(q.get("_created", _now())))
                self._arm(t["task_id"], q.get("question_id", ""), max(0.0, remaining))
            else:
                self._fail_on_restart(t["task_id"])

    def _fail_on_restart(self, task_id: str) -> None:
        self.store.update(task_id, status=st.FAILURE, summary="Hub が再起動したため中断しました。", acked=0,
                          question=None)
        self.store.add_history(task_id, "system", "hub", "Hub が再起動したため中断しました。")
        log.info("中断扱いにしました: %s", task_id)

    async def shutdown(self, graceful: bool = True) -> None:
        """graceful=False は異常終了の模擬（DB を書き換えない）。レビュー待ちのタスクは、プロセスだけ閉じて残す。"""
        for h in self.timers.values():
            h.cancel()
        self.timers.clear()
        for task_id, live in list(self.live.items()):
            if live.idle:
                live.idle.cancel()
            try:
                await live.adapter.cancel()
            except Exception:  # noqa: BLE001
                log.exception("停止時の後片付けに失敗: %s", task_id)
            if live.driver:
                live.driver.cancel()
            t = self.store.get(task_id)
            if graceful and t and t["status"] in st.ACTIVE:
                self.store.update(task_id, status=st.FAILURE, summary="Hub を停止したため中断しました。", acked=0,
                                  question=None)
                self.store.add_history(task_id, "system", "hub", "Hub を停止したため中断しました。")
        for live in list(self.live.values()):
            if live.driver:
                try:
                    await live.driver
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
        for t in list(self._bg):
            t.cancel()
        self.live.clear()

    # ------------------------------------------------------------ snapshot
    def task_entry(self, t: dict[str, Any]) -> dict[str, Any]:
        e = {k: t[k] for k in ("task_id", "quest_id", "agent", "status", "pct", "step", "last_say", "summary")}
        e["heroine"] = t["heroine"]
        e["round"] = t["round"]
        e["project"] = t["plan"].get("project", "") if t["proto"] == 3 else ""
        e["usage"] = public_usage(t["usage"])
        if t["status"] == st.WAITING_INPUT and t["question"]:
            e["pending_question"] = {"task_id": t["task_id"], **public_question(t["question"])}
        if t["status"] == st.AWAITING_REVIEW and t["result_ready"]:
            e["result_ready"] = self.result_ready_message(t)
        return e

    def snapshot(self) -> dict[str, Any]:
        return {"type": "snapshot", "tasks": [self.task_entry(t) for t in self.store.visible()]}

    def result_ready_message(self, t: dict[str, Any]) -> dict[str, Any]:
        r = dict(t["result_ready"] or {})
        r.pop("type", None)
        return {"type": "result_ready", "task_id": t["task_id"], **r, "usage": public_usage(t["usage"])}

    def history(self, task_id: str) -> dict[str, Any]:
        if not self.store.exists(task_id):
            raise RequestError("そのタスクはありません", task_id or None)
        return {"type": "history_result", "task_id": task_id, "entries": self.store.history(task_id)}

    # ------------------------------------------------------------ 受付（v3）
    async def submit(self, msg: dict[str, Any]) -> None:
        """プロトコル v3 の submit。パスは Hub の設定から引き、ゲームからは受け取らない。"""
        task_id = self._new_task_id(msg)
        quest_id = str(msg.get("quest_id") or "")
        if not quest_id or len(quest_id) > 128:
            raise RequestError("quest_id がありません", task_id)
        heroine = str(msg.get("agent") or "")
        agent_id = self.cfg.heroines.get(heroine)
        if agent_id is None or agent_id not in self.cfg.agents:
            raise RequestError(f"担当（agent）が正しくありません: {heroine[:40]}", task_id)
        project = self.cfg.project(str(msg.get("project") or ""))
        if project is None:
            raise RequestError("許可されていないプロジェクトです", task_id)
        prompt = msg.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            raise RequestError("prompt（巻物の本文）がありません", task_id)
        if len(prompt) > self.cfg.max_prompt_chars:
            raise RequestError(f"巻物が長すぎます（{self.cfg.max_prompt_chars} 文字まで）", task_id)
        repo = Path(project["path"])
        if not repo.is_dir() or not (repo / ".git").exists():
            raise RequestError("このプロジェクトは git リポジトリではないため使えません", task_id)
        if self.store.open_for_heroine(heroine):
            raise RequestError("この担当は、ほかの委託を受けています", task_id)
        agent = self.cfg.agents[agent_id]
        cls = ADAPTERS[agent["adapter"]]
        params = msg.get("params") if isinstance(msg.get("params"), dict) and cls.accepts_params else {}
        plan: dict[str, Any] = {
            "prompt": prompt, "project": project["id"], "project_name": project["name"],
            "project_path": str(repo), "base": project["base"], "branch": branch_name(task_id),
            "worktree": str(self.cfg.worktrees_dir / task_id),
            "acceptance": project.get("acceptance"),
            "acceptance_timeout_sec": float(project.get("acceptance_timeout_sec") or self.cfg.acceptance_timeout_sec),
            "turns": 0, "rules": True,
        }
        self.store.create(task_id, quest_id, agent_id, st.WAITING_INPUT, params, plan, heroine=heroine, proto=3)
        self.store.add_history(task_id, "prompt", "player", prompt)
        log.info("受付(v3): %s heroine=%s agent=%s project=%s", task_id, heroine, agent_id, project["id"])
        await self._after_submit(task_id, agent, cls, f"「{project['name']}」で、この巻物を"
                                 f" {agent.get('name', agent_id)} に任せますか？")

    # ------------------------------------------------------------ 受付（v2）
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

    def _new_task_id(self, msg: dict[str, Any]) -> str:
        task_id = str(msg.get("task_id") or "")
        if not TASK_ID_RE.match(task_id):
            raise RequestError("task_id は英数字と . _ - の64文字以内にしてください", task_id or None)
        if self.store.exists(task_id):
            raise RequestError("この task_id は既に使われています", task_id)
        return task_id

    async def submit_v2(self, msg: dict[str, Any]) -> None:
        """プロトコル v2 の submit（Hub の [[quests]] の定義、または mock の params で動く）。"""
        task_id = self._new_task_id(msg)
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
            "turns": 0, "rules": False,
        }
        if quest.get("project") and cls.uses_worktree:
            plan.update({
                "project": str(Path(quest["project"]).expanduser()),
                "base": str(quest.get("base") or "HEAD"),
                "branch": branch_name(task_id),
                "worktree": str(self.cfg.worktrees_dir / task_id),
            })
        self.store.create(task_id, quest_id, agent["id"], st.WAITING_INPUT, params, plan, proto=2)
        log.info("受付(v2): %s quest=%s agent=%s", task_id, quest_id, agent["id"])
        await self._after_submit(task_id, agent, cls, f"{agent.get('name', agent['id'])} に"
                                 f"「{quest.get('title', quest_id)}」を任せますか？")

    async def _after_submit(self, task_id: str, agent: dict[str, Any], cls: type[Adapter], title: str) -> None:
        if not needs_approval_for(self.cfg, agent):
            self.store.update(task_id, status=st.RUNNING)
            self._launch(task_id)
            return
        t = self.store.get(task_id)
        assert t is not None
        plan = t["plan"]
        ctx = self._context(task_id)
        detail: dict[str, Any] = {
            "agent": agent["id"], "project": plan.get("project", ""), "base": plan.get("base", ""),
            "branch": plan.get("branch", ""), "worktree": plan.get("worktree", ""), "prompt": plan["prompt"],
            "acceptance": plan.get("acceptance") or "", **cls(ctx).describe()}
        if t["proto"] == 3:
            detail["project_name"] = plan.get("project_name", "")
        detail.setdefault("permission_mode", "")
        detail.setdefault("allowed_tools", [])
        q = self._make_question("approval", title, st.APPROVAL_OPTIONS, False, detail)
        self.store.update(task_id, question=q)
        self._record_question(task_id, "hub", q)
        self._arm(task_id, q["question_id"], self.cfg.question_timeout_sec)
        await self.broadcast({"type": "question", "task_id": task_id, **public_question(q)})

    # ------------------------------------------------------------ 質問
    @staticmethod
    def _make_question(kind: str, text: str, options: list[dict[str, Any]], allow_text: bool,
                       detail: dict[str, Any] | None = None, key: str | None = None) -> dict[str, Any]:
        q: dict[str, Any] = {"question_id": uuid.uuid4().hex[:12], "kind": kind, "text": text,
                             "options": options, "allow_text": allow_text, "detail": detail or {},
                             "_created": _now()}
        if key is not None:
            q["_key"] = key
        return q

    def _record_question(self, task_id: str, actor: str, q: dict[str, Any]) -> None:
        text = q["text"]
        if q["options"]:
            text += "（" + " / ".join(o["label"] for o in q["options"]) + "）"
        self.store.add_history(task_id, "question", actor, text)

    def _arm(self, task_id: str, question_id: str, delay: float) -> None:
        """question_timeout_sec を過ぎても答えが無い質問は、タスクごと cancel する。"""
        self._disarm(task_id)
        loop = asyncio.get_running_loop()
        self.timers[task_id] = loop.call_later(delay, lambda: self._spawn(self._expire(task_id, question_id)))

    def _disarm(self, task_id: str) -> None:
        h = self.timers.pop(task_id, None)
        if h:
            h.cancel()

    def _spawn(self, coro: Awaitable[None]) -> None:
        t = asyncio.ensure_future(coro)
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def _expire(self, task_id: str, question_id: str) -> None:
        t = self.store.get(task_id)
        if t is None or t["status"] != st.WAITING_INPUT or not t["question"] \
                or t["question"].get("question_id") != question_id:
            return
        log.info("質問に答えがなかったため中止: %s", task_id)
        await self._cancel_task(task_id, "質問に答えがなかったため、中止しました。")

    async def _ask(self, task_id: str, live: Live, q: dict[str, Any]) -> Answer:
        """質問を保存・送信して、答え（Future）を待つ。状態は WAITING_INPUT。"""
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        live.waiter = (q["question_id"], fut)
        self.store.update(task_id, status=st.WAITING_INPUT, question=q)
        self._record_question(task_id, self._actor(task_id), q)
        self._arm(task_id, q["question_id"], self.cfg.question_timeout_sec)
        await self.broadcast({"type": "question", "task_id": task_id, **public_question(q)})
        try:
            return await fut
        finally:
            live.waiter = None

    def _actor(self, task_id: str) -> str:
        t = self.store.get(task_id)
        return t["agent"] if t else "hub"

    async def answer(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        q = t["question"]
        if t["status"] != st.WAITING_INPUT or not q:
            raise RequestError("答えを待っている質問がありません", task_id)
        if msg.get("question_id") != q["question_id"]:
            raise RequestError("question_id が一致しません（もう答え済みか、別の質問です）", task_id)
        option_id = msg.get("option_id")
        text = msg.get("text")
        option_id = str(option_id) if option_id is not None else None
        text = text.strip() if isinstance(text, str) else None
        label = ""
        if option_id is not None:
            opt = next((o for o in q["options"] if o["id"] == option_id), None)
            if opt is None:
                raise RequestError("option_id が選択肢にありません", task_id)
            label = opt["label"]
        if text:
            if not q["allow_text"]:
                raise RequestError("この質問は自由記述では答えられません", task_id)
            if len(text) > MAX_ANSWER_CHARS:
                raise RequestError(f"答えが長すぎます（{MAX_ANSWER_CHARS} 文字まで）", task_id)
        else:
            text = None
        if option_id is None and text is None:
            raise RequestError("option_id か text が必要です", task_id)
        self._disarm(task_id)
        self.store.add_history(task_id, "answer", "player", " / ".join(x for x in (label, text) if x))
        live = self.live.get(task_id)
        if live is not None and live.waiter and live.waiter[0] == q["question_id"]:
            self.store.update(task_id, status=st.RUNNING, question=None)
            live.waiter[1].set_result(Answer(option_id, text))
            return
        if q["kind"] == "approval" and not t["plan"].get("started"):
            if option_id == "allow":
                log.info("承認: %s", task_id)
                self.store.update(task_id, status=st.RUNNING, question=None)
                self._launch(task_id)
            else:
                log.info("却下: %s", task_id)
                self.store.update(task_id, question=None)
                await self._finish(task_id, st.FAILURE, "却下されました。")
            return
        # 待っていたエージェントがもういない（想定外）
        await self._finish(task_id, st.FAILURE, "質問に答える相手のエージェントがいなくなりました。")

    async def approve(self, msg: dict[str, Any]) -> None:
        """v2 の approve（approval_request への答え）を answer に変える。"""
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        q = t["question"]
        if t["status"] != st.WAITING_INPUT or not q or q["kind"] not in ("approval", "permission"):
            raise RequestError("承認待ちではありません", task_id)
        if msg.get("request_id") != q["question_id"]:
            raise RequestError("request_id が一致しません", task_id)
        decision = msg.get("decision")
        if decision not in ("allow", "deny"):
            raise RequestError('decision は "allow" か "deny" にしてください', task_id)
        if q["kind"] == "approval":
            option_id = decision
        else:
            prefix = "allow" if decision == "allow" else "reject"
            opt = next((o for o in q["options"] if str(o.get("kind", "")).startswith(prefix)), None)
            if opt is None:
                raise RequestError("その選択肢はありません", task_id)
            option_id = opt["id"]
        await self.answer({"task_id": task_id, "question_id": q["question_id"], "option_id": option_id})

    # ------------------------------------------------------------ 実行
    def _context(self, task_id: str) -> TaskContext:
        t = self.store.get(task_id)
        assert t is not None
        plan = t["plan"]
        if t["proto"] == 3:
            quest = {"id": t["quest_id"], "title": "", "params": {}, "acceptance": plan.get("acceptance")}
        else:
            quest = self.cfg.quest(t["quest_id"]) or {"id": t["quest_id"], "title": t["params"].get("title", ""),
                                                      "params": {}}
        agent = dict(self.cfg.agents[t["agent"]])
        agent.setdefault("interrupt_idle_close_sec", self.cfg.interrupt_idle_close_sec)
        return TaskContext(task_id=task_id, agent=agent, quest=quest, params=t["params"],
                           cwd=Path(plan["worktree"]) if plan.get("worktree") else None,
                           prompt=plan.get("prompt", ""), log_path=self.cfg.logs_dir / f"{task_id}.jsonl",
                           pending_interrupts=self.pending_interrupts.pop(task_id, []),
                           turn_index=int(plan.get("turns", 0)))

    def _new_live(self, task_id: str) -> Live:
        t = self.store.get(task_id)
        assert t is not None
        ctx = self._context(task_id)
        return Live(ADAPTERS[self.cfg.agents[t["agent"]]["adapter"]](ctx), ctx)

    def _caps(self, task_id: str) -> dict[str, bool]:
        t = self.store.get(task_id)
        assert t is not None
        agent = self.cfg.agents[t["agent"]]
        return ADAPTERS[agent["adapter"]].capabilities_for(agent)

    def _launch(self, task_id: str) -> None:
        """承認のあと（または承認なしで）最初のターンを始める。"""
        t = self.store.get(task_id)
        assert t is not None
        plan = dict(t["plan"])
        plan["started"] = True
        self.store.update(task_id, plan=plan)
        live = self._new_live(task_id)
        self.live[task_id] = live
        live.driver = asyncio.create_task(self._first_turn(task_id, live), name=f"task-{task_id}")

    def _first_prompt(self, task_id: str) -> str:
        t = self.store.get(task_id)
        assert t is not None
        prompt = t["plan"].get("prompt", "")
        if t["plan"].get("rules") and self._caps(task_id)["clarify"]:
            prompt = with_rules(prompt)
        return prompt

    async def _first_turn(self, task_id: str, live: Live) -> None:
        t = self.store.get(task_id)
        assert t is not None
        plan = t["plan"]
        try:
            started: dict[str, Any] = {"type": "started", "agent": t["agent"]}
            if t["proto"] == 3:
                started["round"] = t["round"]
            await self._on_event(task_id, started)
            if plan.get("worktree"):
                await self._on_event(task_id, {"type": "progress", "pct": 1, "step": "worktree を作成"})
                await add_worktree(Path(plan["project_path"] if t["proto"] == 3 else plan["project"]),
                                   Path(plan["worktree"]), plan["branch"], plan["base"])
                live.ctx.log_raw("hub", f"worktree: {plan['worktree']} branch: {plan['branch']}")
            await self._start_turn(task_id, live, self._first_prompt(task_id))
            await self._pump(task_id, live)
        except asyncio.CancelledError:
            raise
        except GitError as e:
            await self._finish(task_id, st.FAILURE, f"worktree を作れませんでした: {e}")
        except AdapterError as e:
            await self._finish(task_id, st.FAILURE, str(e))
        except Exception as e:  # noqa: BLE001
            log.exception("タスク %s でエラー", task_id)
            await self._finish(task_id, st.FAILURE, f"Hub 内部のエラー: {type(e).__name__}: {e}")

    def _bump_turn(self, task_id: str) -> None:
        t = self.store.get(task_id)
        assert t is not None
        plan = dict(t["plan"])
        plan["turns"] = int(plan.get("turns", 0)) + 1
        self.store.update(task_id, plan=plan)

    async def _start_turn(self, task_id: str, live: Live, prompt: str, resume: dict[str, Any] | None = None) -> None:
        """アダプタを起動して最初のプロンプトを送る。"""
        await live.adapter.start(prompt, resume)
        self._bump_turn(task_id)

    async def _pump(self, task_id: str, live: Live) -> None:
        """アダプタのイベントを1つずつ読む。ターンが終わって次の判断待ち（レビュー）か、終了になったら戻る。"""
        try:
            while True:
                ev = await live.ctx.events.get()
                t = ev.get("type")
                if t in ("say", "progress"):
                    await self._on_event(task_id, ev)
                elif t == "usage":
                    self._add_usage(task_id, ev)
                elif t == "question":
                    await self._on_permission(task_id, live, ev)
                elif t == "turn_end":
                    if await self._on_turn_end(task_id, live, ev):
                        return
                elif t == "error":
                    await self._finish(task_id, st.FAILURE, str(ev.get("message") or "エージェントでエラーが起きました。"))
                    return
                elif t == "exited":
                    row = self.store.get(task_id)
                    if row and row["status"] in st.ACTIVE:
                        await self._finish(task_id, st.FAILURE,
                                           f"エージェントのプロセスが途中で終了しました（終了コード {ev.get('code')}）。")
                    return
        except asyncio.CancelledError:
            raise

    async def _on_event(self, task_id: str, ev: dict[str, Any]) -> None:
        t = ev.get("type")
        if t == "progress":
            self.store.update(task_id, pct=float(ev["pct"]), step=str(ev["step"]))
        elif t == "say":
            self.store.update(task_id, last_say=str(ev["text"]))
            self.store.add_history(task_id, "say", self._actor(task_id), str(ev["text"]))
        await self.broadcast({**ev, "task_id": task_id})

    def _add_usage(self, task_id: str, ev: dict[str, Any]) -> None:
        t = self.store.get(task_id)
        assert t is not None
        u = dict(t["usage"] or {})
        add = {k: max(0, int(ev.get(k) or 0)) for k in ("input", "output", "cache_write", "cache_read")}
        for k, v in add.items():
            u[k] = int(u.get(k, 0)) + v
        total = max(0, int(ev.get("total") or 0))
        u["extra"] = int(u.get("extra", 0)) + max(0, total - sum(add.values()))
        u["known"] = True
        self.store.update(task_id, usage=u)

    async def _on_permission(self, task_id: str, live: Live, ev: dict[str, Any]) -> None:
        """エージェントからの権限の確認：応答は保留したまま質問を出し、答えが来てから選ばれた選択肢で応答する。"""
        options = [{"id": o["id"], "label": o["label"], "kind": o.get("kind", "")} for o in ev.get("options") or []]
        q = self._make_question("permission", str(ev.get("text") or "この操作を実行してもよいですか？"), options,
                                False, ev.get("detail") or {}, key=str(ev.get("key") or ""))
        ans = await self._ask(task_id, live, q)
        await live.adapter.answer(q["_key"], ans.option_id, ans.text)

    # ------------------------------------------------------------ ターンの終わり
    async def _on_turn_end(self, task_id: str, live: Live, ev: dict[str, Any]) -> bool:
        """True を返したら、このターンの処理はここまで（レビュー待ちか終了）。False なら次のターンが始まっている。"""
        t = self.store.get(task_id)
        assert t is not None
        text = str(ev.get("final_text") or "")
        live.last_final = text
        self.store.update(task_id, session=live.adapter.session_info())
        if t["proto"] == 2:
            await self._finish_v2(task_id, live, text, bool(ev.get("ok", True)))
            return True
        if not ev.get("ok", True):
            await self._finish(task_id, st.FAILURE, text or "エージェントが失敗しました。")
            return True
        clarify = parse_clarify(text) if self._caps(task_id)["clarify"] else None
        if clarify:
            q = self._make_question("clarify", clarify["text"], clarify["options"], clarify["allow_text"],
                                    clarify["detail"])
            ans = await self._ask(task_id, live, q)
            label = next((o["label"] for o in q["options"] if o["id"] == ans.option_id), "")
            answer = " / ".join(x for x in (label, ans.text) if x)
            await self._continue(task_id, live, answer_prompt(q["text"], answer), f"質問「{q['text']}」への回答: {answer}")
            return False
        await self._result_ready(task_id, live, text)
        return True

    async def _acceptance(self, task_id: str, live: Live, plan: dict[str, Any]) -> tuple[int | None, str] | None:
        acceptance = plan.get("acceptance")
        if not acceptance or not plan.get("worktree"):
            return None
        await self._on_event(task_id, {"type": "progress", "pct": 95, "step": "受け入れ確認"})
        code, out = await run_shell(acceptance, Path(plan["worktree"]), plan["acceptance_timeout_sec"])
        live.ctx.log_raw("acceptance", f"exit={code}\n{out}")
        return code, out

    async def _finish_v2(self, task_id: str, live: Live, text: str, ok: bool) -> None:
        """v2：1ターンで受け入れ確認まで済ませて result を出す（従来の動き）。"""
        t = self.store.get(task_id)
        assert t is not None
        plan = t["plan"]
        summary = text
        if ok and plan.get("acceptance"):
            if plan.get("worktree"):
                res = await self._acceptance(task_id, live, plan)
                assert res is not None
                code, out = res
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

    async def _result_ready(self, task_id: str, live: Live, text: str) -> None:
        """v3：受け入れコマンドの結果を添えて、レビュー待ちにする（判断はプレイヤーに任せる）。"""
        t = self.store.get(task_id)
        assert t is not None
        plan = t["plan"]
        self.store.update(task_id, status=st.VERIFYING)
        ready: dict[str, Any] = {"round": t["round"], "summary": text[-SUMMARY_CHARS:] if text else "作業が終わりました。",
                                 "branch": plan.get("branch", ""), "worktree": plan.get("worktree", ""), "diff_stat": ""}
        res = await self._acceptance(task_id, live, plan)
        if res is not None:
            code, out = res
            tail = out.strip()[-ACCEPTANCE_TAIL_CHARS:] if code is not None else \
                f"{int(plan['acceptance_timeout_sec'])} 秒で終わりませんでした。"
            ready["acceptance"] = {"ok": code == 0, "tail": tail}
        if plan.get("worktree"):
            ready["diff_stat"] = await diff_stat(Path(plan["worktree"]), plan["base"])
        self.store.update(task_id, status=st.AWAITING_REVIEW, result_ready=ready, pct=100.0, question=None)
        self.store.add_history(task_id, "result", self._actor(task_id), ready["summary"])
        t = self.store.get(task_id)
        assert t is not None
        # レビュー待ちの間もプロセスを idle_close_sec だけ生かしておく（差し戻しを同じ文脈で続けられる）
        if live.idle:
            live.idle.cancel()
        loop = asyncio.get_running_loop()
        live.idle = loop.call_later(self.cfg.idle_close_sec, lambda: self._spawn(self._idle_close(task_id)))
        await self.broadcast(self.result_ready_message(t))

    async def _idle_close(self, task_id: str) -> None:
        live = self.live.get(task_id)
        t = self.store.get(task_id)
        if live is None or t is None or t["status"] != st.AWAITING_REVIEW:
            return
        live.idle = None
        log.info("レビュー待ちが長いのでプロセスを閉じます: %s", task_id)
        await live.adapter.close()

    # ------------------------------------------------------------ 次のターン（差し戻し・確認の回答）
    async def _continue(self, task_id: str, live: Live, text: str, instruction: str) -> None:
        """同じセッションが生きていればそこへ次のターンを送る。閉じていれば session/load で再開し、
        それも無理なら、元のプロンプト・前回の要約・差分の統計・指示をまとめた新しいセッションで続ける。"""
        t = self.store.get(task_id)
        assert t is not None
        caps = self._caps(task_id)
        if live.adapter.alive and caps["multi_turn"]:
            while not live.ctx.events.empty():
                live.ctx.events.get_nowait()
            try:
                await live.adapter.prompt(text)
                self._bump_turn(task_id)
                return
            except AdapterError as e:
                self.store.add_history(task_id, "system", "hub", f"同じセッションで続けられませんでした: {e}")
        session = t["session"] or {}
        if caps["resume"] and session.get("session_id"):
            live = await self._replace_adapter(task_id, live)
            try:
                await self._start_turn(task_id, live, text, resume=session)
                self.store.add_history(task_id, "system", "hub", "閉じていたセッションを再開しました。")
                return
            except AdapterError as e:
                self.store.add_history(task_id, "system", "hub",
                                       f"セッションを再開できなかったため、新しいセッションで続けます（{e}）")
                await live.adapter.close()
        else:
            self.store.add_history(task_id, "system", "hub", "新しいセッションで続けます（前回の要約を渡します）。")
        live = await self._replace_adapter(task_id, live)
        summary = (t["result_ready"] or {}).get("summary") or live.last_final
        stat = (t["result_ready"] or {}).get("diff_stat", "")
        fresh = fresh_prompt(t["plan"].get("prompt", ""), summary, stat, instruction,
                             rules=bool(t["plan"].get("rules") and caps["clarify"]))
        await self._start_turn(task_id, live, fresh)

    async def _replace_adapter(self, task_id: str, live: Live) -> Live:
        """同じ Live のまま、アダプタと文脈（イベントのキュー）を新しいものに入れ替える。"""
        try:
            await live.adapter.close()
        except Exception:  # noqa: BLE001
            log.exception("古いアダプタの後片付けに失敗: %s", task_id)
        new = self._new_live(task_id)
        live.adapter, live.ctx = new.adapter, new.ctx
        return live

    # ------------------------------------------------------------ review
    async def review(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        if t["status"] != st.AWAITING_REVIEW:
            raise RequestError("レビュー待ちではありません", task_id)
        decision = msg.get("decision")
        if decision == "approve":
            ready = t["result_ready"] or {}
            summary = ready.get("summary", "") or "作業が終わりました。"
            if ready.get("branch"):
                summary += f"\nブランチ: {ready['branch']}\n{ready.get('diff_stat') or '（base からの変更なし）'}"
            self.store.add_history(task_id, "review", "player", "承認しました。")
            await self._finish(task_id, st.SUCCESS, summary, hist="")
        elif decision == "revise":
            text = msg.get("text")
            text = text.strip() if isinstance(text, str) else ""
            if not text:
                raise RequestError("修正の指示（text）がありません", task_id)
            if len(text) > MAX_REVISION_CHARS:
                raise RequestError(f"修正の指示が長すぎます（{MAX_REVISION_CHARS} 文字まで）", task_id)
            self.store.add_history(task_id, "review", "player", "差し戻しました。")
            self.store.add_history(task_id, "revision", "player", text)
            await self._revise(task_id, text)
        else:
            raise RequestError('decision は "approve" か "revise" にしてください', task_id)

    async def _revise(self, task_id: str, text: str) -> None:
        t = self.store.get(task_id)
        assert t is not None
        rnd = t["round"] + 1
        self.store.update(task_id, status=st.RUNNING, round=rnd, result_ready=None, pct=0.0, step="修正")
        live = self.live.get(task_id)
        if live is None:
            live = self._new_live(task_id)   # Hub の再起動などでプロセスごと無い：再開か新しいセッションで続ける
            self.live[task_id] = live
        if live.idle:
            live.idle.cancel()
            live.idle = None
        live.driver = asyncio.create_task(self._next_round(task_id, live, text, rnd), name=f"task-{task_id}-r{rnd}")

    async def _next_round(self, task_id: str, live: Live, text: str, rnd: int) -> None:
        try:
            await self._on_event(task_id, {"type": "started", "agent": self._actor(task_id), "round": rnd})
            await self._continue(task_id, live, revision_prompt(text), f"レビューでの修正の指示: {text}")
            await self._pump(task_id, live)
        except asyncio.CancelledError:
            raise
        except AdapterError as e:
            await self._finish(task_id, st.FAILURE, str(e))
        except Exception as e:  # noqa: BLE001
            log.exception("タスク %s の差し戻しでエラー", task_id)
            await self._finish(task_id, st.FAILURE, f"Hub 内部のエラー: {type(e).__name__}: {e}")

    # ------------------------------------------------------------ 終了
    async def _finish(self, task_id: str, status: str, summary: str, hist: str | None = None) -> None:
        t = self.store.get(task_id)
        if t is None or t["status"] in st.FINISHED:
            return
        self._disarm(task_id)
        fields: dict[str, Any] = {"status": status, "summary": summary, "question": None, "result_ready": None,
                                  "acked": 0}
        if status == st.SUCCESS:
            fields["pct"] = 100.0
        self.store.update(task_id, **fields)
        if hist != "":   # "" なら対話ログに書かない（approve は review と result_ready で記録済み）
            self.store.add_history(task_id, hist or ("result" if status == st.SUCCESS else "system"),
                                   self._actor(task_id) if status == st.SUCCESS else "hub", summary)
        log.info("終了: %s %s", task_id, status)
        live = self.live.pop(task_id, None)
        if live is not None:
            if live.idle:
                live.idle.cancel()
            try:
                await live.adapter.close()
            except Exception:  # noqa: BLE001
                log.exception("終了時の後片付けに失敗: %s", task_id)
        t = self.store.get(task_id)
        assert t is not None
        await self.broadcast({"type": "result", "task_id": task_id, "status": status, "summary": summary,
                              "usage": public_usage(t["usage"])})

    async def _cancel_task(self, task_id: str, summary: str) -> None:
        live = self.live.get(task_id)
        self._disarm(task_id)
        if live is not None:
            # 先に読み手を止める：アダプタを止めたときに出る「中断されました」のエラーで、失敗になってしまわないように
            if live.waiter and not live.waiter[1].done():
                live.waiter[1].cancel()
            if live.driver and live.driver is not asyncio.current_task():
                live.driver.cancel()
                try:
                    await live.driver
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
            try:
                await live.adapter.cancel()
            except Exception:  # noqa: BLE001
                log.exception("キャンセルの後片付けに失敗: %s", task_id)
        self.pending_interrupts.pop(task_id, None)
        await self._finish(task_id, st.CANCELLED, summary)

    # ------------------------------------------------------------ 割り込み・キャンセル・ack
    async def interrupt(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        text = str(msg.get("text") or "").strip()
        t = self.store.get(task_id)
        if t is None or t["status"] not in st.ACTIVE:
            raise RequestError("作業中のタスクではありません", task_id or None)
        if not text:
            raise RequestError("text が空です", task_id)
        live = self.live.get(task_id)
        if live is None:
            # 承認待ち：始まったら最初に渡す
            self.pending_interrupts.setdefault(task_id, []).append(text)
            result = "queued"
            acks = True
        else:
            acks = getattr(live.adapter, "acks_interrupts", False)
            if acks:
                await self._on_event(task_id, {"type": "say", "text": f"「{_clip(text)}」、受け取ったよ。"})
            result = await live.adapter.interrupt(text)
        if acks:
            follow = {"queued": "作業が始まったら伝えるね。",
                      "delivered": "作業の区切りで伝えるね。",
                      "dropped": "ごめん、もう仕上げに入っていて伝えられなかった…"}[result]
            await self._on_event(task_id, {"type": "say", "text": follow})
        live2 = self.live.get(task_id)
        if live2:
            live2.ctx.log_raw("hub", f"interrupt {result}: {text}")

    async def cancel(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None or t["status"] not in st.CANCELABLE:
            raise RequestError("作業中のタスクではありません", task_id or None)
        await self._cancel_task(task_id, "キャンセルしました。")

    async def ack(self, msg: dict[str, Any]) -> None:
        task_id = str(msg.get("task_id") or "")
        t = self.store.get(task_id)
        if t is None:
            raise RequestError("そのタスクはありません", task_id or None)
        if t["status"] not in st.FINISHED:
            raise RequestError("まだ終わっていないタスクです", task_id)
        if not t["acked"]:
            self.store.update(task_id, acked=1)


def _now() -> float:
    import time
    return time.time()
