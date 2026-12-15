# 委託ワークフロー設計（フェーズ2 追加仕様）

開発タスクの委託（クエストタイプ2）を中心に、NPC がシーンをまたいで移動するしくみ（自分の作業場とプレイヤーの居場所の間）、Hub での CLI の待機と再開、これらを支えるプロトコル v3 を定める。
各実装タスクはこの文書に従う。食い違いが見つかった場合は、この文書を直してから実装する。

## 0. 決定事項

| 項目 | 決定 |
|---|---|
| 依頼の巻物の作成 | 所持品から「白紙の巻物」を使うと作成画面が開く。プロンプト（自由記述）を書いて確定すると、白紙の巻物1枚と筆と墨1つを消費し、「依頼の巻物」が1つできる。対象プロジェクトは、巻物を渡すときに選ぶ（一覧は Hub から受け取るため）。 |
| 対象プロジェクト | Hub の設定 `[projects.<id>]` に載っているプロジェクト（許可リスト）からプレイヤーが選ぶ。パスはゲーム側に持たせない。 |
| タイプ2の受注 | 掲示板で「開発の委託」を受注すると枠が1つできる。巻物をヒロインに渡すと、空いている枠と結びつく。枠が無いと、ヒロインは受け取らない。 |
| 担当 | 巻物を渡した相手が担当になる。担当とエージェントの対応は Hub の設定 `[heroines.<id>] agent` で決める。将来は Claude→claude-code、Codex→codex、Gemini→gemini、Pi→pi。**このフェーズで実装する実際の連携は、例としての pi（ACP 経由）だけ**で、ほかのヒロインは mock に割り当てる。1人のヒロインが同時に持てる委託は1件。 |
| 消費トークン数 | エージェントが報告した usage の合計（入力・出力・キャッシュの書き込みと読み込み）。差し戻しを含むすべての回の合計で、÷1000 は切り捨て。usage を報告しない CLI は 0 として扱い、画面には「不明」と出す。 |
| 同時受注の上限 | 全タイプ合わせて10件。破棄すると、作業中の委託は Hub で cancel され、消費した巻物は戻らない。 |
| 捜索（タイプ1） | ヒロインごとに1件、計4件。会って話すと達成になり、そのヒロインと「友達」になる。会ったヒロインの捜索クエストは、もう出ない。 |
| 流れ星（タイプ3） | 受注している間、エリアを移動するたびに確率 `p`（初期値 0.2、データで調整）で移動先に星が落ちる。拾うと達成。エリアを出ると星は消える。同時に受注できるのは1件。 |
| 作業場（提案） | Claude：町の工房、Codex：滝のそばの鍛冶場、Gemini：池のほとりの天文台、Pi：森の畑。 |
| 出現エリア（提案） | Claude：町・池、Codex：滝・雪山、Gemini：池・雪山、Pi：森・自宅周辺。時間とともにこれらのエリアを巡回する。 |
| 以前のクエスト | フェーズ1のモックのクエストと、Hub の設定にあった `quests` は掲示板から外す。テストの fixture としては残してよい。 |

## 1. 全体構成

```mermaid
flowchart LR
  subgraph Godot["Godot（ゲーム）"]
    WC["WorldClock"] --> ND["NpcDirector<br/>（論理層：全 NPC の居場所と状態）"]
    ND <--> NA["NpcActor<br/>（表示層：今のエリアにいる NPC だけ）"]
    ND <--> IQ["InteractionQueue<br/>（NPC から話しかける会話を1つずつ）"]
    QM["QuestManager<br/>（3タイプ・上限10・履歴）"] <--> ND
    QM <--> HC["HubClient<br/>（WebSocket 1本・再接続・snapshot 同期）"]
    INV["Inventory<br/>（巻物・道具）"] <--> QM
  end
  HC <-->|"プロトコル v3<br/>WebSocket / JSON"| SV
  subgraph Hub["Agent Hub（Python asyncio）"]
    SV["Server"] <--> TR["TaskRunner × N<br/>（タスクごとの状態機械）"]
    TR <--> ST["Store（SQLite）<br/>タスク・質問・対話ログ"]
    TR <--> AD["Adapter<br/>ACP / claude stream-json / mock"]
  end
  AD <-->|"stdio JSON-RPC（ACP）"| P1["pi（pi-acp 経由）<br/>このフェーズの例"]
  AD <--> P2["mock（Hub の中）"]
  AD -.-> P3["ほかの CLI<br/>（後のフェーズ、同じ ACP クライアントで）"]
```

