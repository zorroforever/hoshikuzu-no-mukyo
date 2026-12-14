"""タスクごとの git worktree。Hub は merge・push・ブランチ削除をせず、メインのチェックアウトに触れない。"""
from __future__ import annotations

import asyncio
from pathlib import Path

from .procutil import child_env, resolve_command


class GitError(Exception):
    pass


def branch_name(task_id: str) -> str:
    return f"hoshikuzu/{task_id}"


async def git(args: list[str], cwd: Path, check: bool = True) -> str:
    argv = resolve_command(["git", *args])
    env = child_env({"GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C.UTF-8"})
    proc = await asyncio.create_subprocess_exec(
        *argv, cwd=str(cwd), env=env, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, err = await proc.communicate()
    o = out.decode("utf-8", "replace")
    if check and proc.returncode != 0:
        raise GitError(f"git {' '.join(args[:2])} が失敗しました: {err.decode('utf-8', 'replace').strip()[:300]}")
    return o


async def add_worktree(project: Path, worktree: Path, branch: str, base: str) -> None:
    if not (project / ".git").exists():
        raise GitError(f"git リポジトリではありません: {project}")
    if worktree.exists():
        raise GitError(f"worktree の置き場所が既にあります: {worktree}")
    worktree.parent.mkdir(parents=True, exist_ok=True)
    await git(["worktree", "add", str(worktree), "-b", branch, base], cwd=project)


async def diff_stat(worktree: Path, base: str) -> str:
    """base からの変更（未コミット・新規ファイルを含む）の git diff --stat。"""
    # 新規ファイルも数に入るよう intent-to-add にする（worktree 内の索引だけ。コミットはしない）
    await git(["add", "--intent-to-add", "--all"], cwd=worktree, check=False)
    out = await git(["diff", "--stat", base], cwd=worktree, check=False)
    return out.strip()
