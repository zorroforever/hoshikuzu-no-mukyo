# hoshikuzu-hub

星屑夢境の Agent Hub（Python 3.11+、uv、websockets、SQLite）。ゲームの依頼を WebSocket で受け、エージェント（AI の CLI）を git worktree の中で動かして、様子・質問・成果をゲームへ返す。

- プロトコル：`docs/agent-protocol.md`（v2 と v3。`hello` の `protocol` は 2 も 3 も受け付ける）
- 設計：`docs/design/agent-workflow.md`（§3 Hub、§4 プロトコル v3）
- 全体の使い方：リポジトリ直下の `README.md` の「Agent Hub」

## 起動

```text
cd hub
uv run python -m hoshikuzu_hub            # 設定は データディレクトリ/hub.toml（無ければ既定値）
uv run python -m hoshikuzu_hub --help
```

設定の例は `hub.example.toml`（コピーして使う）。トークンは初回起動時にデータディレクトリの `token` に作られる。

## v3 でできること

- **巻物の委託**：ゲームは `submit {task_id, quest_id, agent（ヒロインの id）, project, prompt}` を送る。`project` は `[projects.<id>]` の許可リストの id で、パスは Hub の設定からだけ引く。許可リスト外・git でないパス・長すぎる prompt は断る。
- **質問**：承認（始めていい？）、権限の確認、作業の途中の確認を、`question` で出して `answer` を待つ（`question_timeout_sec` を過ぎたら中止）。
- **レビューと差し戻し**：成果は `result_ready` で届き、`review approve` で完了、`review revise` で次のラウンド。プロセスが閉じていても、`session/load` での再開か、前回の要約を渡した新しいセッションで続く。
- **usage**：タスクの全ターン・全ラウンドの合計。エージェントが報告しなければ `known:false`。
- **対話ログ**：`history` で `prompt` `say` `question` `answer` `revision` `result` `review` `system` を時刻つきで返す。
- **隔離**：`hoshikuzu/<task_id>` ブランチの worktree の中だけで動かし、マージも push もしない。

## エージェントのアダプタ

| adapter | 用途 |
|---|---|
| `mock` | Hub の中で動く模擬。`scenario` でターンごとの質問・権限の確認・差し戻し・usage・失敗を起こせる（`adapters/mock.py` の冒頭を参照）。 |
| `acp` | ACP（Agent Client Protocol）のクライアント。`command` で起動したエージェントと JSON-RPC 2.0 を標準入出力で話す。例は pi（pi-acp）：`hub.example.toml` の `[agents.pi]`。 |
| `claude-code` | 2-1 の stream-json の直接起動（拡張しない）。v2 の流れで動く。 |

pi-acp には、権限の確認がツール実行の前には出ない、消費トークンを報告しない、という性質がある（調べた結果は設計書 §3.4）。そのため例の設定では `permission_requests = false`、`usage = false` にしてある。

## テスト

```text
cd hub
uv run pytest -q
```

偽のエージェントだけを使う：`tests/fake_claude.py`（claude-code 用）、`tests/fake_acp.py`（ACP 用。印 `[perm]` `[question]` `[usage]` `[hang]` `[die]` などで動きを変える）。実際の AI CLI は動かさない。
