"""WebSocket サーバー。プロトコル v2（docs/agent-protocol.md）を話す。

- 1テキストフレーム = 1 JSON オブジェクト。
- 接続後5秒以内に正しい hello が無ければ切断。
- Origin ヘッダのある接続（ブラウザ）は、allowed_origins に無ければハンドシェイクで拒否。
- メッセージの振り分けは register() で足せる（フェーズ3の人格対話など）。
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

from . import PROTOCOL_VERSION, __version__
from .config import HubConfig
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
        self.clients: set[ServerConnection] = set()
        self.handlers: dict[str, Handler] = {}
        self._server = None
        self.register("submit", lambda ws, m: self.tasks.submit(m))
        self.register("approve", lambda ws, m: self.tasks.approve(m))
        self.register("interrupt", lambda ws, m: self.tasks.interrupt(m))
        self.register("cancel", lambda ws, m: self.tasks.cancel(m))
        self.register("ack", lambda ws, m: self.tasks.ack(m))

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

    def welcome(self) -> dict[str, Any]:
        agents = [{"id": a["id"], "name": a.get("name", a["id"]),
                   "requires_approval": needs_approval_for(self.cfg, a)}
                  for a in self.cfg.agents.values()]
        quests = []
        for q in self.cfg.quests:
            entry = {k: q[k] for k in ("id", "title", "description", "agent", "worker_npc", "rewards") if k in q}
            if q.get("project"):
                # ゲームの掲示板に「対象プロジェクト」を出すための表示名（ディレクトリ名だけ。パスは送らない）
                entry["project_name"] = PurePath(str(q["project"]).replace("\\", "/")).name
            quests.append(entry)
        return {"type": "welcome", "protocol": PROTOCOL_VERSION, "hub": __version__, "agents": agents,
                "quests": quests}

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
        if (msg is None or msg.get("type") != "hello" or msg.get("protocol") != PROTOCOL_VERSION
                or not isinstance(msg.get("token"), str)
                or not hmac.compare_digest(msg["token"].encode("utf-8"), self.token.encode("utf-8"))):
            log.warning("hello が正しくないため切断しました: %s", peer)
            await self._send(ws, {"type": "error", "message": "hello が正しくありません（protocol 2 と token が必要です）"})
            await ws.close(CLOSE_BAD_HELLO, "bad hello")
            return
        client = str(msg.get("client", ""))[:80]
        log.info("接続: %s (%s)", peer, client)
        self.clients.add(ws)
        try:
            await self._send(ws, self.welcome())
            await self._send(ws, self.tasks.snapshot())
            async for raw in ws:
                await self._dispatch(ws, raw)
        except ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)
            log.info("切断: %s", peer)

    async def _dispatch(self, ws: ServerConnection, raw: str | bytes) -> None:
        msg = _parse(raw)
        if msg is None or not isinstance(msg.get("type"), str):
            log.warning("壊れたメッセージを無視しました")
            await self._send(ws, {"type": "error", "message": "JSON オブジェクトではないか、type がありません"})
            return
        t = msg["type"]
        if t == "hello":
            await self._send(ws, self.tasks.snapshot())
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

    async def _send(self, ws: ServerConnection, msg: dict[str, Any]) -> None:
        try:
            await ws.send(json.dumps(msg, ensure_ascii=False))
        except ConnectionClosed:
            pass

    async def broadcast(self, msg: dict[str, Any]) -> None:
        data = json.dumps(msg, ensure_ascii=False)
        for ws in list(self.clients):
            try:
                await ws.send(data)
            except ConnectionClosed:
                self.clients.discard(ws)


def _parse(raw: str | bytes) -> dict[str, Any] | None:
    try:
        msg = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return msg if isinstance(msg, dict) else None
