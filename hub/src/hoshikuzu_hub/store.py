"""タスクの永続化（SQLite）。Hub を再起動しても状態を失わない。

状態が変わるたびにここへ書く（docs/design/agent-workflow.md §3.2）。対話ログ（history）もここに残す。
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

# 状態（v3）。v2 の awaiting_approval は waiting_input（質問の kind が approval）に当たる
WAITING_INPUT = "waiting_input"
RUNNING = "running"
VERIFYING = "verifying"
AWAITING_REVIEW = "awaiting_review"
#: approve されたタスクも success として終わる（設計の APPROVED。ゲームが ack するまで snapshot に載る）
SUCCESS = "success"
FAILURE = "failure"
CANCELLED = "cancelled"
#: 動いているか、人の判断を待っているタスク（エージェントのプロセスが要る）
ACTIVE = (WAITING_INPUT, RUNNING, VERIFYING)
#: キャンセルできるタスク
CANCELABLE = (*ACTIVE, AWAITING_REVIEW)
FINISHED = (SUCCESS, FAILURE, CANCELLED)

HISTORY_KINDS = ("prompt", "say", "question", "answer", "revision", "result", "review", "system")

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
CREATE TABLE IF NOT EXISTS history (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    ts      REAL NOT NULL,
    kind    TEXT NOT NULL,
    actor   TEXT NOT NULL DEFAULT '',
    text    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS history_task ON history(task_id, id);
"""
SCHEMA_VERSION = "3"

#: v3 で足した列（既存の DB には ALTER TABLE で足す）
NEW_COLUMNS = {
    "heroine": "TEXT NOT NULL DEFAULT ''",
    "proto": "INTEGER NOT NULL DEFAULT 2",          # 受け付けたときの接続のプロトコル（2 か 3）
    "round": "INTEGER NOT NULL DEFAULT 1",           # 何回目の作業か（差し戻しで増える）
    "question": "TEXT",                              # 答え待ちの質問（JSON）
    "result_ready": "TEXT",                          # レビュー待ちの成果（JSON）。approve で消える
    "usage": "TEXT NOT NULL DEFAULT '{}'",           # 消費トークンの合計（JSON）
    "session": "TEXT NOT NULL DEFAULT '{}'",         # エージェントのセッション（再開用、JSON）
}
JSON_COLUMNS = ("params", "plan", "approval", "question", "result_ready", "usage", "session")


class TaskStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path), isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self._migrate()

    def _migrate(self) -> None:
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(tasks)").fetchall()}
        for name, decl in NEW_COLUMNS.items():
            if name not in cols:
                self.db.execute(f"ALTER TABLE tasks ADD COLUMN {name} {decl}")
        row = self.db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
        if row is None or row["value"] != SCHEMA_VERSION:
            # v2 の DB：awaiting_approval は waiting_input（kind=approval の質問）に移す
            for r in self.db.execute("SELECT task_id, approval FROM tasks WHERE status='awaiting_approval'").fetchall():
                req = json.loads(r["approval"]) if r["approval"] else {}
                q = {"question_id": req.get("request_id", "migrated"), "kind": "approval",
                     "text": req.get("title", ""), "options": APPROVAL_OPTIONS, "allow_text": False,
                     "detail": req.get("detail", {}), "created_at": time.time()}
                self.db.execute("UPDATE tasks SET status='waiting_input', question=?, approval=NULL WHERE task_id=?",
                                (json.dumps(q, ensure_ascii=False), r["task_id"]))
            self.db.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)", (SCHEMA_VERSION,))

    def close(self) -> None:
        self.db.close()

    # ------------------------------------------------------------ タスク
    def create(self, task_id: str, quest_id: str, agent: str, status: str,
               params: dict[str, Any], plan: dict[str, Any], heroine: str = "", proto: int = 2) -> None:
        now = time.time()
        self.db.execute(
            "INSERT INTO tasks(task_id, quest_id, agent, status, params, plan, created_at, updated_at, heroine, proto)"
            " VALUES(?,?,?,?,?,?,?,?,?,?)",
            (task_id, quest_id, agent, status, json.dumps(params, ensure_ascii=False),
             json.dumps(plan, ensure_ascii=False), now, now, heroine, proto))

    def exists(self, task_id: str) -> bool:
        return self.db.execute("SELECT 1 FROM tasks WHERE task_id=?", (task_id,)).fetchone() is not None

    def get(self, task_id: str) -> dict[str, Any] | None:
        row = self.db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
        return _row(row) if row else None

    def update(self, task_id: str, **fields: Any) -> None:
        if not fields:
            return
        for k in JSON_COLUMNS:
            if k in fields and fields[k] is not None and not isinstance(fields[k], str):
                fields[k] = json.dumps(fields[k], ensure_ascii=False)
        fields["updated_at"] = time.time()
        if fields.get("status") in FINISHED:
            fields.setdefault("finished_at", time.time())
        cols = ", ".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE tasks SET {cols} WHERE task_id=?", (*fields.values(), task_id))

    def visible(self) -> list[dict[str, Any]]:
        """snapshot に載せるタスク：進行中・レビュー待ちと、ack されていない終了タスク。"""
        live = (*ACTIVE, AWAITING_REVIEW)
        rows = self.db.execute(
            "SELECT * FROM tasks WHERE status IN (%s) OR (status IN (%s) AND acked=0) ORDER BY created_at"
            % (",".join("?" * len(live)), ",".join("?" * len(FINISHED))), (*live, *FINISHED)).fetchall()
        return [_row(r) for r in rows]

    def by_status(self, *statuses: str) -> list[dict[str, Any]]:
        q = "SELECT * FROM tasks WHERE status IN (%s) ORDER BY created_at" % ",".join("?" * len(statuses))
        return [_row(r) for r in self.db.execute(q, statuses).fetchall()]

    def open_for_heroine(self, heroine: str) -> list[str]:
        """そのヒロインが今持っている委託（終わっていないもの）の task_id。"""
        live = (*ACTIVE, AWAITING_REVIEW)
        q = "SELECT task_id FROM tasks WHERE heroine=? AND status IN (%s)" % ",".join("?" * len(live))
        return [r["task_id"] for r in self.db.execute(q, (heroine, *live)).fetchall()]

    # ------------------------------------------------------------ 対話ログ
    def add_history(self, task_id: str, kind: str, actor: str, text: str) -> None:
        self.db.execute("INSERT INTO history(task_id, ts, kind, actor, text) VALUES(?,?,?,?,?)",
                        (task_id, time.time(), kind, actor, text))

    def history(self, task_id: str) -> list[dict[str, Any]]:
        rows = self.db.execute("SELECT ts, kind, actor, text FROM history WHERE task_id=? ORDER BY id", (task_id,))
        return [{"ts": round(r["ts"], 3), "kind": r["kind"], "actor": r["actor"], "text": r["text"]} for r in rows]


APPROVAL_OPTIONS = [{"id": "allow", "label": "許可する"}, {"id": "deny", "label": "却下する"}]


def _row(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    for k in JSON_COLUMNS:
        v = d.get(k)
        d[k] = json.loads(v) if v else ({} if k in ("params", "plan", "usage", "session") else None)
    return d
