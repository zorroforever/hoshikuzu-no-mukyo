"""接続の認証：hello、token、Origin。"""
import asyncio
import json
import stat
import sys

import pytest
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from conftest import client, run, running_hub


def test_wrong_token_is_disconnected(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with connect(f"ws://127.0.0.1:{hub.port}") as ws:
                await ws.send(json.dumps({"type": "hello", "protocol": 2, "token": "まちがい"}))
                err = json.loads(await ws.recv())
                assert err["type"] == "error"
                with pytest.raises(ConnectionClosed) as ei:
                    await ws.recv()
                assert ei.value.rcvd.code == 4003
    run(body())


def test_wrong_protocol_is_disconnected(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with connect(f"ws://127.0.0.1:{hub.port}") as ws:
                await ws.send(json.dumps({"type": "hello", "protocol": 1, "token": hub.token}))
                assert json.loads(await ws.recv())["type"] == "error"
                with pytest.raises(ConnectionClosed):
                    await ws.recv()
    run(body())


def test_no_hello_is_disconnected(data_dir):
    async def body():
        async with running_hub(data_dir, hello_timeout_sec=0.5) as hub:
            async with connect(f"ws://127.0.0.1:{hub.port}") as ws:
                loop = asyncio.get_running_loop()
                t0 = loop.time()
                assert json.loads(await ws.recv())["type"] == "error"
                with pytest.raises(ConnectionClosed) as ei:
                    await ws.recv()
                assert ei.value.rcvd.code == 4001
                assert loop.time() - t0 < 3
    run(body())


def test_message_before_hello_is_rejected(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with connect(f"ws://127.0.0.1:{hub.port}") as ws:
                await ws.send(json.dumps({"type": "submit", "task_id": "x", "quest_id": "q"}))
                assert json.loads(await ws.recv())["type"] == "error"
                with pytest.raises(ConnectionClosed):
                    await ws.recv()
    run(body())


def test_origin_header_is_rejected(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            with pytest.raises(InvalidStatus) as ei:
                async with connect(f"ws://127.0.0.1:{hub.port}", origin="http://evil.example"):
                    pass
            assert ei.value.response.status_code == 403
    run(body())


def test_allowed_origin_can_connect(data_dir):
    async def body():
        async with running_hub(data_dir, allowed_origins=["http://localhost:8060"]) as hub:
            async with connect(f"ws://127.0.0.1:{hub.port}", origin="http://localhost:8060") as ws:
                await ws.send(json.dumps({"type": "hello", "protocol": 2, "token": hub.token}))
                assert json.loads(await ws.recv())["type"] == "welcome"
    run(body())


def test_token_file_created_private_and_stable(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            tok = hub.token
        assert (data_dir / "token").read_text(encoding="utf-8").strip() == tok
        if sys.platform != "win32":
            assert stat.S_IMODE((data_dir / "token").stat().st_mode) == 0o600
        async with running_hub(data_dir) as hub2:
            assert hub2.token == tok
        log = (data_dir / "logs" / "hub.log")
        if log.exists():
            assert tok not in log.read_text(encoding="utf-8")
    run(body())


def test_welcome_and_empty_snapshot(data_dir):
    quests = [{"id": "q1", "title": "テスト依頼", "description": "説明", "agent": "mock", "worker_npc": "sora",
               "rewards": {"exp": 10, "gold": 5}, "project": "/secret/path", "prompt": "秘密のプロンプト"}]

    async def body():
        async with running_hub(data_dir, quests=quests) as hub:
            async with client(hub) as c:
                w = c.welcome
                assert w["protocol"] == 2
                ids = {a["id"] for a in w["agents"]}
                assert {"mock", "claude"} <= ids
                assert all("name" in a for a in w["agents"])
                assert w["quests"][0]["id"] == "q1" and w["quests"][0]["rewards"] == {"exp": 10, "gold": 5}
                assert "project" not in w["quests"][0] and "prompt" not in w["quests"][0]
                assert w["quests"][0]["project_name"] == "path", "パスは送らず、ディレクトリ名だけ"
                assert c.snapshot == {"type": "snapshot", "tasks": []}
    run(body())


def test_broken_and_unknown_messages_do_not_disconnect(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with client(hub) as c:
                await c.ws.send("これは JSON ではない")
                assert (await c.next("error"))["type"] == "error"
                await c.send({"type": "future_feature", "x": 1})
                await c.send({"type": "hello", "protocol": 2, "token": hub.token})
                assert (await c.next("snapshot"))["tasks"] == []
    run(body())


def test_example_config_parses(tmp_path):
    import tomllib
    from pathlib import Path
    from hoshikuzu_hub.config import config_from_dict
    raw = tomllib.loads((Path(__file__).parents[1] / "hub.example.toml").read_text(encoding="utf-8"))
    cfg = config_from_dict(tmp_path, raw)
    assert cfg.host == "127.0.0.1" and cfg.port == 8765 and cfg.require_approval
    assert {q["id"] for q in cfg.quests} == {"fix_readme_typo", "mock_demo"}
    assert cfg.allowed_origins == []
