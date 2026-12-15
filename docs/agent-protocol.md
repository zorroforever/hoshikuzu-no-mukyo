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
    `--task-id <id> --agent <agent_id> --params-b64 <JSON を UTF-8 の base64 にしたもの>`（Windows では引数中の `"` が失われるため JSON そのものは渡さない）（テスト時は `--fast` / `--step-seconds <秒>` も）。
    読み取りはノンブロッキング（毎フレームのポーリング）で、外部プロセスのせいでゲームは固まらない。
  - `mock`：エンジン内のタイマーで同じ行を出す（テストと、python3 が無い環境でのフォールバック）。
- キャンセル時は `cancel` を送り、0.3 秒の猶予のあとプロセスを kill する。ゲーム終了時は即 kill する。
- タスクの終了状態は `success` / `failure` / `cancelled`（`cancelled` はゲーム側だけの状態）。

## `tools/mock_agent.py`

```text
python3 tools/mock_agent.py --task-id ID [--agent NAME] [--params JSON | --params-b64 BASE64] [--fast]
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

---

# プロトコル v2（Agent Hub と WebSocket）

フェーズ2で、ゲームは **Agent Hub**（`hub/`、Python のサイドカー）と WebSocket で話す。
メッセージの形は v1 とそろえてあり、エージェント → ゲームの `started` / `progress` / `say` / `result` は v1 と同じ。
v1 の stdio（`tools/mock_agent.py`）はそのまま有効。

## 転送路と接続

- WebSocket のテキストフレーム1つに JSON オブジェクト1つ。既定は `ws://127.0.0.1:8765`（127.0.0.1 だけで待ち受ける）。
- 接続したら **5秒以内に `hello`** を送る。来なければ Hub は `error` を送って close code **4001** で切断する。
- `hello` の `protocol` が 2 でも 3 でもない（v3 の Hub は両方受け付ける。→「プロトコル v3」）、または `token` が違うときは `error` を送って close code **4003** で切断する。
- `token` は Hub の初回起動時にデータディレクトリの `token` ファイルに作られる（POSIX は 0600、Windows は icacls で本人だけ）。
  ゲームはこのファイルを読んで送る。Hub はトークンをログに出さない。
- ハンドシェイクに **`Origin` ヘッダがあれば拒否**（HTTP 403）。ブラウザで開いた任意の Web ページからの接続を防ぐため。
  Godot 4.8 の `WebSocketPeer` は `Origin` を送らない（実機で確認。送るのは Host / Upgrade / Connection /
  Sec-WebSocket-Key / Sec-WebSocket-Version だけ）。許可が要るときは設定 `allowed_origins` に書く。
- 壊れたフレーム（JSON オブジェクトでない、`type` が無い）には `error` を返して接続は保つ。知らない `type` は無視する。

## ゲーム → Hub

| type | フィールド | 意味 |
|---|---|---|
| `hello` | `protocol`（=2）, `token`, `client` | 最初に1回。接続中に再送すると `snapshot` だけが返る。 |
| `submit` | `task_id`, `quest_id`, `agent`, `params` | 作業の依頼。`task_id` はゲームが採番する（英数字と `._-`、64文字以内。同じ id は二度と使えない）。 |
| `interrupt` | `task_id`, `text` | プレイヤーの割り込み発言。 |
| `cancel` | `task_id` | 取り消し。プロセスツリーごとすぐに終了させる。 |
| `approve` | `task_id`, `request_id`, `decision`（`"allow"` \| `"deny"`） | 承認リクエストへの答え。 |
| `ack` | `task_id` | ゲームが報酬を付与したあとに送る。以後その result は送られない（何度送っても害はない）。 |

`submit` のクエスト：
- `quest_id` が Hub の設定（`hub.toml` の `[[quests]]`）にあれば、その定義（担当エージェント・対象リポジトリ・
  プロンプト・受け入れコマンド）で動かす。`agent` を送るなら定義と同じでなければならない。
