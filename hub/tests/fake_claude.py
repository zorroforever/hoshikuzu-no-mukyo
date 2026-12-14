"""テスト用の偽 claude CLI。stream-json 入出力を真似る（標準ライブラリのみ）。

環境変数:
  FAKE_FIXTURE         1ターン目に出す stdout 行（記録した stream-json の JSONL）
  FAKE_DELAY           行と行の間の秒数（既定 0.01）
  FAKE_WRITE           cwd にこの名前のファイルを作る（「こんにちは」と書く）
  FAKE_MARKER          起動したらこのパスにファイルを作る（承認前に起動していないことの確認用）
  FAKE_CHILD_PIDFILE   子プロセス（sleep）を起動し、その pid と自分の pid を書く
  FAKE_HANG            1 なら最初のターンの途中で止まり続ける（キャンセルの確認用）
  FAKE_EXIT            終了コード（既定 0）
"""
import json
import os
import queue
import subprocess
import sys
import threading
import time

for s in (sys.stdin, sys.stdout):
    s.reconfigure(encoding="utf-8")
replay = "--replay-user-messages" in sys.argv
delay = float(os.environ.get("FAKE_DELAY", "0.01"))
SID = "00000000-0000-0000-0000-000000000000"


def out(obj):
    sys.stdout.write((obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False)) + "\n")
    sys.stdout.flush()


inbox = queue.Queue()


def reader():
    for line in sys.stdin:
        line = line.strip()
        if line:
            try:
                inbox.put(json.loads(line))
            except ValueError:
                pass
    inbox.put(None)


def text_of(msg):
    c = (msg.get("message") or {}).get("content")
    if isinstance(c, str):
        return c
    return "".join(i.get("text", "") for i in c or [] if isinstance(i, dict))


def result(text, is_error=False):
    out({"type": "result", "subtype": "success", "is_error": is_error, "result": text, "num_turns": 1,
         "session_id": SID, "total_cost_usd": 0})


def main():
    if os.environ.get("FAKE_MARKER"):
        open(os.environ["FAKE_MARKER"], "w").close()
    if os.environ.get("FAKE_CHILD_PIDFILE"):
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        with open(os.environ["FAKE_CHILD_PIDFILE"], "w") as f:
            f.write(f"{os.getpid()} {child.pid}")
    threading.Thread(target=reader, daemon=True).start()
    first = inbox.get()
    if first is None:
        return 0
    if replay:
        out({**first, "isReplay": True, "session_id": SID})
    lines = []
    if os.environ.get("FAKE_FIXTURE"):
        with open(os.environ["FAKE_FIXTURE"], encoding="utf-8") as f:
            cwd_json = json.dumps(os.getcwd().replace("\\", "/"), ensure_ascii=False)[1:-1]
            lines = [l.rstrip("\n").replace("<WORKTREE>", cwd_json) for l in f if l.strip()]
    else:
        lines = [json.dumps({"type": "system", "subtype": "init", "session_id": SID}),
                 json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "了解しました。"}]}}),
                 json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "完了しました。"})]
    for i, l in enumerate(lines):
        try:
            ev = json.loads(l)
        except ValueError:
            out(l)
            continue
        if ev.get("type") == "user" and ev.get("isReplay"):
            continue  # 記録中のリプレイは上で出した
        if ev.get("type") == "result" and os.environ.get("FAKE_WRITE"):
            with open(os.environ["FAKE_WRITE"], "w", encoding="utf-8") as f:
                f.write("こんにちは、星屑夢境\n")
        if os.environ.get("FAKE_HANG") == "1" and i >= 1:
            time.sleep(600)
        out(l)
        if ev.get("type") == "result":
            break
        time.sleep(delay)
    # 2ターン目以降：割り込みのメッセージに答える
    while True:
        msg = inbox.get()
        if msg is None:
            break
        if replay:
            out({**msg, "isReplay": True, "session_id": SID})
        t = text_of(msg)
        out({"type": "system", "subtype": "init", "session_id": SID})
        out({"type": "assistant", "message": {"content": [{"type": "text", "text": f"「{t}」を受け取りました。対応します。"}]}})
        result(f"「{t}」にも対応しました。")
    return int(os.environ.get("FAKE_EXIT", "0"))


if __name__ == "__main__":
    sys.exit(main())
