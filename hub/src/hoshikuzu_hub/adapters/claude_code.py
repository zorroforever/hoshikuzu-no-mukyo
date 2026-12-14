"""claude-code アダプタ。

claude 2.1.346 の --help で確かめたフラグで、非対話のストリーミングモードで起動する:
  claude -p --output-format stream-json --input-format stream-json --verbose --replay-user-messages
         --permission-mode <mode> --permission-prompts none [--allowedTools a,b] [--disallowedTools ...]
         [--max-turns N] [--model M] <extra_args>
- プロンプトは引数ではなく stdin に stream-json の user メッセージとして渡す（引用の問題が起きない）。
- --permission-prompts none: 承認が要る操作は自動で拒否される（非対話で止まらない）。
- --max-turns は --help には出ないが受け付けられる（2.1.346 で確認）。
- stream-json 入力では user メッセージ1つが1ターンになり、各ターンの終わりに result が出る。
  ターンの途中で送ったメッセージは、いまのターンの後に次のターンとして処理される（実機で確認）。
  送ったメッセージの数だけ result が出たら stdin を閉じ、claude は終了する。
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from ..procutil import kill_and_wait, resolve_command, start_process, child_env
from .base import Outcome, RunAdapter, short

log = logging.getLogger(__name__)

PATH_TOOLS = {"Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "NotebookRead"}


def user_message(text: str) -> str:
    return json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]},
                       "parent_tool_use_id": None, "session_id": ""}, ensure_ascii=False) + "\n"


def estimate_pct(steps: int) -> float:
    """進捗の推定値。初期化で 5%、assistant の発話・ツール使用ごとに残りの 15% ずつ近づき 90% で頭打ち。
    受け入れ確認は 95%、result で 100%。"""
    return min(90.0, 5.0 + 85.0 * (1.0 - 0.85 ** steps))


def tool_step(name: str, inp: Any, cwd: str | None = None) -> str:
    """ツールの使用を progress.step の文言にする（例「Edit: src/foo.ts」）。"""
    inp = inp if isinstance(inp, dict) else {}
    target = ""
    if name in PATH_TOOLS:
        target = str(inp.get("file_path") or inp.get("notebook_path") or inp.get("path") or "")
        if cwd and target:
            norm_t = target.replace("\\", "/")
            norm_c = cwd.replace("\\", "/").rstrip("/") + "/"
            if norm_t.lower().startswith(norm_c.lower()):
                target = norm_t[len(norm_c):]
            else:
                target = norm_t
    elif name in ("Bash", "PowerShell"):
        target = str(inp.get("command") or "")
    elif name in ("Glob", "Grep"):
        target = str(inp.get("pattern") or "")
    elif name in ("WebFetch",):
        target = str(inp.get("url") or "")
    elif name in ("WebSearch",):
        target = str(inp.get("query") or "")
    target = " ".join(target.split())
    return short(f"{name}: {target}" if target else name, 48)


class ClaudeCodeAdapter(RunAdapter):
    requires_approval = True
    acks_interrupts = True

    def __init__(self, ctx):
        super().__init__(ctx)
        a = ctx.agent
        self.command = a.get("command") or "claude"
        self.permission_mode = str(a.get("permission_mode") or "acceptEdits")
        self.allowed_tools = list(a.get("allowed_tools") or [])
        self.disallowed_tools = list(a.get("disallowed_tools") or [])
        self.max_turns = int(a.get("max_turns") or 0)
        self.model = str(a.get("model") or "")
        self.extra_args = [str(x) for x in a.get("extra_args") or []]
        self.timeout_sec = float(a.get("timeout_sec") or 1800)
        self.idle_close_sec = float(a.get("interrupt_idle_close_sec") or 30)
        self.proc: asyncio.subprocess.Process | None = None
        self.stdin_open = False
        self.sent = 0
        self.results = 0
        self.steps = 0
        self.last_result: dict[str, Any] | None = None
        self._idle_handle: asyncio.TimerHandle | None = None

    def cli_args(self) -> list[str]:
        args = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
                "--replay-user-messages", "--permission-mode", self.permission_mode, "--permission-prompts", "none"]
        if self.allowed_tools:
            args += ["--allowedTools", ",".join(self.allowed_tools)]
        if self.disallowed_tools:
            args += ["--disallowedTools", ",".join(self.disallowed_tools)]
        if self.max_turns > 0:
            args += ["--max-turns", str(self.max_turns)]
        if self.model:
            args += ["--model", self.model]
        return args + self.extra_args

    def describe(self) -> dict[str, Any]:
        cmd = self.command if isinstance(self.command, str) else " ".join(self.command)
        return {"permission_mode": self.permission_mode, "allowed_tools": self.allowed_tools,
                "disallowed_tools": self.disallowed_tools, "max_turns": self.max_turns,
                "model": self.model or "(既定)", "command": cmd}

    # ------------------------------------------------------------ 実行
    async def run(self) -> Outcome:
        base = [self.command] if isinstance(self.command, str) else list(self.command)
        argv = resolve_command(base + self.cli_args())
        self.ctx.log_raw("hub", "argv: " + json.dumps(argv, ensure_ascii=False))
        self.proc = await start_process(argv, cwd=self.ctx.cwd, env=child_env())
        self.stdin_open = True
        await self._send(self.ctx.prompt)
        for text in self.ctx.pending_interrupts:
            await self._send(text)
        self.ctx.pending_interrupts.clear()
        err_task = asyncio.create_task(self._read_stderr())
        try:
            await asyncio.wait_for(self._read_stdout(), self.timeout_sec)
        except asyncio.TimeoutError:
            await kill_and_wait(self.proc)
            return Outcome(False, f"Claude Code が {int(self.timeout_sec)} 秒で終わらなかったため止めました。")
        except asyncio.CancelledError:
            err_task.cancel()
            raise
        finally:
            self._cancel_idle()
        code = await self.proc.wait()
        try:
            await asyncio.wait_for(err_task, 5)
        except asyncio.TimeoutError:
            err_task.cancel()
        r = self.last_result
        if r is None:
            return Outcome(False, f"Claude Code が結果を返さずに終了しました（終了コード {code}）。")
        text = str(r.get("result") or "")
        if r.get("is_error") or r.get("subtype") != "success":
            reason = r.get("api_error_type") or r.get("terminal_reason") or r.get("subtype")
            return Outcome(False, f"Claude Code が失敗しました（{reason}）: {short(text, 120)}")
        if code != 0:
            return Outcome(False, f"Claude Code が終了コード {code} で終わりました: {short(text, 120)}")
        return Outcome(True, short(text, 160) or "作業が終わりました。")

    async def _send(self, text: str) -> None:
        assert self.proc and self.proc.stdin
        self.proc.stdin.write(user_message(text).encode("utf-8"))
        await self.proc.stdin.drain()
        self.sent += 1
        self.ctx.log_raw("stdin", text)

    def _close_stdin(self) -> None:
        if self.stdin_open and self.proc and self.proc.stdin:
            self.stdin_open = False
            try:
                self.proc.stdin.close()
            except (OSError, RuntimeError):
                pass
            self.ctx.log_raw("hub", "stdin closed")

    def _cancel_idle(self) -> None:
        if self._idle_handle:
            self._idle_handle.cancel()
            self._idle_handle = None

    async def _read_stderr(self) -> None:
        assert self.proc and self.proc.stderr
        async for raw in self.proc.stderr:
            self.ctx.log_raw("stderr", raw.decode("utf-8", "replace").rstrip("\r\n"))

    async def _read_stdout(self) -> None:
        assert self.proc and self.proc.stdout
        async for raw in self.proc.stdout:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if not line:
                continue
            self.ctx.log_raw("stdout", line)
            self._cancel_idle()
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict):
                await self.handle_event(ev)

    async def handle_event(self, ev: dict[str, Any]) -> None:
        """stream-json の1イベントをプロトコルのイベントに変換する。知らない type は無視。"""
        t = ev.get("type")
        if t == "system" and ev.get("subtype") == "init":
            if self.steps == 0:
                await self.ctx.progress(estimate_pct(0), "準備")
        elif t == "assistant":
            content = (ev.get("message") or {}).get("content") or []
            for item in content if isinstance(content, list) else []:
                if not isinstance(item, dict):
                    continue
                if item.get("type") == "text" and str(item.get("text", "")).strip():
                    self.steps += 1
                    await self.ctx.say(short(str(item["text"])))
                elif item.get("type") == "tool_use":
                    self.steps += 1
                    await self.ctx.progress(estimate_pct(self.steps),
                                            tool_step(str(item.get("name", "")), item.get("input"),
                                                      str(self.ctx.cwd) if self.ctx.cwd else None))
        elif t == "result":
            self.results += 1
            self.last_result = ev
            if self.results >= self.sent:
                self._close_stdin()
            else:
                # 送った割り込みの分のターンを待つ。来なければ一定時間で閉じる
                loop = asyncio.get_running_loop()
                self._idle_handle = loop.call_later(self.idle_close_sec, self._close_stdin)

    # ------------------------------------------------------------ 割り込み・キャンセル
    async def interrupt(self, text: str) -> str:
        if self.proc is None:
            self.ctx.pending_interrupts.append(text)
            return "queued"
        if not self.stdin_open or self.proc.returncode is not None:
            return "dropped"
        try:
            await self._send(text)
        except (OSError, RuntimeError, ConnectionError):
            return "dropped"
        self._cancel_idle()
        return "delivered"

    async def cancel(self) -> None:
        self._cancel_idle()
        if self.proc is not None:
            await kill_and_wait(self.proc)
        await super().cancel()
