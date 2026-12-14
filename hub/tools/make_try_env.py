#!/usr/bin/env python3
"""手動の通し確認用に、使い捨ての git リポジトリと一時的な Hub 設定を作る（標準ライブラリのみ）。

  python tools/make_try_env.py <DIR> [--port 18765] [--model sonnet]
DIR/repo に git リポジトリ、DIR/data/hub.toml に設定（クエスト try_hello）を作る。終わったら DIR ごと消す。
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir", type=Path)
    ap.add_argument("--port", type=int, default=18765)
    ap.add_argument("--model", default="sonnet")
    ap.add_argument("--max-turns", type=int, default=6)
    a = ap.parse_args()
    repo = a.dir / "使い捨て repo"
    data = a.dir / "data"
    repo.mkdir(parents=True)
    data.mkdir(parents=True)
    env = dict(os.environ, GIT_AUTHOR_NAME="hoshikuzu-try", GIT_AUTHOR_EMAIL="try@example.invalid",
               GIT_COMMITTER_NAME="hoshikuzu-try", GIT_COMMITTER_EMAIL="try@example.invalid")
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=repo, check=True, env=env)
    (repo / "README.md").write_text("# 使い捨てリポジトリ\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, env=env)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True, env=env)
    check = "import pathlib, sys; t = pathlib.Path('hello.txt').read_text(encoding='utf-8'); sys.exit(0 if 'こんにちは' in t else 1)"
    toml = f"""port = {a.port}
require_approval = true
worktree_root = {json.dumps(str(a.dir / "wt"), ensure_ascii=False)}

[agents.claude]
model = {json.dumps(a.model)}
max_turns = {a.max_turns}
timeout_sec = 300

[[quests]]
id = "try_hello"
title = "あいさつのファイル"
description = "hello.txt に挨拶を書く（手動確認用）"
agent = "claude"
worker_npc = "sora"
rewards = {{ exp = 10, gold = 1 }}
project = {json.dumps(str(repo), ensure_ascii=False)}
base = "main"
prompt = "hello.txt というファイルを作り、1行目に「こんにちは、星屑夢境」と書いてください。ほかのファイルは変更しないでください。終わったら一言で報告してください。"
acceptance = ["python", "-c", {json.dumps(check, ensure_ascii=False)}]
acceptance_timeout_sec = 60
"""
    (data / "hub.toml").write_text(toml, encoding="utf-8")
    print(f"repo: {repo}\ndata: {data}")


if __name__ == "__main__":
    main()