- **何が正しい状態か**：タスクの状態（実行中・質問待ち・レビュー待ち など）は Hub が持つ。NPC の位置と見た目はゲームが持つ。NPC の行き先は、タスクの状態から**導き出す**（2.4）。そのため、再接続やロードのあとも、snapshot を受け取るだけで自然に元へ戻る。
- **人の判断を待つ間も CLI は止めない**：判断を待つ間、エージェントのプロセスは生かしたまま、Hub が応答を返すのを待たせる（3.3）。

## 2. Godot 側：NPC のステートマシン

### 2.1 二層構造
エリアは別々のシーンで、一度に1つしか読み込まない。そのため NPC を二層に分ける。

- **論理層 `NpcDirector`（autoload）**
  - ヒロイン全員の `NpcRecord` を持ち、WorldClock の時間で常に動かす。読み込まれていないエリアにいる NPC も、ここで移動が進む。
- **表示層 `NpcActor`（シーンのノード）**
  - 論理上の居場所が今のエリアと同じ NPC だけを生成する。NavigationAgent3D で実際に歩き、位置を論理層へ書き戻す。
  - 出口から出たら消え、論理層が移動を引き継ぐ。

```text
NpcRecord
  id            "claude" | "codex" | "gemini" | "pi"
  area_id, pos  論理上の居場所（エリアと、その中の座標）
  mode          下の状態
  route         エリアの経路 [area_id…]、次の出口、到着予定時刻
  task_id       担当している委託（無ければ ""）
  roam_areas, workshop_area, workshop_pos
  met           友達になったか
```

### 2.2 状態

```mermaid
stateDiagram-v2
  [*] --> ROAM
  ROAM --> TALK: プレイヤーが話しかける
  TALK --> ROAM
  ROAM --> TO_WORKSHOP: 依頼の巻物を受け取る
  TO_WORKSHOP --> WORK: 作業場に着く
  WORK --> TO_PLAYER: 質問がある / 成果ができた
  TO_WORKSHOP --> TO_PLAYER: 移動中に質問が来た
  TO_PLAYER --> ASK: 着く（質問）
  TO_PLAYER --> DELIVER: 着く（納品）
  ASK --> TO_WORKSHOP: 答えをもらう
  DELIVER --> ROAM: 完成した巻物を手渡す
  ROAM --> TO_WORKSHOP: 差し戻された
  WORK --> ROAM: 取り消し / 失敗
```

- `TO_WORKSHOP` と `TO_PLAYER` は、どちらも **TRAVEL（行き先つきの移動）** で、下位の状態を2つ持つ。
  - `OFFSCREEN`：経路に沿って時間だけで進む。
  - `ONSCREEN`：今のエリアの中で、出口または行き先へ歩く。
- `ASK` と `DELIVER` は `InteractionQueue` から会話の順番をもらって始まる。プレイヤーが別の会話やメニューの最中なら、近くで待つ（吹き出し「あの…」）。順番の優先度は、質問（CLI が止まって待っている）が納品より高い。

### 2.3 エリアグラフと移動
- エリアをノード、出口を辺とするグラフ。辺には `exit_id` と、画面外での移動にかかる秒数を持たせる。
  - 例：自宅周辺 ⇔ 町 ⇔ 森 ⇔ 池 ⇔ 滝 ⇔ 雪山、町 ⇔ 池。
