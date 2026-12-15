"""`acp` アダプタ：汎用の ACP（Agent Client Protocol）クライアント。JSON-RPC 2.0 over stdio（1行1メッセージ）。

ACP のスキーマ（@agentclientprotocol/sdk 0.26.0 の schema.json）と、pi-acp 0.0.36 のソースで確かめた内容
（docs/design/agent-workflow.md §3.4 の表に結果を書いてある）:

  Hub → エージェント  initialize{protocolVersion:1, clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}}
                      session/new{cwd, mcpServers:[]}  /  session/load{sessionId, cwd, mcpServers:[]}（agentCapabilities.loadSession のとき）
                      session/prompt{sessionId, prompt:[{type:"text", text}]} → {stopReason, usage?}
                      session/cancel{sessionId}（通知）  /  session/close{sessionId}（sessionCapabilities.close のとき）
  エージェント → Hub  session/update{sessionId, update:{sessionUpdate: …}}（通知）
                      session/request_permission{sessionId, toolCall, options:[{optionId,name,kind}]}（リクエスト。
                      Hub は応答を保留して質問にし、答えが来てから {outcome:{outcome:"selected",optionId}} で返す）

- クライアント側の fs と terminal は持たない（エージェントが自分で読み書き・実行する）。fs/* terminal/* を送られたら
  「メソッドが無い」で返す。
- session/load の間に来る session/update は、過去の会話の再生なので捨てる。
- 消費トークンは session/prompt の応答の usage（ACP では UNSTABLE）だけを数える。session/update の usage_update は
  文脈の使用量（コンテキストウィンドウ）で、消費トークンの合計ではないので数えない。
- Windows の npm の .ps1 / .cmd の shim は procutil.resolve_command が解決する。
"""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any, Awaitable, Callable

from ..procutil import child_env, kill_and_wait, resolve_command, start_process
from .base import Adapter, AdapterError, DEFAULT_CAPABILITIES, short
from .claude_code import estimate_pct

log = logging.getLogger(__name__)

PROTOCOL_VERSION = 1
AUTH_REQUIRED = -32000
METHOD_NOT_FOUND = -32601


class AcpError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


