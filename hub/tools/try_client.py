#!/usr/bin/env python3
"""Agent Hub を手で試す小さな WebSocket クライアント。

  uv run python tools/try_client.py --data-dir <Hub のデータディレクトリ> --quest <クエスト id>
        [--port 8765] [--task-id ID] [--approve allow|deny|ask] [--interrupt 文言 --interrupt-after 秒]

hello → welcome / snapshot を表示 → submit → approval_request を表示して承認 → イベントを表示
→ result を受けたら ack して終わる。トークンはデータディレクトリの token ファイルから読む（表示しない）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

from websockets.asyncio.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from hoshikuzu_hub.config import default_data_dir  # noqa: E402


def show(prefix: str, msg: dict) -> None:
    print(f"{time.strftime('%H:%M:%S')} {prefix} {json.dumps(msg, ensure_ascii=False)}", flush=True)


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=Path, default=None)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--quest", required=True)
    ap.add_argument("--agent", default=None)
    ap.add_argument("--task-id", default=f"try-{int(time.time())}")
    ap.add_argument("--approve", choices=["allow", "deny", "ask"], default="ask")
    ap.add_argument("--interrupt", default="")
    ap.add_argument("--interrupt-after", type=float, default=10.0)
    ap.add_argument("--timeout", type=float, default=900)
    a = ap.parse_args()
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8")
    token = ((a.data_dir or default_data_dir()) / "token").read_text(encoding="utf-8").strip()
    async with connect(f"ws://{a.host}:{a.port}") as ws:
        async def send(m):
            show(">>", m if m.get("type") != "hello" else {**m, "token": "***"})
            await ws.send(json.dumps(m, ensure_ascii=False))
        await send({"type": "hello", "protocol": 2, "token": token, "client": "try_client"})
        sub = {"type": "submit", "task_id": a.task_id, "quest_id": a.quest, "params": {}}
        if a.agent:
            sub["agent"] = a.agent
        await send(sub)
        loop = asyncio.get_running_loop()
        started_at = None
        interrupted = not a.interrupt
        end = loop.time() + a.timeout
        while loop.time() < end:
            try:
                raw = await asyncio.wait_for(ws.recv(), 1.0)
            except asyncio.TimeoutError:
                raw = None
            if raw is not None:
                m = json.loads(raw)
                show("<<", m)
                t = m.get("type")
                if t == "approval_request" and m.get("task_id") == a.task_id:
                    decision = a.approve
                    if decision == "ask":
                        decision = "allow" if input("許可しますか？ [y/N] ").strip().lower() == "y" else "deny"
                    await send({"type": "approve", "task_id": a.task_id, "request_id": m["request_id"],
                                "decision": decision})
                elif t == "started" and m.get("task_id") == a.task_id:
                    started_at = loop.time()
                elif t == "result" and m.get("task_id") == a.task_id:
                    await send({"type": "ack", "task_id": a.task_id})
                    await asyncio.sleep(0.3)
                    return 0 if m.get("status") == "success" else 1
            if not interrupted and started_at is not None and loop.time() - started_at >= a.interrupt_after:
                interrupted = True
                await send({"type": "interrupt", "task_id": a.task_id, "text": a.interrupt})
        print("タイムアウトしました", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