- 経路は最短経路で求める。プレイヤーのいるエリアに入ったら、入ってきた辺に対応する出入口に出現し、そこから歩く。
- `TO_PLAYER` の行き先は、`SceneRouter` から分かるプレイヤーの現在のエリア。プレイヤーがエリアを移ったら、経路を引き直す。帰還の巻物でテレポートした場合も同じ。

### 2.4 行き先はタスクの状態から導く
NPC の `mode` は、イベントで書き換えるだけでなく、次の関数で毎回求め直す。

```text
desired(npc) =
  task が無い                                   → ROAM
  Hub: waiting_input で、まだ答えていない         → TO_PLAYER（ASK）
  Hub: awaiting_review で、ゲームがまだ受け取っていない → TO_PLAYER（DELIVER）
  Hub: running / verifying                        → TO_WORKSHOP（着いたら WORK）
  Hub: awaiting_review で、受け取り済み            → ROAM（巻物はプレイヤーの手元）
```

- Hub のイベント（`question`、`result_ready`、`snapshot` など）が来たら、`desired` を求め直す。今いる地点から行き先が変わる場合だけ、経路を引き直す。
- 「受け取り済み」は、ゲームのセーブ（所持品の「完成した巻物（task_id）」）で分かる。

### 2.5 Hub のイベントと NPC の対応

| Hub → ゲーム | NPC | プレイヤーに見えるもの |
|---|---|---|
| `started` | `TO_WORKSHOP` | 「行ってくるわね」と言って去る |
| `progress` / `say` | `WORK`（モーション） | 作業場に行けば、吹き出しと進捗 % が見える。HUD にも出る |
| `question` | `TO_PLAYER` → `ASK` | NPC が自分のところまで来て、選択肢か自由記述で質問する |
| `result_ready` | `TO_PLAYER` → `DELIVER` | 完成した巻物を手渡され、レビュー画面が開く（後で所持品から開いてもよい） |
| `result`（承認後） | `ROAM` | 報酬を受け取り、クエストが完了する |

### 2.6 セーブ
- NpcRecord（居場所・状態・経路）は GameState に保存する。
- タスクの状態は保存しない（Hub が正）。ロードしたら、Hub の `snapshot` を受けてから `desired` を求め直す。
- Hub が無いときは、委託中の NPC は作業場で `WORK` のまま待つ。

## 3. Hub 側：非同期の構成

### 3.1 構成要素（asyncio、イベントループ1本）
- **Server**：WebSocket の接続（v2 の認証をそのまま使う）。
- **TaskRunner**：タスクごとのコルーチン。状態が変わるたびに SQLite に書く。
- **Adapter**：エージェントのプロセス1つを包み、正規化したイベントを `asyncio.Queue` に流す。
- **Waiter**：答えを待っている質問ごとの `asyncio.Future`。

### 3.2 タスクの状態

```mermaid
stateDiagram-v2
  [*] --> WAITING_INPUT: submit（最初の質問は「始めていい？」の承認）
  WAITING_INPUT --> RUNNING: answer（許可・回答）
  WAITING_INPUT --> FAILED: 却下
  RUNNING --> WAITING_INPUT: 権限の確認 / 確認の質問
  RUNNING --> VERIFYING: ターン終了（質問なし）
  VERIFYING --> AWAITING_REVIEW: 受け入れコマンドの結果を添える
  AWAITING_REVIEW --> RUNNING: review revise（修正の指示）
  AWAITING_REVIEW --> APPROVED: review approve
  RUNNING --> CANCELLED: cancel
  WAITING_INPUT --> CANCELLED: cancel
  RUNNING --> FAILED: プロセスの異常終了 / Hub の再起動
  APPROVED --> [*]: ゲームが報酬を付与して ack
```

- 状態の名前は小文字で保存・送信する（`waiting_input` `running` `verifying` `awaiting_review` `success` `failure` `cancelled`）。図の `APPROVED` は `success`、`FAILED` は `failure` として保存し、ゲームが `ack` するまで snapshot に残る（v2 の `result` の届け方と同じ）。
- 受け入れコマンドは、プロジェクトの設定にあれば実行する。結果（成功か失敗か、出力の末尾）は `result_ready` に添えて、判断はプレイヤーに任せる。Hub が自動で直させることはしない。

