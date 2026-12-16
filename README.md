# 星屑夢境（Hoshikuzu no Mukyō）

掲示板でクエストを受けると、町の住人――自律型 AI エージェント――が本当に仕事をしてくれる 3D RPG。

*A 3D RPG built with Godot 4 where every NPC is an autonomous AI agent, and accepting a quest triggers real AI coding tasks.*

![Godot 4.8](https://img.shields.io/badge/Godot-4.8-478CBF?logo=godotengine&logoColor=white)
![GDScript](https://img.shields.io/badge/GDScript-✓-355570)
![Status](https://img.shields.io/badge/status-prototype%20(phase%201)-orange)

> [!IMPORTANT]
> **Web 版（Three.js + TypeScript）へ移行中です。** ブランチ `prototype/web` の開発は `web/` で進めています。使い方・操作・キャラクターは [web/README.md](web/README.md) を見てください。以下は Godot 版の説明です。

> [!WARNING]
> このブランチは**フェーズ1 MVP のプロトタイプ**です。コードは仮組みで、今後作り直す前提です。
> キャラクターや建物はプリミティブ形状による仮置きで、表示環境での見た目の確認はまだ行っていません。

## コンセプト

- 主人公は白い帽子と白いワンピースの、2頭身の14歳の少女。自宅の2階で目を覚まし、サングラスをかけた黒猫の案内で旅を始める。
- 町の**公共掲示板**で受けたクエストは、バックグラウンドで AI 開発ツール（claude-code / codex / antigravity / pi など）のタスクとして実行される（フェーズ2以降）。
- **1 NPC = 1 エージェント**。作業中の NPC はフィールドで実際に作業する姿を見せ、プレイヤーはチャットで会話に割り込める。
- タスクを完了すると EXP とゴールドを獲得。レベルアップ、ショップ、特別なヒロイン NPC との好感度（予定）。

## いまできること（フェーズ1）

- [x] 自宅2階でスポーン → 階段を歩いて1階へ → ドアから庭へ
- [x] サングラスの黒猫との会話で名前を入力（名前が決まるまで町への道は閉じている）
- [x] 町へエリア移動し、公共掲示板でクエストを受注
- [x] 担当 NPC が作業場所へ歩いて作業（作業モーション、頭上の吹き出しに発話と進捗 %、HUD に進行中のタスク）
- [x] 作業中の NPC に **T** キーで割り込みチャット → エージェントが今の作業ステップを踏まえて返答
- [x] 完了で EXP・ゴールド獲得、レベルアップ、オートセーブ
- [x] タスクは外部プロセス（モックエージェント）と JSON Lines で通信。実際の AI CLI はまだ呼ばない

## クイックスタート

### 必要なもの

- [Godot 4.8-stable](https://github.com/godotengine/godot/releases/tag/4.8-stable)（標準版。.NET 版ではない）
- Python 3.8 以上（任意・標準ライブラリのみ）。無い場合、クエストはエンジン内のモックで代用される

### 起動

```bash
git clone -b prototype/phase1-mvp https://github.com/zorroforever/hoshikuzu-no-mukyo.git
cd hoshikuzu-no-mukyo
godot --path . -- --new-game --fast-agents   # ゲームを起動（最初から・タスク短縮）
godot -e --path .                            # エディタで開く（F5 で実行）
```

起動引数（`--` の後ろに書く）：

| 引数 | 効果 |
|---|---|
| `--new-game` | セーブを消して最初から始める |
| `--save=PATH` | セーブファイルの場所（既定 `user://save.json`） |
| `--fast-agents` | エージェントのタスクを数秒で終わらせる（動作確認用） |

## 操作

| キー | 操作 |
|---|---|
| WASD / 矢印キー | 移動（カメラの向き基準） |
| E | 調べる・話す |
| I | 所持品を開く・閉じる |
| J | クエスト画面（進行中・履歴・破棄）を開く・閉じる |
| Enter / Space / クリック | 会話を進める |
| T | 近くで作業中の NPC にチャット（作業中のエージェントへの割り込み） |
| Q / R・マウス右ドラッグ | カメラを回す |
| Esc | UI を閉じる |
| F9 | セーブを消して最初からやり直す |

## 遊びの流れ

1. 自宅の2階で目覚める。階段を歩いて1階へ降り、ドアから庭へ出る。
2. ドアの近くにいるサングラスの黒猫に近づくと会話が始まり、名前を聞かれる（1〜12文字）。名前を決めるまで、町への道は門でふさがっている。
3. 庭の東の道から町へ。広場の**公共掲示板**を調べると依頼の一覧が出て、受注できる。
4. 担当の NPC（青のソラ／オレンジのコハク）が作業机へ歩いて行き、キーボードを叩きながら作業する。近くで **T** を押すと話しかけられる。
5. 完了すると EXP とゴールドが入り、レベルアップが表示されてオートセーブされる。失敗したら報酬なしで再受注できる。

## アーキテクチャ

```mermaid
flowchart LR
  subgraph Game["Godot（ゲーム）"]
    QM["QuestManager<br/>受注・報酬"] --> AB["AgentBridge<br/>イベント解釈・割り込み・キャンセル"]
    AB --> MB["MockBackend<br/>エンジン内"]
    AB --> PB["ProcessBackend<br/>stdio パイプ"]
    AB -.-> WB["WebSocketBackend<br/>（フェーズ2）"]
  end
  PB <-->|"JSON Lines"| MA["tools/mock_agent.py"]
  WB -.->|"JSON Lines over WebSocket"| HUB["Agent Hub<br/>（フェーズ2・ローカルのサイドカー）"]
  HUB -.-> CLI["claude-code / codex /<br/>antigravity / pi アダプタ"]
  HUB -.-> WT["タスクごとの git worktree"]
```

- **AgentBridge** はバックエンドを差し替えられる。どのバックエンドの出力も同じ解釈経路を通るので、フェーズ2では WebSocket バックエンドを足すだけで Agent Hub につながる。
- 実際の AI CLI はゲームから直接は起動せず、Agent Hub がプロセスの寿命・隔離（git worktree）・承認・出力形式の正規化を受け持つ。
- **作業 NPC** は `IDLE / WALK / WORK / TALK` のステートマシンを持つ。フェーズ3の LLM 対話層と AnimationTree はここにつなぐ。
- **GameState** のセーブは `schema_version` を持ち、`_migrate()` で古い形式を変換する。必要 EXP は `GameState.exp_required(level)` だけで決まる（現在 `100 × level`）。

| autoload | 役割 |
|---|---|
| `EventBus` | グローバルシグナル（トースト・ログ・フラグ変更・モーダル UI） |
| `GameState` | 名前・レベル・EXP・ゴールド・フラグ、セーブとロード |
| `SceneRouter` | エリアの切り替え（フェード付き） |
| `AgentBridge` | タスクの実行、イベント、割り込み、キャンセル |
| `QuestManager` | クエストの読み込み・受注・進行・報酬 |

### エージェントプロトコル

ゲームとエージェントは、1行に JSON オブジェクト1つ（JSON Lines）でやり取りする。詳細は [docs/agent-protocol.md](docs/agent-protocol.md)。

```json
{"type":"progress","task_id":"t1","pct":42,"step":"実装"}
{"type":"say","task_id":"t1","text":"カタカタ…いま実装してるところ！"}
{"type":"interrupt","task_id":"t1","text":"テストも書いてね"}
{"type":"result","task_id":"t1","status":"success","summary":"終わったよ！"}
```

## ワールドとヒロイン（フェーズ2-5）

町から先に、森・池・滝・雪山の4エリアがある。エリア同士は出口でつながっていて、プレイヤーも NPC も同じ道を通る。

```text
自宅の中 ⇔ 自宅周辺 ⇔ 町 ⇔ 森 ⇔ 池 ⇔ 滝 ⇔ 雪山
                       └──────⇔ 池（町から直接）
```

辺ごとの出口名・到着スポーン・画面外での移動秒数は `data/area_graph.json`。`tests/test_world.gd` が、グラフの各辺に対応する出口がシーンにあり、行き先が合っていることを確かめる。

### ヒロイン4人

| 名前 | 印象 | 目印 | 巡回するエリア | 作業場 |
|---|---|---|---|---|
| Claude | お嬢様 | 大きなリボン・日傘・フリル | 町・池 | 町 |
| Codex | レディ | 眼鏡・手帳・鉛筆 | 滝・雪山 | 滝 |
| Gemini | お姉さん | ツインテール・星のピン・星のペンダント | 池・雪山 | 池 |
| Pi | 妹 | ぽんぽん髪・リュック・πのバッジ（小柄） | 森・自宅周辺 | 森 |

見た目はプリミティブの組み立てで、実在のロゴは使っていない。初めて話すと「友達になった」と出て、`met` が立つ。

### NpcDirector：論理層と表示層

- **論理層 `NpcDirector`（autoload）**：全ヒロインの居場所・状態を、表示されていないエリアも含めて時間で進める。モードは ROAM / TRAVEL / TO_PLAYER / TO_WORKSHOP / WORK / TALK / ASK / DELIVER。画面外の移動は経路と到着時刻（秒）で進み、時刻どおりに着く。状態は `GameState.npcs` に保存される（セーブ v4）。
- **表示層 `HeroineActor`**：いまのエリアにいるヒロインだけが出る。出口へ歩いて消え、入ってきたのと同じ出口側から現れる。壁沿いの回避は側方のプローブによるステアリングで、ナビメッシュは焼いていない。
- **TO_PLAYER**：プレイヤーのいるエリアへ向かい、プレイヤーが別のエリアへ移ったり帰還の巻物で瞬間移動したりすると、行き先を引き直して追う。
- **話しかけ（`InteractionQueue`）**：同時に会話できるのは1人。質問（ask）が納品（deliver）より先で、プレイヤーが会話やメニューの最中なら近くで待つ。

Hub のタスクとはまだつながっていない。差し込み口は `NpcDirector.set_task(heroine_id, {state, answered, received})`（`state` は `running` / `verifying` / `waiting_input` / `awaiting_review` など）。`desired()` は設計書 `docs/design/agent-workflow.md` §2.4 の表どおり。テストは偽のタスク状態を入れて動かす。

ヒロインは、チュートリアルを終えてから動き始める。テストランナーは既定でディレクターを止めていて、`test_world.gd` が必要なときだけ有効にし、`NpcDirector.advance(dt)` で時計を手で進める。

## クエストの仕組み（フェーズ2-6）

掲示板に並ぶのは3タイプだけ（定義は `data/quests.json` のテンプレート）。全タイプ合わせて同時に10件まで受けられ、10件のときは理由を出して受注を断る。受注しても掲示板は開いたままで、続けて受けられる。

| タイプ | 内容 | 報酬 |
|---|---|---|
| 捜索 | まだ会っていないヒロイン1人につき1件。巡回エリアがヒントに出る。会って話すと達成（`NpcDirector.heroine_met`） | 10 EXP / 10 G |
| 開発の委託 | 何度でも受けられる。受けると「枠」ができ、依頼の巻物をヒロインに渡すと結びつく（下の「開発の委託の流れ」） | 100 + 消費トークン÷1000（切り捨て）EXP / 100 G |
| 流れ星 | 同時に1件。受けている間、屋外のエリアを移るたびに確率 `chance`（既定 0.2）で移動先に星が落ちる。E で拾うと達成。エリアを出ると星は消える | 1000 EXP / 1000 G |

- 委託の報酬の式は `QuestManager.commission_rewards(tokens)` の1か所だけ。後のタスクが使う入口は `find_open_commission` / `bind_commission(task_id, heroine_id)` / `complete_commission(task_id, tokens)` / `append_log` / `set_log`。
- 破棄はクエスト画面（J）の「進行中」から、確認のうえで行う。巻物と結びついた委託は `AgentBridge.cancel_commission(task_id)` を呼ぶ（Hub へは `cancel` を送る。担当は歩き回りに戻る）。
- 進行中と履歴（既定で新しい100件）はセーブ v5 に保存する。v4 以前のセーブは空の状態で読み込む。
- 委託の詳細には対話ログ（時刻・話者・種類・本文）を出す。中身は Hub の `history` から取る全文。セーブには上限つきの写し（先頭＋最新の計100件、1件400文字まで。`Commission.SAVE_LOG_*`）だけを残し、全文はメモリにだけ置く。
- フェーズ1の掲示板クエスト（街灯など）と Hub 設定のクエストは掲示板から外した。タスク連動の仕組みはテストのために残してあり、`tests/fixtures/legacy_quests.json` を `QuestManager.load_fixtures()` で読み込んで使う。ソラとコハクは町の住人として待機のセリフだけを持つ。

## 開発の委託の流れ（フェーズ2-7）

Hub v3 につないだときの、クエストタイプ2（開発の委託）の遊び方。状態の持ち主は `autoload/commission.gd`、画面は `scenes/ui/commission_ui.gd`。

1. 掲示板で「開発の委託」を受け、依頼の巻物を書く（所持品の「依頼の巻物（白紙）」）。
2. ヒロインに話しかけると「依頼の巻物を渡す」画面が開く。巻物と、Hub の `[projects]` に登録されたプロジェクトを選び、担当エージェントを確かめて渡す。最初の確認（approval）にもその場で答える。Hub に未接続・枠なし・ヒロインが別の依頼中などのときは、理由をヒロインのセリフで返す。
3. 彼女は工房へ行って作業する。権限の確認や聞き返しがあると、本人が聞きに来る（選択肢・自由記述・両方で答える。「あとで」も可）。ゲームを再起動しても、質問が残っていればまた聞きに来る。
4. 終わると完成した巻物を手渡しに来る。レビュー画面に要約・ブランチ・worktree・変更の概要・受け入れ結果・消費トークン（pi は数が出ないので「不明」）・何回目かが出る。閉じても所持品の完成した巻物から開き直せる。
5. 承認すると報酬（100 + 消費トークン÷1000 EXP、100 G。task_id ごとに1回）。差し戻すと修正点を書いて返し、彼女は工房へ戻る。
6. クエスト画面（J）の詳細に対話ログの全文が出る。進行中の委託を破棄すると Hub へ `cancel` を送る。

HUD には委託の状態（作業中・質問あり・納品待ち・レビュー待ち）と担当が出る。

### pi で本物の委託を試す（自分の PC で）

ここまでの確認はモック（`hub/tools/run_with_hub.py`）で行っている。本物の pi（pi-acp）での確認は、自分の PC で次のように行う。

1. `hub.toml`（`hub\hub.example.toml` をコピーして `%APPDATA%\hoshikuzu\hub\hub.toml` に置く）に、作業させるリポジトリ（コミットが1つ以上ある git）と、パイの担当を書く：

   ```toml
   [projects.mine]
   path = "C:/path/to/your/repo"
   name = "自分のリポジトリ"
   # acceptance = "npm test"   # 任意

   [heroines.pi]
   agent = "pi"                # [agents.pi]（pi-acp）が書かれていること
   ```
2. Hub を起動し（`cd hub; uv run hoshikuzu-hub`）、ゲームを起動する。HUD が「Hub：接続中」になる。
3. 掲示板で「開発の委託」を受け、巻物を書いて、パイに渡す（プロジェクトに `mine` を選ぶ）。
4. 質問・納品・レビューを上の流れで試す。pi は token の数を返さないので、レビュー画面の消費トークンは「不明」（報酬は 100 EXP / 100 G）。

成果は対象リポジトリの worktree のブランチに残る。Hub は merge も push もしない。

## ディレクトリ構成

```text
project.godot            プロジェクト設定（autoload・入力・既定テーマ）
assets/fonts/            M PLUS Rounded 1c（Regular / Bold）と OFL.txt
assets/theme/            既定テーマ（同梱フォントを指定）
autoload/                EventBus / GameState / SceneRouter / HubClient / AgentBridge / QuestManager / Items / NpcDirector
autoload/area_graph.gd   エリアグラフ（経路探索）　autoload/interaction_queue.gd  ヒロインからの話しかけの順番
autoload/agent_backends/ agent_backend.gd（共通インターフェース）/ mock_backend.gd / process_backend.gd
data/quests.json         掲示板のクエストのテンプレート（捜索・開発の委託・流れ星、同時件数、流れ星の確率）
data/agents.json         エージェント定義（backend: "mock" | "process" | "hub"）
data/items.json          道具の定義と道具屋の品ぞろえ
data/area_graph.json     エリア間の辺（出口名・到着スポーン・画面外の移動秒数）とぶらぶら歩く範囲
data/heroines.json       ヒロイン4人の見た目・巡回エリア・作業場・セリフ
scenes/main.tscn         エリアのコンテナ＋プレイヤー＋UI
scenes/areas/            home_interior / home_exterior / town / forest / pond / waterfall / snow_mountain
scenes/characters/       player / black_cat / worker_npc / shopkeeper / heroine_actor（見た目は chibi_builder.gd で組み立て）
scenes/effects/          shooting_star（流れ星）
scenes/ui/               hud / dialogue_box / name_input / quest_board / quest_log / chat_input / approval_dialog / shop_ui / inventory_ui / scroll_writer
tools/mock_agent.py      プロトコルを話すモックエージェント
tools/check.sh           受け入れゲート
tests/fixtures/          タスク連動の従来クエスト（legacy_quests.json）
tests/                   ヘッドレステスト（ランナーは tests/run_tests.tscn）
docs/agent-protocol.md   イベントプロトコルの仕様
```

スクリプトは対応するシーンの隣に置いている。地形と見た目はスクリプトの中でプリミティブから組み立てているので、glb モデルへ差し替えるときは各キャラクターの `Visual` と各エリアの `_build()` を置き換える。

## テスト

```bash
GODOT=/path/to/godot bash tools/check.sh
```

画面のない環境でも動く。次のどれか1つでも失敗すれば exit 1 になる。

1. `tools/mock_agent.py` の構文とプロトコル出力（割り込みへの返答を含む）
2. ヘッドレスでのインポート
3. 全 `.gd` / `.tscn` の読み込み（`--import` は参照されていないスクリプトのパースエラーを報告しないため）
4. ヘッドレステスト：レベルアップ、セーブ／ロード、名前のバリデーション、外部プロセスでのタスク実行・割り込み・キャンセル・異常終了、入力を模擬して階段を降りる物理テスト、`main.tscn` から最初の起動でクエスト完了まで進める通しテスト、自宅の机・道具屋・所持品・巻物（書く／帰還）・目覚めの演出・セーブ v1/v2 からの移行（`tests/test_items.gd`）
   さらに `tests/test_world.gd`：経路探索、画面外の移動が時刻どおりに着くこと、ヒロインの出入り、TO_PLAYER の追跡（エリア移動・帰還の巻物）、話しかけの順番、`desired()` の表、保存と読み込み、出会い、物理込みで歩いてきて話しかける動き、全エリアの行き来
   さらに `tests/test_quests.gd`：10件の上限と拒否、破棄と委託の取り消し、捜索（受注→会う→報酬）、委託の枠と報酬の式（トークンの端数）、対話ログ、履歴の保存と上限、v4 からの移行、流れ星（乱数固定での再現・拾う・エリアを出ると消える・同時に1個）、クエスト画面、捜索と流れ星の通し
6. `main.tscn` を 600 フレーム動かすスモークテスト

Godot はスクリプトエラーがあっても exit 0 で終わることがあるため、`check.sh` は各ステップの出力も検査する。テストを1つだけ動かすには：

```bash
godot --headless --path . res://tests/run_tests.tscn -- --only=test_e2e
```

## ロードマップ

| フェーズ | 内容 | 状態 |
|---|---|---|
| 1 | 自宅 → 黒猫で名前入力 → 町 → 掲示板 → モックタスク → 報酬、共通プロトコル | ✅ プロトタイプ |
| 2 | Agent Hub（ローカルのサイドカー）、実際の AI CLI のアダプタ（claude-code から）、git worktree での隔離と承認、タスクの永続化、ショップと所持品 | 予定 |
| 3 | LLM による NPC の人格対話、NPC 同士の会話への割り込み、ヒロイン NPC と好感度・プレゼント、複数 NPC の共同作業 | 予定 |
| 4 | 森・池・滝・雪山のバイオーム、glb モデルとトゥーンシェーダー、サウンド | 予定 |

## 既知の制限

- 流れ星の演出（尾を引いて落ちる・着地の光・クエスト画面と掲示板の配置）は、ヘッドレスのテストでしか確認していない。
- 開発の委託は枠を作るところまで。巻物を渡す処理、トークン数の取得、Hub の取り消し、対話ログの中身は後のフェーズ。
- ヒロインの歩きは、ナビメッシュではなく壁への当たりを避けるステアリング。入り組んだ地形では詰まって、数秒後に目的地へ飛ぶことがある。4エリア・ヒロインの見た目は表示環境で未確認（ヘッドレスのテストのみ）。
- 見た目（キャラクターの造形・UI の配置・フォントの表示・カメラ）は表示環境でまだ確認していない。
- 日本語 IME での名前入力は、Godot の `LineEdit` 標準の対応に任せており、実機では未確認。
- エクスポートしたビルドでは `res://tools/mock_agent.py` を起動できないため、外部プロセスのクエストは失敗扱いになる。エディタまたはプロジェクトのフォルダから起動して遊ぶ（フェーズ2の Agent Hub で解消予定）。
- `python3` コマンドが無い環境（Windows など）では、クエストはエンジン内のモックで代用される。

## ライセンス・クレジット

- コードのライセンスは未定。
- フォント：[M PLUS Rounded 1c](https://fonts.google.com/specimen/M+PLUS+Rounded+1c) — SIL Open Font License 1.1（[`assets/fonts/OFL.txt`](assets/fonts/OFL.txt)）。
- 登場を予定しているヒロイン NPC の名前（Claude / Gemini / GPT）は、それぞれの権利者の商標です。本プロジェクトは各社と関係のない非公式の個人プロジェクトです。

## Agent Hub（フェーズ2）

`hub/` は、ゲームの横で動くローカルの **Agent Hub**（Python のサイドカー）。ゲームと WebSocket（プロトコル v2、
[docs/agent-protocol.md](docs/agent-protocol.md)）で話し、実際の AI CLI（まず claude-code）を
**承認を得てから・タスクごとの git worktree の中で**動かす。`hub/.gdignore` があるので Godot は読まない。

### 起動

必要なもの：Python 3.11 以上と [uv](https://docs.astral.sh/uv/)。依存は `websockets` だけ。

````tabs
### Windows（PowerShell）
```powershell
cd hub
uv run hoshikuzu-hub                      # データは %APPDATA%\hoshikuzu\hub
uv run hoshikuzu-hub --data-dir D:\hzhub  # 場所を変える（環境変数 HOSHIKUZU_HUB_DIR でも可）
```
### Linux / macOS
```bash
cd hub
uv run hoshikuzu-hub                      # データは $XDG_DATA_HOME/hoshikuzu/hub（無ければ ~/.local/share/hoshikuzu/hub）
uv run hoshikuzu-hub --data-dir /tmp/hzhub --port 8765
```
````

止めるときは Ctrl+C（Windows は Ctrl+Break も可）。実行中の CLI はプロセスツリーごと止まり、そのタスクは失敗になる。

### 設定

データディレクトリの中身：`hub.toml`（設定）、`token`（接続トークン）、`hub.sqlite3`（タスク）、
`logs/hub.log`・`logs/<task_id>.jsonl`（CLI の生出力）、`worktrees/`（`worktree_root` で変更可）。
全項目の説明とサンプルのクエストは [`hub/hub.example.toml`](hub/hub.example.toml)。コピーして `hub.toml` にする。

- 独自のゲートウェイ（`~/.claude/settings.json` の `ANTHROPIC_BASE_URL`）を使っている場合、claude の既定のモデル名が
  通らないことがある。`[agents.claude] model` にゲートウェイが受け付ける名前を書く。
- 実際の CLI を使うクエストは `hub.toml` に書いたものだけ（対象リポジトリ `project`、`base`、`prompt`、`acceptance`）。

### セキュリティ

- 既定で `127.0.0.1` だけで待ち受ける。
- `Origin` ヘッダのある接続（ブラウザの Web ページ）はハンドシェイクで拒否する（Godot の WebSocketPeer は Origin を送らない）。
- 接続後5秒以内に、`token` ファイルの値を入れた `hello` が無ければ切断する。トークンは初回起動時に作られ、
  POSIX は 0600、Windows は icacls で本人だけが読めるようにする。ログには出さない。
- Hub は merge・push・ブランチ削除をせず、対象プロジェクトのメインのチェックアウトに触れない。

### 承認の流れ

1. ゲームが `submit` を送る。
2. Hub が `approval_request` を返す。中身はエージェント、対象リポジトリ、base、作るブランチ `hoshikuzu/<task_id>`、worktree の場所、プロンプト、権限モード、許可するツール、受け入れコマンド。
3. ゲーム（プレイヤー）が `approve` を送る。
   - `allow`：ここで初めて worktree を作って CLI を起動する。
   - `deny`：「却下されました」で失敗として終わる。
4. CLI が正常に終わり、受け入れコマンドも exit 0 なら success。summary にブランチ名と `git diff --stat` が入る。
5. ゲームが報酬を付与して `ack` を送る。それまでは、再接続のたびに `snapshot` で結果が届く。

### 試す・テスト

```bash
cd hub
uv run pytest -q                                    # Hub のテスト（偽の CLI で動く。実際の claude は使わない）
python tools/make_try_env.py "<一時ディレクトリ>"     # 使い捨てリポジトリと一時設定を作る
uv run hoshikuzu-hub --data-dir "<一時ディレクトリ>/data"
uv run python tools/try_client.py --data-dir "<一時ディレクトリ>/data" --port 18765 --quest try_hello --approve allow
```

### ゲームから本物の依頼を受ける（Windows）

Hub が無くてもゲームはそのまま遊べる（組み込みのモックのクエスト）。Hub につなぐと、Hub 側で定義した依頼が
掲示板に【本物の依頼】として混ざる。ゲームを遊ぶ PC（Windows）での手順：

1. **Hub の設定を作る。** `hub\hub.example.toml` を `%APPDATA%\hoshikuzu\hub\hub.toml` にコピーして編集する
   （フォルダが無ければ作る）。自分のリポジトリの `project`、`base`、`prompt`、`acceptance` を書いたクエストを足す。
   動作確認だけなら、最初から入っている `mock_demo`（Hub 内のモック、承認なし）でよい。
   `claude` が独自のゲートウェイ経由なら、`[agents.claude] model` に通るモデル名を書く。
2. **Hub を起動する**（PowerShell。ゲームを遊ぶあいだ開いたままにする）。

   ```powershell
   cd hub
   uv run hoshikuzu-hub
   ```

   初回に `%APPDATA%\hoshikuzu\hub\token` ができる。`ws://127.0.0.1:8765` で待ち受ける。
3. **ゲームを起動する。** 左上の HUD に「Hub：接続中」と出る。「未接続」なら Hub が動いていない、
   「認証失敗」なら token が違う（下の設定を参照）。
4. **掲示板を開く。** 町の公共掲示板を調べると、Hub のクエストに【本物の依頼】の印と、担当エージェント・対象プロジェクトの行が付く。
   Hub に未接続のあいだは、理由つきで受注できない表示になる。
5. **受注する。** 黒猫の「黒猫からの確認」が出る。エージェント・プロジェクト・ブランチと worktree・プロンプト・
   権限モード・許可するツール・受け入れコマンドを確かめて **許可する** か **却下する**。
   許可するまで何も起動しない（担当の NPC も「確認待ち…」で待つ）。
6. **作業を見る。** 許可すると担当の NPC が作業机へ行き、吹き出しに最新の発話と進捗が出る。T で話しかけると割り込める
   （claude には次のターンとして渡る）。
7. **結果。** CLI が正常に終わり、受け入れコマンドも通れば成功で、報酬が入る。成果は対象リポジトリの
   `hoshikuzu/<task_id>` ブランチの worktree に残る（Hub は merge も push もしない。確認してから自分で取り込む）。

- **Hub を落としてもゲームを閉じても作業は続く。** つなぎ直すと状態が戻り（正は Hub）、終わっていた依頼の報酬が入る。
  報酬は依頼（task_id）ごとに1回だけ。付与した task_id はセーブ（`schema_version` 2、`rewarded_tasks`）に残る。
- **アドレスと token の場所を変える**：起動引数 `-- --hub-url=ws://127.0.0.1:9000 --hub-token-file=D:/hzhub/token`、
  または `user://hub.cfg`（Godot の `ユーザーデータ` フォルダ。Windows は `%APPDATA%\Godot\app_userdata\星屑夢境\hub.cfg`）：

  ```ini
  [hub]
  url="ws://127.0.0.1:8765"
  token_file="C:/Users/あなた/AppData/Roaming/hoshikuzu/hub/token"
  ```
- Hub を使わないときは `-- --no-hub`。切れたときは 1 秒から最大 15 秒の間隔で再接続する（ゲームは止まらない）。
- セキュリティ：Hub への接続は `127.0.0.1` だけ。token はログにもトーストにも出さない。

## 見た目（パステル・ファンタジー調）

`scenes/effects/visual_atmosphere_setup.gd` が、起動時に `scenes/main.gd` の `_ready` から一括で当てます（autoload ではありません）。

| 項目 | 内容 |
| --- | --- |
| 環境 | Filmic トーンマップ（white 3.0）、淡い空色〜クリームピンクの空、空由来のアンビエント（sky contribution 0.7） |
| ポスト | Glow（intensity 0.4 / bloom 0.15）、地平線になじむ淡い Fog |
| 光 | Sun `#FFF6E5`、影のぼかし 2.5 |
| カメラ | `CameraAttributesPractical`。プレイヤーとの距離に焦点を合わせ、手前と奥だけを軽くぼかす |
| 星屑 | プレイヤーの子に `GPUParticles3D`（淡い金色→水色、`Stardust`） |
| トゥーン | `shaders/cute_toon.gdshader`。`ChibiBuilder.mat()` が ShaderMaterial で配る。サングラスのレンズだけ艶を残す |

エリアごとの上書きは `PRESETS`（室内は霧を薄く、雪山は露出を下げて白飛びを避ける）です。

### Godot エディタで試す・調整する

1. プロジェクトを開き、`scenes/main.tscn` を実行（F5）する。セットアップは実行時にコードで当たるので、シーン側の変更は要りません。
2. 色や強さは `visual_atmosphere_setup.gd` の `apply_environment` / `apply_sun` / `make_stardust`、`BASE` / `PRESETS` を編集する。
3. トゥーンの影の柔らかさ・リムの色は、`cute_toon.gdshader` のユニフォーム（`ramp_softness`、`rim_color`、`rim_strength` など）を既定値で変えるか、`ChibiBuilder.mat()` で `set_shader_parameter` する。
4. テクスチャを貼るときは、マテリアルの `albedo_texture` に画像を入れる。
5. Glow が弱いときは `glow_hdr_threshold`（既定 0.9）を下げる。

> シェーダーと見た目は、サーバー（ヘッドレス・ダミーレンダラー）では描画もコンパイルも確かめていません。初回はエディタの「シェーダー」エラー表示と見た目を確認してください。
