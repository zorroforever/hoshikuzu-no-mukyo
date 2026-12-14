"""hoshikuzu-hub コマンドの起動と、Ctrl+C（POSIX は SIGINT、Windows は Ctrl+Break）での正常終了。"""
import json
import os
import signal
import subprocess
import sys
import time

from conftest import FAST_PORT_RANGE


def _start(data_dir, port):
    kw = {}
    if sys.platform == "win32":
        kw["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    env = dict(os.environ, PYTHONUTF8="1")
    return subprocess.Popen([sys.executable, "-m", "hoshikuzu_hub", "--data-dir", str(data_dir), "--port", str(port)],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, **kw)


def test_cli_starts_and_stops_gracefully(data_dir):
    port = FAST_PORT_RANGE()
    (data_dir / "hub.toml").write_text('require_approval = true\n[agents.mock]\nstep_seconds = 0.1\n', encoding="utf-8")
    p = _start(data_dir, port)
    try:
        log = data_dir / "logs" / "hub.log"
        deadline = time.time() + 20
        while time.time() < deadline and not (log.exists() and "待ち受けます" in log.read_text(encoding="utf-8")):
            time.sleep(0.1)
        assert log.exists() and f"127.0.0.1:{port}" in log.read_text(encoding="utf-8")
        tok = (data_dir / "token").read_text(encoding="utf-8").strip()
        if sys.platform == "win32":
            p.send_signal(signal.CTRL_BREAK_EVENT)
        else:
            p.send_signal(signal.SIGINT)
        out, _ = p.communicate(timeout=20)
    finally:
        if p.poll() is None:
            p.kill()
    text = out.decode("utf-8", "replace")
    assert p.returncode == 0, text
    assert "停止しました" in log.read_text(encoding="utf-8")
    assert tok not in text and tok not in log.read_text(encoding="utf-8"), "トークンはログに出さない"