- Hub に無い `quest_id` は **mock でだけ**動く（`params` の `title` / `steps` / `step_seconds` を使う）。
  ゲームから任意のパスやプロンプトで実際の CLI を動かすことはできない。

## Hub → ゲーム

| type | フィールド | 意味 |
|---|---|---|
| `welcome` | `protocol`, `hub`, `agents: [{id, name, requires_approval}]`, `quests: [{id, title, description, agent, worker_npc, rewards, project_name?}]` | hello が通った直後。`project_name` は対象リポジトリのディレクトリ名だけ（パスやプロンプトは送らない）。掲示板の表示用。 |
| `snapshot` | `tasks: [{task_id, quest_id, agent, status, pct, step, last_say, summary, pending_approval?}]` | hello のたびに送る。進行中のタスクと、**ack されていない終了タスク**が入る。 |
| `started` / `progress` / `say` / `result` | v1 と同じ（すべて `task_id` つき） | 作業の様子と結果。 |
| `approval_request` | `task_id`, `request_id`, `title`, `detail` | 実際の CLI を動かす前の承認のお願い。 |
| `error` | `message`, `task_id?` | 要求が受け付けられなかった。 |

- `status`（snapshot）: `awaiting_approval` / `running` / `success` / `failure` / `cancelled`。
- `result.status`: `success` / `failure` / `cancelled`（v1 のとおり、`success` 以外は失敗として扱えばよい）。
- `approval_request.detail`: `agent`, `project`, `base`, `branch`, `worktree`, `prompt`, `permission_mode`,
  `allowed_tools`, `acceptance`（ほかに `disallowed_tools`, `max_turns`, `model`, `command`）。
- `pending_approval`（snapshot）は `approval_request` と同じ `{request_id, title, detail}`。

## result の届け方（報酬はタスクごとに1回）

1. 終了したタスクの result は、ゲームが接続していればその場で `result` として届く。
2. ゲームが `ack` するまで、Hub はそのタスクを `snapshot` に載せ続ける（再接続のたびに1回ずつ）。
   切断中に終わったタスクは、再接続時の `snapshot` で1回だけ届き、別に `result` は送られない。
3. `ack` 後は二度と届かない。ゲームは `task_id` ごとに一度だけ報酬を付与し、そのあと `ack` する。

## 承認の流れ

```mermaid
sequenceDiagram
    participant G as ゲーム
    participant H as Agent Hub
    participant C as claude（CLI）
    G->>H: submit {task_id, quest_id}
    H->>G: approval_request {request_id, detail}
    Note over H: allow が来るまでプロセスを1つも起動しない（git も）
    G->>H: approve {decision: "allow"}
    H->>G: started
    H->>H: git worktree add <worktree_root>/<task_id> -b hoshikuzu/<task_id> <base>
    H->>C: 起動（cwd = worktree）、stdin にプロンプト
    C-->>H: stream-json
    H->>G: progress / say …
    H->>H: 受け入れコマンド（worktree の中）
    H->>G: result {status, summary（ブランチと diff --stat 入り）}
    G->>H: ack
```

- `deny` なら failure「却下されました。」で終わる。
- 承認待ちのタスクは再接続時の `snapshot` に `pending_approval` つきで入る。Hub を再起動しても承認待ちのまま残る
  （まだ何も起動していないため）。
- 設定 `require_approval`（既定 true）。mock は承認を求めない（エージェントごとの `require_approval` で変えられる）。

## 隔離と完了の判定

- クエストに `project` があれば、そのリポジトリで `git worktree add <worktree_root>/<task_id> -b hoshikuzu/<task_id> <base>`
  を作り、CLI はその中で動く。Hub は merge・push・ブランチ削除をせず、メインのチェックアウトに触れない。
  worktree は確認できるよう残す。
