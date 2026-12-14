#!/usr/bin/env python3
"""一時的な Hub（mock アダプタ）を起動して、そのあいだだけ別のコマンドを実行する。ゲーム側の結合テスト用。

  uv run python tools/run_with_hub.py -- <command> [args...]      （hub/ の中で。--project hub でも可）

- 一時ディレクトリに hub.toml（テスト用クエスト）と token を作り、空いているポートで Hub を起動する。
- 子コマンドには環境変数 HZ_TEST_HUB_URL / HZ_TEST_HUB_TOKEN_FILE / HZ_TEST_HUB_DIR を渡す。
- 終わったら Hub を止め（Ctrl+Break / SIGINT のあと kill）、一時ディレクトリを消す。終了コードは子コマンドのもの。
"""
from __future__ import annotations

import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HUB_TOML = """port = {port}
hello_timeout_sec = 3
require_approval = true

[agents.mock]
step_seconds = 0.05

[agents.mock_approve]
adapter = "mock"
name = "確認つきモック"
require_approval = true

[[quests]]
id = "hub_quick"
title = "Hub のクイック依頼"
description = "Hub 内のモックがすぐ終わらせる（承認なし）。"
agent = "mock"
worker_npc = "sora"
rewards = {{ exp = 30, gold = 7 }}
params = {{ step_seconds = 0.05, steps = [ {{ name = "読む", say = "読んでるよ" }}, {{ name = "書く", say = "書いてるよ" }} ] }}

[[quests]]
id = "hub_approve"
title = "Hub の確認つき依頼"
description = "黒猫の確認が要る本物の依頼（mock が動く）。"
agent = "mock_approve"
worker_npc = "kohaku"
rewards = {{ exp = 30, gold = 7 }}
prompt = "README の誤字を直してください。"
params = {{ step_seconds = 0.1, steps = [ {{ name = "読む", say = "読んでるよ" }}, {{ name = "書く", say = "書いてるよ" }} ] }}

[[quests]]
id = "hub_slow"
title = "Hub のゆっくり依頼"
description = "数秒かかる依頼（切断・再起動のテスト用）。"
agent = "mock_approve"
worker_npc = "sora"
rewards = {{ exp = 30, gold = 7 }}
prompt = "ゆっくり進めてください。"
params = {{ step_seconds = 0.8, steps = [ {{ name = "一", say = "いち" }}, {{ name = "二", say = "に" }}, {{ name = "三", say = "さん" }} ] }}
"""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_port(port: int, proc: subprocess.Popen, timeout: float) -> None:
    end = time.time() + timeout
    while time.time() < end:
        if proc.poll() is not None:
            raise SystemExit(f"Hub が起動に失敗しました（終了コード {proc.returncode}）")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.2)
    raise SystemExit("Hub の起動待ちがタイムアウトしました")


def stop(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if sys.platform == "win32":
            proc.send_signal(signal.CTRL_BREAK_EVENT)
        else:
            proc.send_signal(signal.SIGINT)
        proc.wait(timeout=15)
    except (subprocess.TimeoutExpired, OSError):
        proc.kill()
        proc.wait(timeout=10)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--keep", action="store_true", help="終了後も一時ディレクトリを残す")
    ap.add_argument("command", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    cmd = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not cmd:
        ap.error("実行するコマンドを -- のあとに書いてください")
    tmp = Path(tempfile.mkdtemp(prefix="hz-hub-"))
    data = tmp / "データ dir"
    data.mkdir()
    port = free_port()
    (data / "hub.toml").write_text(HUB_TOML.format(port=port), encoding="utf-8")
    env = dict(os.environ, PYTHONUTF8="1")
    kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if sys.platform == "win32" else {}
    log = open(tmp / "hub-stdout.log", "wb")
    hub = subprocess.Popen([sys.executable, "-m", "hoshikuzu_hub", "--data-dir", str(data)], env=env,
                           stdout=log, stderr=subprocess.STDOUT, **kw)
    code = 1
    try:
        wait_port(port, hub, 60)
        token_file = data / "token"
        child_env = dict(os.environ, HZ_TEST_HUB_URL=f"ws://127.0.0.1:{port}",
                         HZ_TEST_HUB_TOKEN_FILE=str(token_file).replace("\\", "/"),
                         HZ_TEST_HUB_DIR=str(tmp).replace("\\", "/"))
        print(f"[run_with_hub] Hub: ws://127.0.0.1:{port}（mock、一時データ）", flush=True)
        code = subprocess.run(cmd, env=child_env).returncode
    finally:
        stop(hub)
        log.close()
        if hub.returncode not in (0, None) and code == 0:
            print(f"[run_with_hub] 警告: Hub の終了コードが {hub.returncode}", file=sys.stderr)
        if a.keep:
            print(f"[run_with_hub] 残しました: {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