### 3.3 CLI を止めて、再開する
人の答えを待つ形は3つある。どれも Hub はポーリングをせず、Future を待つ。

1. **権限の確認**
   - エージェントが「このコマンドを実行してよいか」を聞くリクエストを送ってきたら、Hub はそのリクエストに**すぐには応答しない**。エージェントのプロセスは、応答を待って止まった状態になる。
   - Hub は質問を保存し、`question{kind:"permission"}` を送り、Future を待つ。
   - 実際のリクエストは、ACP の `session/request_permission`。
   - `answer` が来たら Future を解決し、選ばれた選択肢でリクエストに応答する。エージェントはそのまま作業を続ける。
2. **確認の質問**
   - 設計の選択などは、プロンプトに付け足す規約で書かせる：「決めてほしいことがあれば、作業を止め、最後に `QUESTION:` の行と、あれば `CHOICES: a | b | c` の行を書いてターンを終える」。
   - ターンが終わったら Hub がこれを読み取り、`question{kind:"clarify"}` を送る。セッションは開いたまま待つ。
   - `answer` が来たら、それを次のターンの入力として送る。
3. **差し戻し**
   - `AWAITING_REVIEW` の間も、プロセスはしばらく（設定 `idle_close_sec`、既定30分）生かしておく。
   - `review revise` が来たら、修正の指示を次のターンとして送る。
   - プロセスがもう閉じていれば、セッションを再開する（エージェントが対応していれば ACP の `session/load`）。
   - 再開できない CLI では、新しいセッションに、元のプロンプト・前回の要約・差分の統計・修正の指示をまとめて渡す。

- **ゲームが閉じていても**：質問はずっと答え待ちのまま残る（保存されている）。設定 `question_timeout_sec`（既定24時間）を過ぎたら cancel する。
- **Hub を再起動したとき**：`RUNNING` / `VERIFYING` と、エージェントが動いたあとの `WAITING_INPUT`（権限の確認・確認の質問）のタスクは FAILED になる（エージェントのプロセスは Hub と一緒に終わるため）。
  **まだ何も起動していない承認待ち**（最初の「始めていい？」）と `AWAITING_REVIEW` は残る。承認待ちは答えれば始まり、`AWAITING_REVIEW` は差し戻されたらセッションの再開（できなければ新しいセッション）で続ける。
  （実装での補足：もとの記述は `WAITING_INPUT` をすべて FAILED としていたが、最初の承認はプロセスを持たないので残す。v2 の「再起動しても承認待ちのまま残る」を変えないため。）

### 3.4 Adapter の共通インターフェース

```text
capabilities: permission_requests, clarify, resume, usage, mid_turn_input, multi_turn
start(prompt, resume?) / prompt(text) / answer(key, option_id, text) / interrupt(text) / cancel() / close()
→ ctx.events（asyncio.Queue）に流すイベント：say, progress(step), question, usage, turn_end(final_text, ok), error, exited
```

- `capabilities` は、アダプタの既定に、設定 `[agents.<id>.capabilities]` を重ねて決める。`welcome` の `agents[].capabilities` でゲームに見せる。
- 1回の `run()` で終わる古い形のアダプタ（`claude-code`）は `RunAdapter` で包み、`turn_end` を1回出すだけにする。次のターンは新しいセッションで続ける。

| アダプタ | このフェーズ | 中身 |
|---|---|---|
| `acp`（ACP クライアント） | 実装した。例として pi（pi-acp）を `hub.example.toml` に設定した | `initialize`、`session/new`（cwd は worktree）、`session/prompt`、`session/update` をイベントに変換、`session/request_permission` は質問に（応答は保留）、`session/cancel`、対応していれば `session/load` |
| `mock` | 実装した（テストと、pi 以外のヒロイン用） | 設定の `scenario`（ターンごとの steps・permission・clarify・usage・fail・hold）で、質問・権限の確認・差し戻し・usage・複数ターン・再開の失敗をすべて模擬する |
| `claude-code`（stream-json の直接起動） | 2-1 のものを残した。拡張はしていない | — |

