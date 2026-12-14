"""接続トークン。初回起動時に生成し、可能ならユーザーだけが読めるファイルにする。
トークンの値はログに出さない。"""
from __future__ import annotations

import logging
import os
import secrets
import subprocess
import sys
from pathlib import Path

log = logging.getLogger(__name__)


def load_or_create_token(path: Path) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        tok = path.read_text(encoding="utf-8").strip()
        if tok:
            return tok
    tok = secrets.token_urlsafe(32)
    if sys.platform == "win32":
        path.write_text(tok, encoding="utf-8")
        _restrict_windows(path)
    else:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(tok)
        os.chmod(path, 0o600)
    log.info("接続トークンを作成しました: %s", path)
    return tok


def _restrict_windows(path: Path) -> None:
    """継承を切り、現在のユーザーだけにフルコントロールを与える（icacls）。失敗しても続行。"""
    user = os.environ.get("USERNAME")
    domain = os.environ.get("USERDOMAIN")
    if not user:
        return
    who = f"{domain}\\{user}" if domain else user
    try:
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{who}:F"],
                       check=True, capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as e:
        log.warning("トークンファイルの権限を絞れませんでした（%s）", type(e).__name__)
