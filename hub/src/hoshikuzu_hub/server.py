"""WebSocket サーバー。プロトコル v3（docs/agent-protocol.md）を話す。hello の protocol 2 も受け付ける。

- 1テキストフレーム = 1 JSON オブジェクト。
- 接続後5秒以内に正しい hello が無ければ切断。
- Origin ヘッダのある接続（ブラウザ）は、allowed_origins に無ければハンドシェイクで拒否。
- メッセージの振り分けは register() で足せる（フェーズ3の人格対話など）。
- protocol 2 のクライアントには v2 の形で見せる（question → approval_request、approve、v2 の snapshot の status）。
"""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
from pathlib import PurePath
from typing import Any, Awaitable, Callable

from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

from . import PROTOCOL_VERSION, SUPPORTED_PROTOCOLS, __version__
from .config import HubConfig
from . import store as st
from .adapters import ADAPTERS
from .store import TaskStore
from .tasks import RequestError, TaskManager, needs_approval_for
from .token import load_or_create_token

log = logging.getLogger(__name__)

Handler = Callable[[ServerConnection, dict[str, Any]], Awaitable[None]]

CLOSE_NO_HELLO = 4001
CLOSE_BAD_HELLO = 4003
MAX_MESSAGE = 1 << 20


class Hub:
    def __init__(self, cfg: HubConfig):
        self.cfg = cfg
        cfg.data_dir.mkdir(parents=True, exist_ok=True)
        cfg.logs_dir.mkdir(parents=True, exist_ok=True)
        self.token = load_or_create_token(cfg.token_path)
        self.store = TaskStore(cfg.db_path)
        self.tasks = TaskManager(cfg, self.store, self.broadcast)
        #: 接続 -> hello で決まったプロトコル（2 か 3）
        self.clients: dict[ServerConnection, int] = {}
        self.handlers: dict[str, Handler] = {}
        self._server = None
        self.register("submit", self._submit)
        self.register("approve", lambda ws, m: self.tasks.approve(m))
        self.register("answer", lambda ws, m: self.tasks.answer(m))
        self.register("review", lambda ws, m: self.tasks.review(m))
        self.register("history", self._history)
        self.register("interrupt", lambda ws, m: self.tasks.interrupt(m))
        self.register("cancel", lambda ws, m: self.tasks.cancel(m))
        self.register("ack", lambda ws, m: self.tasks.ack(m))

    async def _submit(self, ws: ServerConnection, msg: dict[str, Any]) -> None:
        if self.clients.get(ws, PROTOCOL_VERSION) >= 3:
            await self.tasks.submit(msg)
        else:
            await self.tasks.submit_v2(msg)

    async def _history(self, ws: ServerConnection, msg: dict[str, Any]) -> None:
        await self._send(ws, self.tasks.history(str(msg.get("task_id") or "")))

    def register(self, msg_type: str, handler: Handler) -> None:
        """メッセージ type ごとの処理を登録する（後のフェーズで足す）。"""
        self.handlers[msg_type] = handler

    @property
    def port(self) -> int:
        assert self._server is not None
        return self._server.sockets[0].getsockname()[1]

    async def start(self) -> None:
        self.tasks.recover()
        self._server = await serve(self._connection, self.cfg.host, self.cfg.port,
                                   process_request=self._check_origin, max_size=MAX_MESSAGE)
        log.info("Agent Hub %s: ws://%s:%d で待ち受けます（トークン: %s）",
                 __version__, self.cfg.host, self.port, self.cfg.token_path)

    async def stop(self, graceful: bool = True) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        await self.tasks.shutdown(graceful=graceful)
        self.store.close()
        log.info("Agent Hub を停止しました")

    # ------------------------------------------------------------ 接続
    def _check_origin(self, connection: ServerConnection, request: Request) -> Response | None:
        origin = request.headers.get("Origin")
        if origin is not None and origin not in self.cfg.allowed_origins:
            log.warning("Origin つきの接続を拒否しました: %s", origin[:100])
            return connection.respond(403, "Origin not allowed\n")
        return None

    def welcome(self, protocol: int = PROTOCOL_VERSION) -> dict[str, Any]:
        agents = []
        for a in self.cfg.agents.values():
            agents.append({"id": a["id"], "name": a.get("name", a["id"]),
                           "requires_approval": needs_approval_for(self.cfg, a),
                           "capabilities": ADAPTERS[a["adapter"]].capabilities_for(a)})
        quests = []
        for q in self.cfg.quests:
            entry = {k: q[k] for k in ("id", "title", "description", "agent", "worker_npc", "rewards") if k in q}
            if q.get("project"):
                # ゲームの掲示板に「対象プロジェクト」を出すための表示名（ディレクトリ名だけ。パスは送らない）
                entry["project_name"] = PurePath(str(q["project"]).replace("\\", "/")).name
            quests.append(entry)
        msg = {"type": "welcome", "protocol": protocol, "hub": __version__, "agents": agents, "quests": quests}
        if protocol >= 3:
            # 許可リストのプロジェクト（パスは送らない）と、ヒロイン→エージェントの対応
            msg["projects"] = [{"id": p["id"], "name": p["name"]} for p in self.cfg.projects.values()]
            msg["heroines"] = [{"id": h, "agent": a} for h, a in self.cfg.heroines.items()]
            msg["limits"] = {"max_prompt_chars": self.cfg.max_prompt_chars,
                             "question_timeout_sec": self.cfg.question_timeout_sec}
        return msg

    async def _connection(self, ws: ServerConnection) -> None:
        peer = ws.remote_address
        try:
            raw = await asyncio.wait_for(ws.recv(), self.cfg.hello_timeout_sec)
        except asyncio.TimeoutError:
            await self._send(ws, {"type": "error", "message": "hello がありませんでした"})
            await ws.close(CLOSE_NO_HELLO, "no hello")
            return
        except ConnectionClosed:
            return
        msg = _parse(raw)
        if (msg is None or msg.get("type") != "hello" or msg.get("protocol") not in SUPPORTED_PROTOCOLS
                or not isinstance(msg.get("token"), str)
                or not hmac.compare_digest(msg["token"].encode("utf-8"), self.token.encode("utf-8"))):
            log.warning("hello が正しくないため切断しました: %s", peer)
            await self._send(ws, {"type": "error", "message": "hello が正しくありません（protocol 2 か 3 と token が必要です）"})
            await ws.close(CLOSE_BAD_HELLO, "bad hello")
            return
        client = str(msg.get("client", ""))[:80]
        log.info("接続: %s (%s)", peer, client)
        proto = int(msg["protocol"])
        self.clients[ws] = proto
        try:
            await self._send(ws, self.welcome(proto))
            await self._send(ws, self._snapshot_for(proto))
            async for raw in ws:
                await self._dispatch(ws, raw)
        except ConnectionClosed:
            pass
        finally:
            self.clients.pop(ws, None)
            log.info("切断: %s", peer)

    async def _dispatch(self, ws: ServerConnection, raw: str | bytes) -> None:
        msg = _parse(raw)
        if msg is None or not isinstance(msg.get("type"), str):
            log.warning("壊れたメッセージを無視しました")
            await self._send(ws, {"type": "error", "message": "JSON オブジェクトではないか、type がありません"})
            return
        t = msg["type"]
        if t == "hello":
            await self._send(ws, self._snapshot_for(self.clients.get(ws, PROTOCOL_VERSION)))
            return
        handler = self.handlers.get(t)
        if handler is None:
            log.debug("知らない type を無視: %s", t)
            return
        try:
            await handler(ws, msg)
        except RequestError as e:
            err: dict[str, Any] = {"type": "error", "message": str(e)}
            if e.task_id:
                err["task_id"] = e.task_id
            await self._send(ws, err)
        except Exception as e:  # noqa: BLE001
            log.exception("%s の処理でエラー", t)
            await self._send(ws, {"type": "error", "message": f"Hub 内部のエラー: {type(e).__name__}"})

    def _snapshot_for(self, proto: int) -> dict[str, Any]:
        snap = self.tasks.snapshot()
        return snap if proto >= 3 else v2_snapshot(snap)

    async def _send(self, ws: ServerConnection, msg: dict[str, Any]) -> None:
        try:
            await ws.send(json.dumps(msg, ensure_ascii=False))
        except ConnectionClosed:
            pass

    async def broadcast(self, msg: dict[str, Any]) -> None:
        cache: dict[int, str | None] = {}
        for ws, proto in list(self.clients.items()):
            if proto not in cache:
                out = msg if proto >= 3 else v2_message(msg)
                cache[proto] = json.dumps(out, ensure_ascii=False) if out is not None else None
            if cache[proto] is None:
                continue
            try:
                await ws.send(cache[proto])
            except ConnectionClosed:
                self.clients.pop(ws, None)