- **success の条件**：CLI が正常に終わり（終了コード 0 かつ最後の result が `is_error: false`）、
  かつクエストに `acceptance` があればそれが worktree の中で exit 0（タイムアウトは `acceptance_timeout_sec`）。
  それ以外は failure で、理由を `summary` に入れる。
- `summary` の末尾に、ブランチ名と base からの `git diff --stat`（新規ファイルも数えるため worktree の索引で
  `git add --intent-to-add` してから。コミットはしない）を付ける。

## 永続化

- タスクはデータディレクトリの `hub.sqlite3` に残る。ゲームが切断しても作業は続く。
- Hub の起動時に `running` のまま残っていたタスクは failure「Hub が再起動したため中断しました。」にする
  （ack されるまで snapshot に載る）。Ctrl+C（Windows は Ctrl+Break も）で止めたときは、実行中の CLI を
  プロセスツリーごと止めて failure「Hub を停止したため中断しました。」にする。
- CLI の生出力はすべて `logs/<task_id>.jsonl`（1行 `{"t", "stream", "line"}`）に残る。

## claude-code アダプタ

起動（`--help` は PC の claude **2.1.346** で確認）:

```text
claude -p --output-format stream-json --input-format stream-json --verbose --replay-user-messages
       --permission-mode <permission_mode> --permission-prompts none
       --allowedTools <allowed_tools をカンマ区切り> [--disallowedTools …] --max-turns <N> [--model <M>]
       --no-session-persistence --strict-mcp-config
```

- プロンプトは引数ではなく stdin に stream-json の user メッセージ（`{"type":"user","message":{"role":"user","content":[{"type":"text","text":…}]}}`）で渡す。
- `--max-turns` は `--help` に出ないが受け付けられる（2.1.346 で確認）。
- `--permission-prompts none`：承認が要る操作は自動で拒否される。既定の許可は「worktree 内の編集は可、無制限のシェルは不可」。
  ユーザー自身の `~/.claude/settings.json`（許可ルール・`env` など）は claude 自身が読む。

変換:

| claude の出力 | プロトコル |
|---|---|
| `system`/`init`（最初の1回） | `progress {pct: 5, step: "準備"}` |
| `assistant` のテキスト | `say`（空白をまとめて60文字に切る。全文は `logs/<task_id>.jsonl`） |
| `assistant` の `tool_use` | `progress {step: "Edit: src/foo.ts"}`（Read/Edit/Write は worktree からの相対パス、Bash/PowerShell はコマンド、Glob/Grep はパターン。48文字まで） |
| `result` | 受け入れコマンドを経て `result` |

**pct の推定**：init で 5%。assistant のテキストかツール使用が1つ出るたびに、残りの 15% ずつ 90% に近づく
（`5 + 85 × (1 − 0.85^n)`。1つ目で約18%、5つ目で約52%、10個目で約73%）。受け入れ確認中は 95%、success で 100%。
claude は全体の手数を前もって知らせないため、あくまで目安。

**interrupt の実際の挙動**（PC の 2.1.346 で確認）：
- Hub はすぐに `say`「「…」、受け取ったよ。」と「作業の区切りで伝えるね。」を返す。
- 実行中なら stdin に user メッセージとして書く。claude はいまのターンを終えてから、それを**次のターン**として処理する
  （ターンの途中に割り込むわけではない）。ターンが始まると `isReplay: true` の user が出て、ターンごとに `result` が出る。
- Hub は送ったメッセージの数だけ `result` を受けたら stdin を閉じ、claude は終了する。次のターンが
  `interrupt_idle_close_sec`（既定30秒）始まらなければ閉じる。
- 承認待ちのあいだに来た割り込みは、起動直後にプロンプトの次へ送る（「作業が始まったら伝えるね。」）。
- 最後の result のあとで stdin を閉じてしまった後の割り込みは渡せない（「ごめん、もう仕上げに入っていて伝えられなかった…」）。

**cancel**：Windows は `taskkill /T /F`、それ以外はプロセスグループごと SIGKILL で、子孫を含めてすぐに止める。