**確かめた結果**（pi-acp 0.0.36 のソース、`@agentclientprotocol/sdk` 0.26.0 の `schema.json`、サーバーでの `initialize` の往復による。ユーザーの PC の CLI は確認していない）

| 項目 | 結果 |
|---|---|
| ACP のメソッド | `initialize`、`authenticate`、`session/new`、`session/load`、`session/prompt`、`session/cancel`（通知）、`session/update`（通知）、`session/request_permission`（エージェント → クライアントのリクエスト）。`session/resume`・`session/close` は任意の能力（`sessionCapabilities`）。`protocolVersion` は整数 1。 |
| `session/request_permission` | `{sessionId, toolCall, options:[{optionId, name, kind: allow_once \| allow_always \| reject_once \| reject_always}]}`。応答は `{outcome:{outcome:"selected", optionId}}` か `{outcome:{outcome:"cancelled"}}`。 |
| 停止の理由（`stopReason`） | `end_turn` `max_tokens` `max_turn_requests` `refusal` `cancelled` |
| pi-acp の `initialize` | `protocolVersion:1`、`agentInfo{name:"pi-acp", version:"0.0.36"}`、`authMethods`（ターミナルでのログイン `pi-acp --terminal-login`）、`agentCapabilities{loadSession:true, mcpCapabilities{http:false, sse:false}, promptCapabilities{image:true, audio:false, embeddedContext:false}, sessionCapabilities{list, close, delete}}`。 |
| pi-acp の権限の確認 | **ツール実行の前には出さない**（pi 自体が毎回の承認をしない）。`session/request_permission` を出すのは、pi の拡張が開く確認ダイアログ（`ctx.ui.confirm` は選択肢 `yes`/`no`、`ctx.ui.select` は `choice-N`）だけ。→ 設定で `permission_requests = false` にし、許可リストの範囲（worktree）で動かす。 |
| pi-acp の `session/load` | 対応（`loadSession:true`）。ただし**過去の会話を `session/update`（`user_message_chunk` `agent_message_chunk` など）で再生してから応答する**ので、クライアントは再生中の更新を捨てる。 |
| pi-acp の usage | `session/update` の `usage_update{used, size, cost?}`（文脈の使用量とUSDの費用）だけ。`session/prompt` の応答は `{stopReason}` のみで、トークン数の内訳はない。→ `usage = false`（`known:false`、画面では「不明」）。`usage_update` は消費トークンではないので数えない。 |
| 標準の usage | ACP の `PromptResponse.usage`（`totalTokens` `inputTokens` `outputTokens` `cachedReadTokens` `cachedWriteTokens`）は **UNSTABLE** の項目。あれば足し込む（`usage_mode = "cumulative"` なら差分）。 |
| ターン途中の入力 | pi-acp の `session/steering` は ACP の標準にない拡張。`mid_turn_input` は false のままにし、割り込みは次のターンとして送る。 |
| 起動と認証 | Node 22 以上と、PATH 上の `pi`（v0.99 以上）が要る。環境変数 `PI_SKIP_VERSION_CHECK=1` で `session/new` のときの npm の版確認を省ける。認証（API キーか OAuth）が無いと `session/new` が JSON-RPC エラー -32000「Authentication required…」（`data.authMethods` つき）になる。→ Hub は「エージェントの認証が必要です」でタスクを失敗にする。 |
| サーバーでの往復 | `node node_modules/pi-acp/dist/index.js` を起動して `initialize` が上の内容で返ること、認証なしの `session/new` が -32000 になることを確かめた（作業はしていない）。 |

- 権限の確認や usage を持たないエージェントは、許可リストの範囲だけで動かす。usage が無い場合は、0（画面では「不明」）として扱う。
- `fs/*`・`terminal/*` はクライアント側の能力を名乗らない（`initialize` で false）ので、エージェントが要求しても JSON-RPC エラー -32601 を返す。