#: v2 のクライアントに見せない v3 のメッセージ
V3_ONLY = ("result_ready", "history_result")
#: v2 の snapshot の status に直す（v2 は awaiting_approval / running / success / failure / cancelled）
V2_STATUS = {st.VERIFYING: "running", st.AWAITING_REVIEW: "running"}


def v2_message(msg: dict[str, Any]) -> dict[str, Any] | None:
    """v3 のメッセージを v2 のクライアント向けに直す。見せられないものは None。"""
    t = msg.get("type")
    if t in V3_ONLY:
        return None
    if t == "question":
        if msg.get("kind") == "clarify":
            return None
        return {"type": "approval_request", "task_id": msg["task_id"], "request_id": msg["question_id"],
                "title": msg["text"], "detail": msg.get("detail") or {}}
    return msg


def v2_snapshot(snap: dict[str, Any]) -> dict[str, Any]:
    tasks = []
    for t in snap["tasks"]:
        e = dict(t)
        q = e.pop("pending_question", None)
        e.pop("result_ready", None)
        if e["status"] == st.WAITING_INPUT:
            if q and q.get("kind") in ("approval", "permission"):
                e["status"] = "awaiting_approval"
                e["pending_approval"] = {"request_id": q["question_id"], "title": q["text"],
                                         "detail": q.get("detail") or {}}
            else:
                e["status"] = "running"
        else:
            e["status"] = V2_STATUS.get(e["status"], e["status"])
        tasks.append(e)
    return {"type": "snapshot", "tasks": tasks}


def _parse(raw: str | bytes) -> dict[str, Any] | None:
    try:
        msg = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return msg if isinstance(msg, dict) else None
