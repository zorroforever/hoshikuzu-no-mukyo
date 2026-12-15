"""エージェントに付け足す規約と、その読み取り。

- 確認の質問：エージェントは、決めてほしいことがあれば作業を止め、最後に `QUESTION:` の行と、あれば
  `CHOICES: a | b | c` の行を書いてターンを終える。Hub がターン終了時にこれを読み取って質問にする
  （docs/design/agent-workflow.md §3.3 の 2）。
- 続きのプロンプト：差し戻し・確認の回答・新しいセッションでの再開に使う文面。
"""
from __future__ import annotations

import re
from typing import Any

CLARIFY_RULES = """

---
【Hub からのお願い】
決めてほしいことがあって作業を進められないときは、作業を止めて、返答の最後に次の形式で書いてからターンを終えてください。
QUESTION: <プレイヤーへの質問>
CHOICES: <選択肢1> | <選択肢2> | <選択肢3>
選択肢が要らない（自由記述でよい）ときは CHOICES の行は省いてください。
質問が無いときは、この形式は使わず、何を変えたかを簡潔に報告してください。"""

_Q_RE = re.compile(r"^\s*(?:[-*>]\s*)?(?:\*\*)?QUESTION(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.*)$", re.IGNORECASE)
_C_RE = re.compile(r"^\s*(?:[-*>]\s*)?(?:\*\*)?CHOICES(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.*)$", re.IGNORECASE)
_PLACEHOLDERS = {"<プレイヤーへの質問>", "<質問>"}
MAX_CHOICES = 8


def with_rules(prompt: str) -> str:
    return prompt + CLARIFY_RULES


def parse_clarify(text: str) -> dict[str, Any] | None:
    """ターンの最後のメッセージから確認の質問を読み取る。無ければ None。
    戻り値は {text, options:[{id,label}], allow_text, detail:{context}}。"""
    lines = text.splitlines()
    qi = next((i for i in range(len(lines) - 1, -1, -1) if _Q_RE.match(lines[i])), None)
    if qi is None:
        return None
    q_lines = [_Q_RE.match(lines[qi]).group(1).strip()]  # type: ignore[union-attr]
    choices: list[str] = []
    for line in lines[qi + 1:]:
        m = _C_RE.match(line)
        if m:
            choices = [c.strip().strip("「」\"'`") for c in re.split(r"[|｜]", m.group(1))]
            choices = [c[:80] for c in choices if c][:MAX_CHOICES]
            break
        q_lines.append(line.strip())
    question = "\n".join(q_lines).strip()
    if not question or question in _PLACEHOLDERS:
        return None
    choices = [c for c in choices if c not in _PLACEHOLDERS and not c.startswith("<選択肢")]
    context = "\n".join(lines[:qi]).strip()
    return {"text": question[:600],
            "options": [{"id": f"c{i + 1}", "label": c} for i, c in enumerate(choices)],
            "allow_text": True,
            "detail": {"context": context[-400:]}}


def answer_prompt(question: str, answer: str) -> str:
    return f"質問への回答です。\n質問: {question}\n回答: {answer}\n\nこれを踏まえて作業を続けてください。"


def revision_prompt(text: str) -> str:
    return f"レビューで差し戻されました。次の修正をお願いします。\n\n{text}"


def fresh_prompt(original: str, summary: str, diff_stat: str, instruction: str, rules: bool = True) -> str:
    """新しいセッションで続きを頼むためのプロンプト（前の会話は引き継げないので、要点をまとめて渡す）。"""
    parts = [
        "あなたは、前に始まった作業の続きを任されています。前の会話は引き継げないので、要点をここにまとめます。",
        f"【元の依頼】\n{original}",
        f"【前回の作業の要約】\n{summary or '（なし）'}",
        f"【前回までの変更の統計（git diff --stat）】\n{diff_stat or '（変更なし）'}",
        f"【今回の指示】\n{instruction}",
        "作業ディレクトリには前回までの変更が残っています。それを確かめて、続きから進めてください。",
    ]
    out = "\n\n".join(parts)
    return with_rules(out) if rules else out
