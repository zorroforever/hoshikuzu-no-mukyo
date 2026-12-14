# エージェントイベントプロトコル（v1）

ゲーム（Godot）と「エージェント」（タスクを実行する外部プロセスや、フェーズ2の Agent Hub）が交わす契約。
フェーズ1ではエージェント側は `tools/mock_agent.py`（標準ライブラリのみのモック）と、エンジン内の `mock` バックエンド。

## 形式

- 1行に JSON オブジェクト1つ（JSON Lines）。文字コードは UTF-8、改行は `\n`。
- フェーズ1の転送路は stdio：エージェント → ゲームは **stdout**、ゲーム → エージェントは **stdin**。
  stderr は診断ログ用で、ゲームはそのままログに出すだけ（プロトコルとしては解釈しない）。
- すべてのメッセージに `type`（文字列）と `task_id`（文字列）を入れる。
  `task_id` はゲームが起動時に `--task-id` で渡したもの。

## エージェント → ゲーム

| type | フィールド | 意味 |
|---|---|---|
| `started` | `task_id`, `agent` | 作業を始めた。`agent` はエージェントの id。 |
| `progress` | `task_id`, `pct`（0〜100 の数値）, `step`（文字列） | 進捗。`step` は今のステップ名（例：「リポジトリを読む」「計画を立てる」「実装」「テスト」）。 |
| `say` | `task_id`, `text` | NPC の吹き出しに出す発話。割り込みへの返答もこれで返す。 |
| `result` | `task_id`, `status`（`"success"` \| `"failure"`）, `summary` | 最終結果。1タスクにつき1回。これ以降の行は無視される。 |

例：

```json
{"type":"started","task_id":"t1765700000-1","agent":"mock_process"}
{"type":"progress","task_id":"t1765700000-1","pct":42,"step":"実装"}
{"type":"say","task_id":"t1765700000-1","text":"カタカタ…いま実装してるところ！"}
{"type":"result","task_id":"t1765700000-1","status":"success","summary":"「街灯が点かない不具合」が終わったよ！"}
```

## ゲーム → エージェント

| type | フィールド | 意味 |
|---|---|---|
| `interrupt` | `task_id`, `text` | プレイヤーの割り込み発言（作業中の NPC に T キーで話しかけた内容）。エージェントは文脈を踏まえた `say` で応える。 |
| `cancel` | `task_id` | 作業の取り消し。エージェントは速やかに終了する。 |

例：

```json
{"type":"interrupt","task_id":"t1765700000-1","text":"屋根の上の街灯もお願い"}
{"type":"cancel","task_id":"t1765700000-1"}
```

## 頑健性のルール（両側）

- **知らない `type` は無視する。** 将来の拡張（例：`telemetry`、`approval_request`）で古い側が壊れないように。
- **壊れた行はログに出して無視し、絶対にクラッシュしない。** JSON として読めない行、オブジェクトでない行、
  `type` が無い・文字列でない行、フィールドの型が違う行（`pct` が数値でない等）が対象。
- `task_id` が自分のタスクと違うイベントは無視する。
- `result` を出さずにエージェントが終了したら、ゲームは **failure** として扱う。
- `result` の `status` が `success` 以外なら failure として扱う。

## ゲーム側の振る舞い（AgentBridge）

- `autoload/agent_bridge.gd` がすべてのバックエンドの出力を同じ関数（`_on_line` → `parse_line` → `handle_event`）で解釈する。
- バックエンドは `data/agents.json` の `backend` で選ぶ：
  - `process`：`command` と `args` で外部プロセスを起動し、stdio パイプで話す。
    `args` 中の `res://` パスは実パスに置き換える。ゲームは次の引数を足す：
    `--task-id <id> --agent <agent_id> --params <JSON>`（テスト時は `--fast` / `--step-seconds <秒>` も）。
    読み取りはノンブロッキング（毎フレームのポーリング）で、外部プロセスのせいでゲームは固まらない。
  - `mock`：エンジン内のタイマーで同じ行を出す（テストと、python3 が無い環境でのフォールバック）。
- キャンセル時は `cancel` を送り、0.3 秒の猶予のあとプロセスを kill する。ゲーム終了時は即 kill する。
- タスクの終了状態は `success` / `failure` / `cancelled`（`cancelled` はゲーム側だけの状態）。

## `tools/mock_agent.py`

```text
python3 tools/mock_agent.py --task-id ID [--agent NAME] [--params JSON] [--fast]
                            [--step-seconds S] [--fail] [--exit-without-result] [--emit-garbage]
```

- `--params` の `steps`（`[{"name","say"}]`）と `step_seconds` でステップを決める（既定は4ステップ×3.5秒）。
- `interrupt` を受けると、発言を引用し今のステップ名に触れた `say` を返す。`cancel` で終了する。
- `--fail` / `--exit-without-result` / `--emit-garbage` はゲーム側の異常系テスト用。

## 今後（フェーズ2以降）

- フェーズ2では Python の **Agent Hub** をサイドカーとして置き、同じメッセージを **WebSocket** で話す
  （1フレーム＝1メッセージ。中身はこの文書の JSON と同じ）。ゲーム側は `autoload/agent_backends/` に
  WebSocket バックエンドを足すだけで、解釈の経路は変えない。
- 実際の AI CLI（**claude-code / codex / antigravity / pi**）は、ゲームから直接は起動しない。
  Agent Hub 側のアダプタとして接続し、git worktree の中で承認付きで動かす。Hub がこのプロトコルに変換する。
- 互換性：フィールドの追加は後方互換。意味の変わる変更をするときは `started` に `protocol` バージョンを載せる。