class JsonRpcPeer:
    """JSON-RPC 2.0 の双方向の端点（1行1メッセージ）。"""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter,
                 on_request: Callable[[str, dict[str, Any], Any], Awaitable[Any]],
                 on_notification: Callable[[str, dict[str, Any]], Awaitable[None]],
                 on_line: Callable[[str, str], None] | None = None):
        self.reader = reader
        self.writer = writer
        self.on_request = on_request
        self.on_notification = on_notification
        self.on_line = on_line or (lambda d, s: None)
        self._next_id = 0
        self._pending: dict[Any, asyncio.Future] = {}
        self._tasks: set[asyncio.Task] = set()
        self._reader_task: asyncio.Task | None = None
        self.closed = False

    def start(self) -> None:
        self._reader_task = asyncio.create_task(self._read_loop(), name="acp-reader")

    async def _read_loop(self) -> None:
        try:
            async for raw in self.reader:
                line = raw.decode("utf-8", "replace").strip()
                if not line:
                    continue
                self.on_line("in", line)
                try:
                    msg = json.loads(line)
                except ValueError:
                    log.debug("JSON でない行を無視: %s", line[:100])
                    continue
                if isinstance(msg, dict):
                    self._dispatch(msg)
        except (asyncio.CancelledError, ConnectionError):
            pass
        except Exception:  # noqa: BLE001
            log.exception("ACP の読み取りでエラー")
        finally:
            self.closed = True
            self.fail_all(ConnectionError("エージェントとの接続が閉じました"))

    def _dispatch(self, msg: dict[str, Any]) -> None:
        method = msg.get("method")
        if isinstance(method, str):
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            if "id" in msg:
                self._spawn(self._serve(msg["id"], method, params))
            else:
                self._spawn(self._notify_safe(method, params))
        elif "id" in msg:
            fut = self._pending.pop(msg["id"], None)
            if fut is None or fut.done():
                return
            if isinstance(msg.get("error"), dict):
                e = msg["error"]
                fut.set_exception(AcpError(int(e.get("code", -32603)), str(e.get("message", "")), e.get("data")))
            else:
                fut.set_result(msg.get("result"))

    def _spawn(self, coro: Awaitable[None]) -> None:
        t = asyncio.create_task(coro)
        self._tasks.add(t)
        t.add_done_callback(self._tasks.discard)

    async def _notify_safe(self, method: str, params: dict[str, Any]) -> None:
        try:
            await self.on_notification(method, params)
        except Exception:  # noqa: BLE001
            log.exception("通知 %s の処理でエラー", method)

    async def _serve(self, rid: Any, method: str, params: dict[str, Any]) -> None:
        try:
            result = await self.on_request(method, params, rid)
            await self._write({"jsonrpc": "2.0", "id": rid, "result": result if result is not None else {}})
        except AcpError as e:
            await self._write({"jsonrpc": "2.0", "id": rid, "error": {"code": e.code, "message": e.message}})
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            log.exception("リクエスト %s の処理でエラー", method)
            await self._write({"jsonrpc": "2.0", "id": rid, "error": {"code": -32603, "message": f"{type(e).__name__}"}})

    async def _write(self, obj: dict[str, Any]) -> None:
        if self.closed:
            return
        line = json.dumps(obj, ensure_ascii=False)
        self.on_line("out", line)
        try:
            self.writer.write(line.encode("utf-8") + b"\n")
            await self.writer.drain()
        except (ConnectionError, OSError, RuntimeError):
            self.closed = True

    async def request(self, method: str, params: dict[str, Any], timeout: float | None = None) -> Any:
        if self.closed:
            raise ConnectionError("エージェントとの接続が閉じています")
        self._next_id += 1
        rid = self._next_id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        await self._write({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        try:
            return await asyncio.wait_for(fut, timeout) if timeout else await fut
        except asyncio.TimeoutError as e:
            self._pending.pop(rid, None)
            raise AcpError(-32001, f"{method} が {timeout:g} 秒で返りませんでした") from e
        finally:
            self._pending.pop(rid, None)

    async def notify(self, method: str, params: dict[str, Any]) -> None:
        await self._write({"jsonrpc": "2.0", "method": method, "params": params})

    def fail_all(self, exc: Exception) -> None:
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_exception(exc)
        self._pending.clear()

    async def aclose(self) -> None:
        self.closed = True
        self.fail_all(ConnectionError("閉じました"))
        for t in list(self._tasks):
            t.cancel()
        if self._reader_task:
            self._reader_task.cancel()


def usage_event(u: Any, last: dict[str, int] | None) -> dict[str, Any] | None:
    """session/prompt の応答の usage を、そのターンの増加分のイベントにする。
    last があれば累計として扱い、前回との差を出す（agent の設定 usage_mode = "cumulative"）。"""
    if not isinstance(u, dict):
        return None

    def n(key: str) -> int:
        v = u.get(key)
        return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else 0
    cur = {"input": n("inputTokens"), "output": n("outputTokens"), "cache_write": n("cachedWriteTokens"),
           "cache_read": n("cachedReadTokens"), "total": n("totalTokens")}
    if not any(cur.values()):
        return None
    if last is not None:
        delta = {k: max(0, cur[k] - last.get(k, 0)) for k in cur}
        last.update(cur)
        cur = delta
    return {"type": "usage", **cur}


class AcpAdapter(Adapter):
    requires_approval = True
    #: ここは設定を書かなかったときの既定。実際の対応はエージェントごとに [agents.<id>.capabilities] で書く
    #: （pi-acp は権限の確認を送らず、消費トークンも報告しない。例は hub.example.toml）
    capabilities = {**DEFAULT_CAPABILITIES, "permission_requests": True, "clarify": True, "resume": True,
                    "usage": True, "multi_turn": True}

    def __init__(self, ctx):
        super().__init__(ctx)
        a = ctx.agent
        self.command = a.get("command") or ""
        self.args = [str(x) for x in a.get("args") or []]
        self.env = {str(k): str(v) for k, v in (a.get("env") or {}).items()}
        self.start_timeout = float(a.get("start_timeout_sec") or 180)
        self.idle_timeout = float(a.get("idle_timeout_sec") or 1800)
        self.cumulative_usage = str(a.get("usage_mode") or "turn") == "cumulative"
        self._last_usage: dict[str, int] | None = {} if self.cumulative_usage else None
        self.proc: asyncio.subprocess.Process | None = None
        self.peer: JsonRpcPeer | None = None
        self.session_id = ""
        self.agent_caps: dict[str, Any] = {}
        self.agent_info: dict[str, Any] = {}
        self._closed = False
        self._replaying = False
        self._prompt_task: asyncio.Task | None = None
        self._tasks: list[asyncio.Task] = []
        self._perm: dict[str, asyncio.Future] = {}
        self._segments: list[str] = [""]
        self._steps = 0
        self._last_activity = 0.0

    def describe(self) -> dict[str, Any]:
        cmd = self.command if isinstance(self.command, str) else " ".join(self.command)
        return {"permission_mode": "ACP", "allowed_tools": [], "command": " ".join([cmd, *self.args]).strip()}

    # ------------------------------------------------------------ 起動
    async def start(self, prompt: str, resume: dict[str, Any] | None = None) -> None:
        if not self.command:
            raise AdapterError("エージェントの command が設定されていません")
        cwd = str(Path(self.ctx.cwd).resolve()) if self.ctx.cwd else str(Path.cwd())
        base = [self.command] if isinstance(self.command, str) else list(self.command)
        try:
            argv = resolve_command(base + self.args)
        except Exception as e:  # noqa: BLE001
            raise AdapterError(f"エージェントを起動できません: {e}") from e
        self.ctx.log_raw("hub", "argv: " + json.dumps(argv, ensure_ascii=False))
        try:
            self.proc = await start_process(argv, cwd=self.ctx.cwd, env=child_env(self.env))
        except OSError as e:
            raise AdapterError(f"エージェントを起動できません: {e}") from e
        assert self.proc.stdout and self.proc.stdin and self.proc.stderr
        self.peer = JsonRpcPeer(self.proc.stdout, self.proc.stdin, self._on_request, self._on_notification,
                                lambda d, s: self.ctx.log_raw("acp-" + d, s))
        self.peer.start()
        self._tasks.append(asyncio.create_task(self._read_stderr()))
        self._tasks.append(asyncio.create_task(self._watch_exit()))
        try:
            await asyncio.wait_for(self._open_session(cwd, resume), self.start_timeout)
        except asyncio.TimeoutError as e:
            await self._kill()
            raise AdapterError(f"エージェントが {int(self.start_timeout)} 秒で起動しませんでした") from e
        except AcpError as e:
            await self._kill()
            raise AdapterError(_friendly(e)) from e
        except (ConnectionError, OSError) as e:
            await self._kill()
            raise AdapterError(f"エージェントとの通信に失敗しました: {e}") from e
        except AdapterError:
            await self._kill()
            raise
        self._last_activity = asyncio.get_running_loop().time()
        self._tasks.append(asyncio.create_task(self._watchdog()))
        await self._begin(prompt)

    async def _open_session(self, cwd: str, resume: dict[str, Any] | None) -> None:
        assert self.peer
        init = await self.peer.request("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False},
            "clientInfo": {"name": "hoshikuzu-hub", "title": "星屑夢境 Agent Hub", "version": _hub_version()}})
        init = init if isinstance(init, dict) else {}
        self.agent_caps = init.get("agentCapabilities") if isinstance(init.get("agentCapabilities"), dict) else {}
        self.agent_info = init.get("agentInfo") if isinstance(init.get("agentInfo"), dict) else {}
        if int(init.get("protocolVersion") or 0) != PROTOCOL_VERSION:
            raise AdapterError(f"対応していない ACP のバージョンです: {init.get('protocolVersion')}")
        sid = str((resume or {}).get("session_id") or "")
        if resume and sid:
            if not self.agent_caps.get("loadSession"):
                raise AdapterError("このエージェントは session/load に対応していません")
            self._replaying = True
            try:
                await self.peer.request("session/load", {"sessionId": sid, "cwd": cwd, "mcpServers": []})
            finally:
                self._replaying = False
            self.session_id = sid
        else:
            res = await self.peer.request("session/new", {"cwd": cwd, "mcpServers": []})
            sid = str((res or {}).get("sessionId") or "")
            if not sid:
                raise AdapterError("session/new の応答に sessionId がありません")
            self.session_id = sid

    # ------------------------------------------------------------ ターン
    async def prompt(self, text: str) -> None:
        if not self.alive:
            raise AdapterError("セッションが閉じています")
        await self._begin(text)

    async def _begin(self, text: str) -> None:
        self._segments = [""]
        self._last_activity = asyncio.get_running_loop().time()
        self._prompt_task = asyncio.create_task(self._run_prompt(text), name=f"acp-prompt-{self.ctx.task_id}")

    async def _run_prompt(self, text: str) -> None:
        assert self.peer
        try:
            res = await self.peer.request("session/prompt", {"sessionId": self.session_id,
                                                              "prompt": [{"type": "text", "text": text}]})
        except AcpError as e:
            await self.ctx.send({"type": "error", "message": _friendly(e)})
            return
        except (ConnectionError, OSError):
            if not self._closed:
                await self.ctx.send({"type": "error", "message": "エージェントのプロセスが途中で終了しました。"})
            return
        except asyncio.CancelledError:
            raise
        res = res if isinstance(res, dict) else {}
        u = usage_event(res.get("usage"), self._last_usage)
        if u:
            await self.ctx.send(u)
        reason = str(res.get("stopReason") or "end_turn")
        final = self._final_text()
        if final:
            await self.ctx.say(short(final))
        if reason == "refusal":
            await self.ctx.send({"type": "error", "message": "エージェントが作業を断りました。"})
            return
        if reason == "cancelled":
            await self.ctx.send({"type": "error", "message": "エージェントが作業を中断しました。"})
            return
        note = {"max_tokens": "\n（最大トークン数に達して終わりました）",
                "max_turn_requests": "\n（リクエストの上限に達して終わりました）"}.get(reason, "")
        await self.ctx.send({"type": "turn_end", "final_text": (final or "作業が終わりました。") + note, "ok": True})

    def _final_text(self) -> str:
        """そのターンの最後のメッセージ（ツールの合間の独り言ではなく、締めの報告）。"""
        for seg in reversed(self._segments):
            if seg.strip():
                return seg.strip()
        return ""

    # ------------------------------------------------------------ エージェントからの通知とリクエスト
    def _touch(self) -> None:
        self._last_activity = asyncio.get_running_loop().time()

    async def _on_notification(self, method: str, params: dict[str, Any]) -> None:
        self._touch()
        if method != "session/update" or self._replaying:
            return
        upd = params.get("update")
        if not isinstance(upd, dict):
            return
        kind = upd.get("sessionUpdate")
        if kind == "agent_message_chunk":
            c = upd.get("content")
            if isinstance(c, dict) and c.get("type") == "text" and isinstance(c.get("text"), str):
                self._segments[-1] += c["text"]
        elif kind == "tool_call":
            self._steps += 1
            await self._flush_say()
            title = str(upd.get("title") or upd.get("kind") or "作業")
            cwd = str(self.ctx.cwd).replace("\\", "/").rstrip("/") + "/" if self.ctx.cwd else ""
            title = title.replace("\\", "/")
            if cwd and cwd.lower() in title.lower():
                i = title.lower().index(cwd.lower())
                title = title[:i] + title[i + len(cwd):]
            await self.ctx.progress(estimate_pct(self._steps), short(title, 48))
        # tool_call_update / plan / agent_thought_chunk / usage_update / available_commands_update などは使わない

    async def _flush_say(self) -> None:
        seg = self._segments[-1]
        if seg.strip():
            await self.ctx.say(short(seg))
            self._segments.append("")

    async def _on_request(self, method: str, params: dict[str, Any], rid: Any) -> Any:
        self._touch()
        if method == "session/request_permission":
            return await self._request_permission(params, str(rid))
        # クライアント側の fs と terminal は持たない（initialize で false と伝えてある）
        raise AcpError(METHOD_NOT_FOUND, f"Method not found: {method}")

    async def _request_permission(self, params: dict[str, Any], key: str) -> dict[str, Any]:
        """応答を保留して質問にし、答えが来てから選ばれた選択肢で返す（エージェントはそのあいだ止まる）。"""
        raw_opts = [o for o in params.get("options") or [] if isinstance(o, dict) and o.get("optionId")]
        if not raw_opts:
            return {"outcome": {"outcome": "cancelled"}}
        tc = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
        text = str(tc.get("title") or "この操作を実行してもよいですか？")
        detail: dict[str, Any] = {"tool_kind": str(tc.get("kind") or ""), "tool_call_id": str(tc.get("toolCallId") or "")}
        if tc.get("rawInput") is not None:
            detail["raw_input"] = short(json.dumps(tc["rawInput"], ensure_ascii=False), 800)
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._perm[key] = fut
        await self._flush_say()
        await self.ctx.send({"type": "question", "key": key, "kind": "permission", "text": text,
                             "options": [{"id": str(o["optionId"]), "label": str(o.get("name") or o["optionId"]),
                                          "kind": str(o.get("kind") or "")} for o in raw_opts],
                             "allow_text": False, "detail": detail})
        try:
            chosen = await fut
        finally:
            self._perm.pop(key, None)
            self._touch()
        if chosen is None:
            return {"outcome": {"outcome": "cancelled"}}
        return {"outcome": {"outcome": "selected", "optionId": chosen}}

    async def answer(self, key: str, option_id: str | None, text: str | None) -> None:
        fut = self._perm.get(key)
        if fut is not None and not fut.done():
            fut.set_result(option_id)

    # ------------------------------------------------------------ 見張り
    async def _read_stderr(self) -> None:
        assert self.proc and self.proc.stderr
        async for raw in self.proc.stderr:
            self.ctx.log_raw("stderr", raw.decode("utf-8", "replace").rstrip("\r\n"))

    async def _watch_exit(self) -> None:
        assert self.proc
        code = await self.proc.wait()
        if self.peer:
            self.peer.fail_all(ConnectionError(f"エージェントが終了しました（終了コード {code}）"))
        if not self._closed:
            await self.ctx.send({"type": "exited", "code": code})

    async def _watchdog(self) -> None:
        """動きが idle_timeout_sec のあいだ無ければ止める。人の答えを待っているあいだは数えない。"""
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(max(0.05, min(5.0, self.idle_timeout / 4)))
            if self._perm or self._prompt_task is None or self._prompt_task.done():
                self._touch()
                continue
            if loop.time() - self._last_activity > self.idle_timeout:
                await self.ctx.send({"type": "error",
                                     "message": f"エージェントが {int(self.idle_timeout)} 秒のあいだ動かなかったため止めました。"})
                await self._kill()
                return

    # ------------------------------------------------------------ 止める・閉じる
    @property
    def alive(self) -> bool:
        return bool(self.proc and self.proc.returncode is None and not self._closed and self.session_id
                    and self.peer and not self.peer.closed)

    def session_info(self) -> dict[str, Any]:
        return {"session_id": self.session_id, "load_session": bool(self.agent_caps.get("loadSession")),
                "agent": self.agent_info.get("name", "")}

    async def cancel(self) -> None:
        if self.peer and self.session_id and self.alive:
            try:
                await self.peer.notify("session/cancel", {"sessionId": self.session_id})
            except Exception:  # noqa: BLE001
                pass
        for fut in list(self._perm.values()):
            if not fut.done():
                fut.set_result(None)
        t = self._prompt_task
        if t is not None and not t.done():
            await asyncio.wait({t}, timeout=1.5)
        await self._kill()

    async def close(self) -> None:
        """プロセスを閉じる。session/close があれば先に送る（セッションは session/load で再開できる）。"""
        if self.peer and self.session_id and self.alive and (self.agent_caps.get("sessionCapabilities") or {}).get("close") is not None:
            try:
                await self.peer.request("session/close", {"sessionId": self.session_id}, timeout=3)
            except Exception:  # noqa: BLE001
                pass
        await self._kill()

    async def _kill(self) -> None:
        self._closed = True
        for fut in list(self._perm.values()):
            if not fut.done():
                fut.set_result(None)
        t = self._prompt_task
        me = asyncio.current_task()
        if self.proc is not None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
            except (OSError, RuntimeError):
                pass
            if self.proc.returncode is None:
                try:
                    await asyncio.wait_for(self.proc.wait(), 1.5)
                except asyncio.TimeoutError:
                    await kill_and_wait(self.proc)
        if self.peer:
            await self.peer.aclose()
        for task in [t, *self._tasks]:
            if task is not None and task is not me and not task.done():
                task.cancel()


def _friendly(e: AcpError) -> str:
    if e.code == AUTH_REQUIRED and "uthentication" in e.message:
        return f"エージェントの認証が必要です: {e.message}"
    return f"エージェントがエラーを返しました（{e.code}）: {short(e.message, 160)}"


def _hub_version() -> str:
    from .. import __version__
    return __version__
