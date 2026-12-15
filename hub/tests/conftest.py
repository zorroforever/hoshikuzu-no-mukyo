"""テスト共通の道具。pytest のほかは標準ライブラリと websockets だけ。"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Callable

import pytest
from websockets.asyncio.client import connect

from hoshikuzu_hub.config import config_from_dict
from hoshikuzu_hub.server import Hub

HERE = Path(__file__).parent
FAKE_CLAUDE = HERE / "fake_claude.py"
FAKE_ACP = HERE / "fake_acp.py"
#: 成功の流れ（ツール使用・日本語の発話）。実際の形式（PC の 2.1.346 で確認）に合わせて手で作ったもの
FIXTURE = HERE / "fixtures" / "claude_stream_ja.jsonl"
#: PC の claude 2.1.346 で実際に記録した出力（パスなどは伏せた）。モデルが使えず API エラーになった回
REAL_FIXTURE = HERE / "fixtures" / "claude_real_2_1_346_model_error.jsonl"


def FAST_PORT_RANGE() -> int:
    """空いているポートを1つ選ぶ。"""
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run(coro):
    return asyncio.run(asyncio.wait_for(coro, 60))


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    d = tmp_path / "データ dir"
    d.mkdir()
    return d


def make_hub(data_dir: Path, **raw: Any) -> Hub:
    raw.setdefault("port", 0)
    raw.setdefault("hello_timeout_sec", 1.0)
    return Hub(config_from_dict(data_dir, raw))


def fake_claude_agent(**extra: Any) -> dict[str, Any]:
    a = {"adapter": "claude-code", "name": "偽 Claude", "command": [sys.executable, str(FAKE_CLAUDE)],
         "allowed_tools": ["Read", "Edit", "Write"], "max_turns": 5, "model": "sonnet"}
    a.update(extra)
    return a


def git(cwd: Path, *args: str) -> str:
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True,
                          encoding="utf-8", env=env).stdout


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """空白と日本語を含むパスの使い捨てリポジトリ。"""
    r = tmp_path / "対象 プロジェクト"
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    (r / "README.md").write_text("# テスト\n", encoding="utf-8")
    git(r, "add", ".")
    git(r, "commit", "-q", "-m", "init")
    return r


class Client:
    def __init__(self, ws):
        self.ws = ws
        self.received: list[dict[str, Any]] = []
        self._cursor = 0

    async def send(self, msg: dict[str, Any]) -> None:
        await self.ws.send(json.dumps(msg, ensure_ascii=False))

    async def next(self, pred: Callable[[dict], bool] | str, timeout: float = 10.0) -> dict[str, Any]:
        """条件に合う次のメッセージを待つ（文字列なら type）。"""
        if isinstance(pred, str):
            t = pred
            pred = lambda m: m.get("type") == t  # noqa: E731
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while True:
            while self._cursor < len(self.received):
                m = self.received[self._cursor]
                self._cursor += 1
                if pred(m):
                    return m
            remaining = end - loop.time()
            if remaining <= 0:
                raise AssertionError(f"待っていたメッセージが来ませんでした。受信: {self.received[-8:]}")
            try:
                raw = await asyncio.wait_for(self.ws.recv(), remaining)
            except asyncio.TimeoutError:
                continue
            self.received.append(json.loads(raw))

    async def drain(self, seconds: float) -> list[dict[str, Any]]:
        """seconds 秒のあいだ受け取ったものを返す。"""
        got = []
        loop = asyncio.get_running_loop()
        end = loop.time() + seconds
        while (remaining := end - loop.time()) > 0:
            try:
                raw = await asyncio.wait_for(self.ws.recv(), remaining)
            except asyncio.TimeoutError:
                break
            m = json.loads(raw)
            self.received.append(m)
            got.append(m)
        self._cursor = len(self.received)
        return got

    def of(self, type_: str, task_id: str | None = None) -> list[dict[str, Any]]:
        return [m for m in self.received if m.get("type") == type_ and (task_id is None or m.get("task_id") == task_id)]


@asynccontextmanager
async def client(hub: Hub, token: str | None = None, hello: bool = True, protocol: int = 2):
    async with connect(f"ws://127.0.0.1:{hub.port}") as ws:
        c = Client(ws)
        if hello:
            await c.send({"type": "hello", "protocol": protocol, "token": token or hub.token, "client": "pytest"})
            c.welcome = await c.next("welcome")
            c.snapshot = await c.next("snapshot")
        yield c


@asynccontextmanager
async def running_hub(data_dir: Path, **raw: Any):
    hub = make_hub(data_dir, **raw)
    await hub.start()
    try:
        yield hub
    finally:
        await hub.stop()


async def wait_for(cond: Callable[[], bool], timeout: float = 10.0) -> None:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while not cond():
        if loop.time() > end:
            raise AssertionError("条件が成り立ちませんでした")
        await asyncio.sleep(0.05)


def fake_acp_agent(**extra: Any) -> dict[str, Any]:
    """偽 ACP エージェント（環境変数は env に渡す）。"""
    a = {"adapter": "acp", "name": "偽 ACP", "command": [sys.executable, str(FAKE_ACP)], "start_timeout_sec": 20,
         "env": {}, "capabilities": {"permission_requests": True, "clarify": True, "resume": False, "usage": True}}
    env = extra.pop("env", {})
    a["env"] = dict(a["env"], **env)
    a.update(extra)
    return a


def v3_config(repo: Path, agents: dict[str, Any] | None = None, heroine_agent: str = "mock", **raw: Any) -> dict[str, Any]:
    """v3 の設定：プロジェクト p1 を許可し、ヒロイン claude を heroine_agent に割り当てる。"""
    cfg: dict[str, Any] = {"agents": agents or {}, "projects": {"p1": {"path": str(repo), "name": "テスト畑"}},
                           "heroines": {"claude": {"agent": heroine_agent}, "codex": {"agent": "mock"}}}
    cfg.update(raw)
    return cfg


def submit_msg(task_id: str = "t-1", prompt: str = "畑を耕して", **extra: Any) -> dict[str, Any]:
    m = {"type": "submit", "task_id": task_id, "quest_id": "q-" + task_id, "agent": "claude", "project": "p1",
         "prompt": prompt}
    m.update(extra)
    return m
