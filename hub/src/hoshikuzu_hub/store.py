"""タスクの永続化（SQLite）。Hub を再起動しても状態を失わない。"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

# 状態
AWAITING_APPROVAL = "awaiting_approval"
RUNNING = "running"
SUCCESS = "success"
FAILURE = "failure"
CANCELLED = "cancelled"
ACTIVE = (AWAITING_APPROVAL, RUNNING)
FINISHED = (SUCCESS, FAILURE, CANCELLED)

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    task_id      TEXT PRIMARY KEY,
    quest_id     TEXT NOT NULL,
    agent        TEXT NOT NULL,
    status       TEXT NOT NULL,
    pct          REAL NOT NULL DEFAULT 0,
    step         TEXT NOT NULL DEFAULT '',
    last_say     TEXT NOT NULL DEFAULT '',
    summary      TEXT NOT NULL DEFAULT '',
    params       TEXT NOT NULL DEFAULT '{}',
    plan         TEXT NOT NULL DEFAULT '{}',
    approval     TEXT,
    acked        INTEGER NOT NULL DEFAULT 0,
    created_at   REAL NOT NULL,
    updated_at   REAL NOT NULL,
    finished_at  REAL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""
SCHEMA_VERSION = "1"


class TaskStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path), isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self.db.execute("INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)", (SCHEMA_VERSION,))

    def close(self) -> None:
        self.db.close()

    def create(self, task_id: str, quest_id: str, agent: str, status: str,
               params: dict[str, Any], plan: dict[str, Any]) -> None:
        now = time.time()
        self.db.execute(
            "INSERT INTO tasks(task_id, quest_id, agent, status, params, plan, created_at, updated_at)"
            " VALUES(?,?,?,?,?,?,?,?)",
            (task_id, quest_id, agent, status, json.dumps(params, ensure_ascii=False),
             json.dumps(plan, ensure_ascii=False), now, now))

    def exists(self, task_id: str) -> bool:
        return self.db.execute("SELECT 1 FROM tasks WHERE task_id=?", (task_id,)).fetchone() is not None

    def get(self, task_id: str) -> dict[str, Any] | None:
        row = self.db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
        return _row(row) if row else None

    def update(self, task_id: str, **fields: Any) -> None:
        if not fields:
            return
        if "approval" in fields and fields["approval"] is not None and not isinstance(fields["approval"], str):
            fields["approval"] = json.dumps(fields["approval"], ensure_ascii=False)
        if "plan" in fields and not isinstance(fields["plan"], str):
            fields["plan"] = json.dumps(fields["plan"], ensure_ascii=False)
        fields["updated_at"] = time.time()
        if fields.get("status") in FINISHED:
            fields.setdefault("finished_at", time.time())
        cols = ", ".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE tasks SET {cols} WHERE task_id=?", (*fields.values(), task_id))

    def visible(self) -> list[dict[str, Any]]:
        """snapshot に載せるタスク：進行中と、ack されていない終了タスク。"""
        rows = self.db.execute(
            "SELECT * FROM tasks WHERE status IN (?,?) OR (status IN (?,?,?) AND acked=0) ORDER BY created_at",
            (*ACTIVE, *FINISHED)).fetchall()
        return [_row(r) for r in rows]

    def by_status(self, *statuses: str) -> list[dict[str, Any]]:
        q = "SELECT * FROM tasks WHERE status IN (%s) ORDER BY created_at" % ",".join("?" * len(statuses))
        return [_row(r) for r in self.db.execute(q, statuses).fetchall()]


def _row(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["params"] = json.loads(d.get("params") or "{}")
    d["plan"] = json.loads(d.get("plan") or "{}")
    d["approval"] = json.loads(d["approval"]) if d.get("approval") else None
    return d