### 3.5 対話ログ
- Hub はタスクごとに次を時刻つきで記録する：プロンプト、NPC の発言（要約）、質問、答え、修正の指示、成果の要約、承認。
- 種類は `prompt | say | question | answer | revision | result | review | system`。
- ゲームは `history` で受け取り、クエスト履歴の詳細画面に出す。完了時には、ゲームのセーブにも写しを残す。

## 4. プロトコル v3（v2 に追加するもの）

| 向き | type | 中身 |
|---|---|---|
| ゲーム → Hub | `submit` | `task_id, quest_id, agent, project, prompt`。prompt は巻物の本文、project は許可リストの id。 |
| ゲーム → Hub | `answer` | `task_id, question_id, option_id?, text?` |
| ゲーム → Hub | `review` | `task_id, decision:"approve"\|"revise", text?` |
| ゲーム → Hub | `history` | `task_id` |
| Hub → ゲーム | `welcome` | v2 の中身に加えて、`projects:[{id,name}]` と、エージェントごとの `capabilities` |
| Hub → ゲーム | `question` | `task_id, question_id, kind:"approval"\|"permission"\|"clarify", text, options?:[{id,label}], allow_text:bool, detail?` |
| Hub → ゲーム | `result_ready` | `task_id, round, summary, branch, worktree, diff_stat, acceptance?:{ok, tail}, usage:{total_tokens, known}` |
| Hub → ゲーム | `result` | 最終結果。`status, summary, usage`。approve・cancel・failure のときに出る。 |
| Hub → ゲーム | `history_result` | `task_id, entries:[{ts, kind, actor, text}]` |

- v2 の `approval_request` と `approve` は、`question{kind:"approval"}` と `answer` に統合する。**ただし `hello` の `protocol` が 2 のクライアントには v2 の形のまま見せる**（2-2 のゲーム側が v2 を話すため）。翻訳の表は `docs/agent-protocol.md`。
- `submit` の `agent` は**ヒロインの id**（`claude` `codex` `gemini` `pi`）。Hub が `[heroines.<id>] agent` でエージェントに引く。
- `welcome` には `projects:[{id,name}]` と `agents[].capabilities` のほかに、`heroines:[{id,agent}]` と `limits:{max_prompt_chars, question_timeout_sec}` を載せる（ゲームが長さの上限を知るため）。パスは載せない。
- `usage` は `{total_tokens, known, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens}`。報酬の計算は `total_tokens` を使う。
- `snapshot` の各タスクには、`pending_question`、`result_ready`（受け取り前の場合）、`usage` を加える。

## 5. 通しのシーケンス

```mermaid
sequenceDiagram
  participant P as プレイヤー
  participant N as ヒロイン（NpcDirector）
  participant G as QuestManager / HubClient
  participant H as Hub（TaskRunner）
  participant A as エージェントのプロセス
  P->>N: 依頼の巻物を渡す
  G->>H: submit（prompt, project）
  H-->>G: question(approval)
  N-->>P: 「このプロジェクトで始めていい？」
  P->>G: answer（許可）
  G->>H: answer
  H->>A: 起動（worktree の中で）
  N->>N: TO_WORKSHOP → WORK
  A->>H: 権限の確認（応答を保留）
  H-->>G: question(permission)
  N->>P: TO_PLAYER → ASK「npm install してもいい？」
  P->>G: answer
  G->>H: answer
  H->>A: 応答 → 作業を続ける
  N->>N: TO_WORKSHOP → WORK
  A->>H: ターン終了
  H-->>G: result_ready（要約・差分・usage）
  N->>P: TO_PLAYER → DELIVER（完成した巻物）
  P->>G: review revise「テストも足して」
  G->>H: review
  H->>A: 次のターン（または再開）
  H-->>G: result_ready（2回目）
  N->>P: DELIVER
  P->>G: review approve
  G->>H: review
  H-->>G: result（success, usage）
  G->>G: 報酬 100 EXP + tokens/1000、100G → ack
```