## Windows 対応

- コマンドは `shutil.which` で解決する。`.exe` / `.com` はそのまま、`.ps1` は `powershell -NoProfile -ExecutionPolicy Bypass -File`、
  `.cmd` / `.bat`（npm の shim。将来の codex / gemini）は `cmd.exe /d /s /c`（引数に `"%^&|<>` を含むものは拒否。プロンプトは stdin なので影響しない）。
- 子プロセスの入出力は常に UTF-8（`PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`、バイト列を UTF-8 で読み書き）。
  コンソールのコードページに依存しない。
- 空白や日本語を含むパスで動くことをテストで確かめている。

## 拡張

- Hub のメッセージ振り分けは `Hub.register(type, handler)` で足せる（フェーズ3の NPC 人格対話など）。
- CLI のアダプタは `hub/src/hoshikuzu_hub/adapters/` に `Adapter` を実装して `ADAPTERS` に登録する（codex / gemini / pi など）。

# プロトコル v3（巻物の委託・質問・差し戻し）

設計は `docs/design/agent-workflow.md` の §3・§4。v2 の接続・認証・`ack`・`cancel`・`interrupt` はそのまま使う。
**`hello` の `protocol` は 2 と 3 のどちらも受け付ける**。接続ごとに記録し、v2 のクライアント（2-2 のゲーム側）には v2 の形で見せる（下の「v2 への翻訳」）。

## 設定（`hub.toml`、例は `hub/hub.example.toml`）

| キー | 意味 |
|---|---|
| `[projects.<id>]` | 巻物を実行してよいプロジェクトの許可リスト。`path`（必須）、`name`（既定はディレクトリ名）、`base`（既定 `HEAD`）、`acceptance`、`acceptance_timeout_sec`。**パスは Hub の設定からだけ引き、ゲームの submit からは受け取らない**。 |
| `[heroines.<id>] agent` | ヒロインとエージェントの対応。書かなければ `claude` `codex` `gemini` `pi` はすべて `mock`。 |
| `question_timeout_sec` | 質問に答えがないまま過ぎたらタスクごと cancel する秒数（既定 86400）。 |
| `idle_close_sec` | レビュー待ちのあいだプロセスを生かしておく秒数（既定 1800）。 |
| `max_prompt_chars` | 巻物の最大文字数（既定 4000）。 |
| `[agents.<id>] capabilities` | そのエージェントの能力の宣言（`permission_requests` `clarify` `resume` `usage` `mid_turn_input` `multi_turn`）。 |

## ゲーム → Hub（v3 で変わる・増えるもの）

| type | フィールド | 意味 |
|---|---|---|
| `hello` | `protocol`（2 か 3） | v3 を選ぶと、下の v3 のメッセージが届く。 |
| `submit` | `task_id`, `quest_id`, `agent`, `project`, `prompt`, `params?` | `agent` は**ヒロインの id**（`[heroines]` で担当エージェントに引かれる）。`project` は許可リストの id、`prompt` は巻物の本文。許可リストに無い project・git でないパス・長すぎる prompt・1人のヒロインへの2件目の委託は `error` で断る。`params` は mock だけが読む。 |
| `answer` | `task_id`, `question_id`, `option_id?`, `text?` | `question` への答え。選択肢か、`allow_text` が true の質問では自由記述（あるいは両方）。古い `question_id`・選択肢にない `option_id` は `error`。 |
| `review` | `task_id`, `decision`（`"approve"` \| `"revise"`）, `text?` | `result_ready` への判断。`revise` は `text`（修正の指示、4000文字まで）が要る。 |
| `history` | `task_id` | 対話ログを求める。 |

## Hub → ゲーム（v3）

