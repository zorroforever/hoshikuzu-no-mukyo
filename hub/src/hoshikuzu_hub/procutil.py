"""子プロセスの起動と終了（Windows / POSIX 共通）。入出力は常に UTF-8。"""
from __future__ import annotations

import asyncio
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path
from typing import Sequence

WINDOWS = sys.platform == "win32"
#: 1行の上限（claude の system/init 行は大きい）
STREAM_LIMIT = 16 * 1024 * 1024


class CommandNotFound(Exception):
    pass


def child_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """子プロセスの環境。コンソールのコードページに関係なく UTF-8 で話すようにする。"""
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    if not WINDOWS:
        env.setdefault("LANG", "C.UTF-8")
    # Hub 自身の接続トークン等は子に渡さない
    for k in list(env):
        if k.startswith("HOSHIKUZU_HUB_"):
            env.pop(k)
    if extra:
        env.update(extra)
    return env


def resolve_command(command: str | Sequence[str]) -> list[str]:
    """コマンドを実行可能な argv にする。先頭は shutil.which で解決する。
    Windows では .exe/.com はそのまま、.ps1 は PowerShell 経由、.cmd/.bat は cmd.exe 経由（npm の shim 用）。"""
    argv = [command] if isinstance(command, str) else list(command)
    if not argv or not argv[0]:
        raise CommandNotFound("コマンドが空です")
    exe = argv[0]
    found = shutil.which(exe)
    if not found and Path(exe).exists():
        found = str(Path(exe))
    if not found:
        raise CommandNotFound(f"コマンドが見つかりません: {exe}")
    rest = argv[1:]
    if WINDOWS:
        ext = Path(found).suffix.lower()
        if ext == ".ps1":
            ps = shutil.which("pwsh") or shutil.which("powershell") or "powershell"
            return [ps, "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", found, *rest]
        if ext in (".cmd", ".bat"):
            # cmd.exe の引数解釈で危険になる文字は拒否する（プロンプトは stdin で渡すので引数は設定値だけ）
            for a in rest:
                if any(c in a for c in '"%^&|<>\r\n'):
                    raise CommandNotFound(f".cmd/.bat には渡せない文字を含む引数です: {a!r}")
            comspec = os.environ.get("COMSPEC", "cmd.exe")
            return [comspec, "/d", "/s", "/c", found, *rest]
    return [found, *rest]


def spawn_kwargs() -> dict:
    """新しいプロセスグループ／セッションで起動する（ツリーごと終了させるため）。"""
    if WINDOWS:
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    return {"start_new_session": True}


async def start_process(argv: Sequence[str], cwd: str | Path | None, env: dict[str, str] | None = None,
                        stdin: bool = True) -> asyncio.subprocess.Process:
    return await asyncio.create_subprocess_exec(
        *argv, cwd=str(cwd) if cwd else None, env=env or child_env(),
        stdin=asyncio.subprocess.PIPE if stdin else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        limit=STREAM_LIMIT, **spawn_kwargs())


def kill_tree(pid: int) -> None:
    """pid とその子孫をすぐに終了させる。"""
    if pid <= 0:
        return
    if WINDOWS:
        taskkill = shutil.which("taskkill") or "taskkill"
        subprocess.run([taskkill, "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=30,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return
    try:
        os.killpg(pid, signal.SIGKILL)  # start_new_session=True なので pgid == pid
    except ProcessLookupError:
        pass
    except PermissionError:
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


async def kill_and_wait(proc: asyncio.subprocess.Process, timeout: float = 10.0) -> None:
    if proc.returncode is None:
        await asyncio.to_thread(kill_tree, proc.pid)
    try:
        await asyncio.wait_for(proc.wait(), timeout)
    except asyncio.TimeoutError:
        pass


def pid_alive(pid: int) -> bool:
    """プロセスが生きているか（テスト用。ゾンビは終了扱い）。"""
    if pid <= 0:
        return False
    if WINDOWS:
        import ctypes
        from ctypes import wintypes
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.OpenProcess.restype = wintypes.HANDLE
        h = k32.OpenProcess(0x1000 | 0x00100000, False, pid)  # QUERY_LIMITED_INFORMATION | SYNCHRONIZE
        if not h:
            return False
        try:
            code = wintypes.DWORD()
            k32.GetExitCodeProcess(h, ctypes.byref(code))
            return code.value == 259  # STILL_ACTIVE
        finally:
            k32.CloseHandle(h)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as f:
            return f.read().split(")")[-1].split()[0] != "Z"
    except OSError:
        return True


async def run_shell(command: str | Sequence[str], cwd: Path, timeout: float) -> tuple[int | None, str]:
    """受け入れコマンドを実行する。文字列ならシェル（Windows は cmd.exe、それ以外は /bin/sh）、
    配列ならそのまま。戻り値は (終了コード または タイムアウトなら None, 出力の末尾)。"""
    env = child_env()
    if isinstance(command, str):
        proc = await asyncio.create_subprocess_shell(
            command, cwd=str(cwd), env=env, stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, **spawn_kwargs())
    else:
        argv = resolve_command(command)
        proc = await asyncio.create_subprocess_exec(
            *argv, cwd=str(cwd), env=env, stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, **spawn_kwargs())
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        await kill_and_wait(proc)
        return None, ""
    except asyncio.CancelledError:
        await kill_and_wait(proc)
        raise
    text = out.decode("utf-8", "replace") if out else ""
    return proc.returncode, text[-2000:]
