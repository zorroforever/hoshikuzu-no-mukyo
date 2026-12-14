"""設定（hub.toml）とデータディレクトリ。"""
from __future__ import annotations

import os
import re
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
PROJECT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def default_data_dir() -> Path:
    """Windows は %APPDATA%\\hoshikuzu\\hub、それ以外は $XDG_DATA_HOME/hoshikuzu/hub。"""
    env = os.environ.get("HOSHIKUZU_HUB_DIR")
    if env:
        return Path(env)
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / "hoshikuzu" / "hub"
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg) if xdg else Path.home() / ".local" / "share"
    return base / "hoshikuzu" / "hub"


# 既定のエージェント。hub.toml の [agents.<id>] で上書き・追加できる。
DEFAULT_AGENTS: dict[str, dict[str, Any]] = {
    "mock": {"adapter": "mock", "name": "モック（Hub 内）", "step_seconds": 3.5},
    "claude": {
        "adapter": "claude-code",
        "name": "Claude Code",
        "command": "claude",
        "permission_mode": "acceptEdits",
        "allowed_tools": ["Read", "Edit", "Write", "Glob", "Grep",
                          "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)"],
        "disallowed_tools": [],
        "max_turns": 30,
        "model": "",
        "extra_args": ["--no-session-persistence", "--strict-mcp-config"],
        "timeout_sec": 1800,
    },
}

#: ヒロイン（担当）と、動かすエージェントの既定の対応。このフェーズで実際に連携するのは pi（ACP 経由）だけで、
#: hub.toml の [heroines.<id>] agent = "pi" で切り替える。ほかは mock。
DEFAULT_HEROINES: dict[str, str] = {"claude": "mock", "codex": "mock", "gemini": "mock", "pi": "mock"}


@dataclass
class HubConfig:
    data_dir: Path
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    require_approval: bool = True
    hello_timeout_sec: float = 5.0
    allowed_origins: list[str] = field(default_factory=list)
    worktree_root: Path | None = None
    acceptance_timeout_sec: float = 600.0
    interrupt_idle_close_sec: float = 30.0
    #: 答えを待つ質問をこの秒数（既定24時間）で打ち切る（cancel する）
    question_timeout_sec: float = 86400.0
    #: レビュー待ちの間、エージェントのプロセスを生かしておく秒数（既定30分）
    idle_close_sec: float = 1800.0
    #: 巻物（プロンプト）の長さの上限（文字数）
    max_prompt_chars: int = 4000
    agents: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: 許可リスト。id -> {id, name, path, base, acceptance?, acceptance_timeout_sec?}
    projects: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: ヒロイン id -> エージェント id
    heroines: dict[str, str] = field(default_factory=dict)
    #: v2 のクエスト定義（hello の protocol 2 のクライアント用）
    quests: list[dict[str, Any]] = field(default_factory=list)

    @property
    def token_path(self) -> Path:
        return self.data_dir / "token"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "hub.sqlite3"

    @property
    def logs_dir(self) -> Path:
        return self.data_dir / "logs"

    @property
    def worktrees_dir(self) -> Path:
        return self.worktree_root if self.worktree_root else self.data_dir / "worktrees"

    def project(self, project_id: str) -> dict[str, Any] | None:
        return self.projects.get(project_id)

    def quest(self, quest_id: str) -> dict[str, Any] | None:
        for q in self.quests:
            if q.get("id") == quest_id:
                return q
        return None


class ConfigError(Exception):
    pass


def load_config(data_dir: Path | None = None, config_path: Path | None = None,
                overrides: dict[str, Any] | None = None) -> HubConfig:
    """data_dir/hub.toml（または config_path）を読む。無ければ既定値。"""
    data_dir = Path(data_dir) if data_dir else default_data_dir()
    path = Path(config_path) if config_path else data_dir / "hub.toml"
    raw: dict[str, Any] = {}
    if path.exists():
        try:
            with open(path, "rb") as f:
                raw = tomllib.load(f)
        except tomllib.TOMLDecodeError as e:
            raise ConfigError(f"{path} を読めません: {e}") from e
    if overrides:
        raw.update(overrides)
    return config_from_dict(data_dir, raw)


def config_from_dict(data_dir: Path, raw: dict[str, Any]) -> HubConfig:
    agents = {k: dict(v) for k, v in DEFAULT_AGENTS.items()}
    for aid, a in (raw.get("agents") or {}).items():
        base = dict(agents.get(aid, {}))
        base.update(a)
        agents[aid] = base
    for aid, a in agents.items():
        a["id"] = aid
        if "adapter" not in a:
            raise ConfigError(f"agents.{aid} に adapter がありません")
    quests = []
    seen = set()
    for q in raw.get("quests") or []:
        q = dict(q)
        if not q.get("id"):
            raise ConfigError("id の無いクエストがあります")
        if q["id"] in seen:
            raise ConfigError(f"クエスト id が重複しています: {q['id']}")
        seen.add(q["id"])
        if q.get("agent") and q["agent"] not in agents:
            raise ConfigError(f"クエスト {q['id']} の agent {q['agent']} がありません")
        quests.append(q)
    projects: dict[str, dict[str, Any]] = {}
    for pid, p in (raw.get("projects") or {}).items():
        p = dict(p)
        if not isinstance(pid, str) or not PROJECT_ID_RE.match(pid):
            raise ConfigError(f"projects.{pid} の id は英数字と . _ - にしてください")
        if not p.get("path"):
            raise ConfigError(f"projects.{pid} に path がありません")
        p["id"] = pid
        p["name"] = str(p.get("name") or Path(str(p["path"]).replace("\\", "/")).name or pid)
        p["path"] = str(Path(os.path.expandvars(os.path.expanduser(str(p["path"])))))
        p["base"] = str(p.get("base") or "HEAD")
        projects[pid] = p
    heroines = dict(DEFAULT_HEROINES)
    for hid, h in (raw.get("heroines") or {}).items():
        agent = h.get("agent") if isinstance(h, dict) else h
        if not agent or agent not in agents:
            raise ConfigError(f"heroines.{hid} の agent {agent} がありません")
        heroines[str(hid)] = str(agent)
    wt = raw.get("worktree_root") or ""
    return HubConfig(
        data_dir=Path(data_dir),
        host=str(raw.get("host", DEFAULT_HOST)),
        port=int(raw.get("port", DEFAULT_PORT)),
        require_approval=bool(raw.get("require_approval", True)),
        hello_timeout_sec=float(raw.get("hello_timeout_sec", 5.0)),
        allowed_origins=list(raw.get("allowed_origins", [])),
        worktree_root=Path(os.path.expandvars(os.path.expanduser(wt))) if wt else None,
        acceptance_timeout_sec=float(raw.get("acceptance_timeout_sec", 600.0)),
        interrupt_idle_close_sec=float(raw.get("interrupt_idle_close_sec", 30.0)),
        question_timeout_sec=float(raw.get("question_timeout_sec", 86400.0)),
        idle_close_sec=float(raw.get("idle_close_sec", 1800.0)),
        max_prompt_chars=int(raw.get("max_prompt_chars", 4000)),
        agents=agents,
        projects=projects,
        heroines=heroines,
        quests=quests,
    )