| type | フィールド | 意味 |
|---|---|---|
| `welcome` | v2 の中身に加え、`agents[].capabilities`、`projects: [{id, name}]`、`heroines: [{id, agent}]`、`limits: {max_prompt_chars, question_timeout_sec}` | パスは載せない。 |
| `question` | `task_id`, `question_id`, `kind`（`approval` \| `permission` \| `clarify`）, `text`, `options: [{id, label, kind?}]`, `allow_text`, `detail` | 人の答えを待っている質問。`approval` は「始めていい？」（`detail` は v2 の `approval_request.detail` と同じ）、`permission` はエージェントの権限の確認、`clarify` は作業の途中の確認。答えが来るまで Hub は待つ。 |
| `started` | `task_id`, `agent`, `round` | v3 のタスクには `round`（1 から）がつく。差し戻しのたびに `round` を増やして再び出る。 |
| `result_ready` | `task_id`, `round`, `summary`, `branch`, `worktree`, `diff_stat`, `acceptance?: {ok, tail}`, `usage` | 成果ができた。判断（`review`）を待つ。`acceptance` は受け入れコマンドの結果で、**失敗でもタスクは失敗にならない**（プレイヤーが判断する）。 |
| `result` | `task_id`, `status`, `summary`, `usage` | 最終結果。`review approve`・`cancel`・失敗のときに出る。`approve` は `success`。 |
| `history_result` | `task_id`, `entries: [{ts, kind, actor, text}]` | 対話ログ。`kind` は `prompt` `say` `question` `answer` `revision` `result` `review` `system`。`ts` は UNIX 秒。 |

- `usage` は `{total_tokens, known, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens}`。
  タスクの全ターン・全ラウンドの合計。エージェントが何も報告しなければ `known: false`（画面では「不明」）。
  `total_tokens` は、エージェントが合計だけを報告したとき、内訳に載らない分も含む。
- `snapshot` のタスクは、v2 の項目に加えて `heroine`, `round`, `project`, `usage` を持つ。`status` は
  `waiting_input` / `running` / `verifying` / `awaiting_review` / `success` / `failure` / `cancelled`。
  `waiting_input` のタスクには `pending_question`（`question` と同じ項目と `task_id`）、`awaiting_review` のタスクには
  まだ判断されていない `result_ready`（`type` を除く同じ項目）が入る。切断・再接続しても質問と成果は失われない。
- `success` は、プレイヤーが `review approve` してから `ack` されるまでの間も `success` のまま
  （承認＝完了。報酬は `result` か `snapshot` で `success` を受けたゲームが付与して `ack` する）。

## 状態と流れ

- 状態：`waiting_input` → `running` → `verifying` → `awaiting_review` → `success`（approve）。途中の `failure` / `cancelled`。
  すべての状態変化を SQLite に書く。質問は Future で待つ（ポーリングしない）。
- 最初の質問は `approval`。許可（`option_id:"allow"`）が来るまで、worktree もプロセスも作らない。却下は failure「却下されました。」。
- 作業は `hoshikuzu/<task_id>` ブランチの worktree の中で行う（2-1 の隔離のまま。マージも push もしない）。
- エージェントが権限の確認を出すと `question{kind:"permission"}` が出て、**エージェントへの応答は答えが来るまで保留される**
  （エージェントは止まったまま）。`answer` で選ばれた選択肢で応答する。
- 確認の質問：`clarify` が使えるエージェントには、最初のプロンプトに規約が付く
  （「決めてほしいことがあれば、作業を止め、最後に `QUESTION: …` の行と、あれば `CHOICES: a | b | c` の行を書いて終える」）。
  ターンの最後のメッセージにこれがあれば `question{kind:"clarify"}` にして、答えを次のターンとして同じセッションに送る。
- ターンが終わったら受け入れコマンド（あれば worktree で実行）の結果を添えて `result_ready`。判断を待つあいだ `idle_close_sec` だけプロセスを生かす。
- `review revise`：プロセスが生きていれば次のターンとして送る。閉じていれば `session/load` で再開（エージェントが対応していて、`resume` が有効なとき）。
  できなければ、元の巻物・前回の要約・差分の統計・修正の指示をまとめた新しいセッションで続ける。どれを使ったかは対話ログ（`system`）に残る。
