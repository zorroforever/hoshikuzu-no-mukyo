#!/usr/bin/env python3
"""claude -p の stream-json 入出力を、使い捨ての git リポジトリで記録する開発用ツール（標準ライブラリのみ）。

実際の claude を1回実行する（利用枠を使う）。ユーザーのリポジトリには向けない。
  python tools/record_claude.py --out out.jsonl [--claude claude] [--interrupt-after 4]
一時ディレクトリに git リポジトリを作り、そこで claude を動かし、終わったら消す。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time


def user_msg(text):
    return json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]},
                       "parent_tool_use_id": None, "session_id": ""}, ensure_ascii=False) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--claude", default="claude")
    ap.add_argument("--interrupt-after", type=float, default=4.0)
    ap.add_argument("--max-turns", default="6")
    ap.add_argument("--prompt", default="hello.txt というファイルを作り、「こんにちは、星屑夢境」と1行だけ書いてください。終わったら一言で報告してください。")
    ap.add_argument("--interrupt", default="ついでに2行目に「おやすみ」も書いてください。")
    a = ap.parse_args()
    exe = shutil.which(a.claude)
    if not exe:
        sys.exit("claude not found")
    tmp = tempfile.mkdtemp(prefix="hoshikuzu 記録 ")
    repo = os.path.join(tmp, "使い捨て repo")
    os.makedirs(repo)
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=repo, check=True, env=env)
    with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as f:
        f.write("# 使い捨て\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, env=env)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True, env=env)
    argv = [exe, "-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
            "--replay-user-messages", "--permission-mode", "acceptEdits", "--permission-prompts", "none",
            "--max-turns", a.max_turns, "--allowedTools", "Read,Edit,Write,Glob,Grep",
            "--no-session-persistence", "--strict-mcp-config"]
    t0 = time.monotonic()
    p = subprocess.Popen(argv, cwd=repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out = open(a.out, "w", encoding="utf-8")
    lock = threading.Lock()

    def rec(stream, line):
        with lock:
            out.write(json.dumps({"t": round(time.monotonic() - t0, 2), "stream": stream, "line": line}, ensure_ascii=False) + "\n")
            out.flush()

    def err_reader():
        for raw in p.stderr:
            rec("stderr", raw.decode("utf-8", "replace").rstrip("\n"))
    threading.Thread(target=err_reader, daemon=True).start()

    def send(text):
        rec("stdin", text)
        p.stdin.write(user_msg(text).encode("utf-8"))
        p.stdin.flush()
    send(a.prompt)
    timer = threading.Timer(a.interrupt_after, lambda: send(a.interrupt))
    timer.start()
    results = 0
    for raw in p.stdout:
        line = raw.decode("utf-8", "replace").rstrip("\n")
        rec("stdout", line)
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") == "result":
            results += 1
            if results >= 2:
                p.stdin.close()
            else:
                # 割り込みが別ターンにならない場合に備え、30秒で stdin を閉じる
                def close_later():
                    rec("note", "closing stdin after 30s idle")
                    try:
                        p.stdin.close()
                    except Exception:
                        pass
                threading.Timer(30, close_later).start()
        if time.monotonic() - t0 > 240:
            break
    timer.cancel()
    try:
        p.stdin.close()
    except Exception:
        pass
    code = p.wait(timeout=60)
    rec("exit", str(code))
    diff = subprocess.run(["git", "status", "--porcelain"], cwd=repo, capture_output=True, text=True, encoding="utf-8")
    rec("git", diff.stdout)
    hello = os.path.join(repo, "hello.txt")
    if os.path.exists(hello):
        rec("file", open(hello, encoding="utf-8").read())
    out.close()
    shutil.rmtree(tmp, ignore_errors=True)
    print("exit", code, "results", results)


if __name__ == "__main__":
    main()