- Hub の再起動：`running` / `verifying` と、始まったあとの `waiting_input` は failure「Hub が再起動したため中断しました。」。
  まだ何も起動していない承認待ちと、`awaiting_review` は残る（差し戻しは再開か新しいセッションで続く）。
- 取り消し（`cancel`）は `awaiting_review` からもできる。

## v2 への翻訳（hello の protocol が 2 のクライアント）

| v3 | v2 のクライアントに見せるもの |
|---|---|
| `question{kind:"approval" \| "permission"}` | `approval_request {task_id, request_id（= question_id）, title（= text）, detail}` |
| `question{kind:"clarify"}`, `result_ready`, `history_result` | 送らない |
| `approve {task_id, request_id, decision}` | `answer` に直す（`permission` は `allow`/`reject` 系の選択肢へ） |
| snapshot の `waiting_input` | 承認・権限の質問なら `awaiting_approval` + `pending_approval`、確認の質問なら `running` |
| snapshot の `verifying` / `awaiting_review` | `running` |
| v2 の `submit`（`quest_id` + `agent` + `params`） | 従来どおり（`[[quests]]` か mock の params）。**1ターンで受け入れ確認まで済ませ、すぐ `result`**。質問の読み取りも、レビュー待ちもない。 |

## `acp` アダプタ（Agent Client Protocol）

JSON-RPC 2.0 を標準入出力（1行1メッセージ）で話す、汎用の ACP クライアント。

| ACP | Hub |
|---|---|
| `initialize`（`protocolVersion: 1`、`clientCapabilities` は fs・terminal ともに無し） | 起動のとき。`agentCapabilities.loadSession` と `sessionCapabilities.close` を読む。 |
| `session/new`（`cwd` は worktree、`mcpServers: []`）／`session/load` | 最初のターン／閉じたあとの再開（`loadSession` が true のとき）。`load` が再生する過去の `session/update` は捨てる。 |
| `session/prompt` | ターンの入力。応答の `stopReason` でターン終了。`usage`（未確定の項目）があれば合計に足す。 |
| `session/update`: `agent_message_chunk` | `say`（ツール呼び出しの前と、ターンの最後でまとめる）。最後のメッセージが成果の要約・確認の質問の読み取り元。 |
| `session/update`: `tool_call` | `progress`（段階の名前はツールの題名）。`usage_update`（文脈の使用量）は消費ではないので数えない。 |
| `session/request_permission` | `question{kind:"permission"}`。応答を保留し、答えで `{outcome:{outcome:"selected", optionId}}`（`cancel` のときは `cancelled`）。 |
| `session/cancel`（通知） | `cancel` と Hub の停止のとき。そのあとプロセスを止める。 |
| `session/close` | エージェントが対応していれば、プロセスを閉じる前に送る。 |
| `fs/*`・`terminal/*`（エージェント → クライアント） | 能力を名乗っていないので、JSON-RPC エラー -32601 を返す。 |

- 起動は `command`（配列でも文字列でも）＋ `args`、`env`。Windows の npm の `.cmd` / `.ps1` は procutil で解決する。
- `session/new` の認証エラー（-32000）は「エージェントの認証が必要です」としてタスクの失敗にする。
- `stopReason` が `refusal` / `cancelled` なら失敗、`max_tokens` / `max_turn_requests` は成果の末尾に注記する。
- `usage_mode = "cumulative"` を設定すると、応答の `usage` を累計とみなして差分を足す。
- 何も動きがないまま `idle_timeout_sec`（既定 1800）たつとエージェントを止める（権限の確認を待っているあいだは除く）。
- 例は pi（pi-acp）。`hub/hub.example.toml` の `[agents.pi]`。確かめたことは `docs/design/agent-workflow.md` の §3.4。
