# 星屑夢境（Hoshikuzu no Mukyō）

掲示板でクエストを受けると、町の住人――自律型 AI エージェント――が本当に仕事をしてくれる 3D RPG。

*A 3D RPG built with Godot 4 where every NPC is an autonomous AI agent, and accepting a quest triggers real AI coding tasks.*

![Godot 4.8](https://img.shields.io/badge/Godot-4.8-478CBF?logo=godotengine&logoColor=white)
![GDScript](https://img.shields.io/badge/GDScript-✓-355570)
![Status](https://img.shields.io/badge/status-prototype%20(phase%201)-orange)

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

## ディレクトリ構成

```text
project.godot            プロジェクト設定（autoload・入力・既定テーマ）
assets/fonts/            M PLUS Rounded 1c（Regular / Bold）と OFL.txt
assets/theme/            既定テーマ（同梱フォントを指定）
autoload/                EventBus / GameState / SceneRouter / AgentBridge / QuestManager
autoload/agent_backends/ agent_backend.gd（共通インターフェース）/ mock_backend.gd / process_backend.gd
data/quests.json         クエスト定義（担当 NPC・エージェント・報酬・ステップ）
data/agents.json         エージェント定義（backend: "mock" | "process"）
scenes/main.tscn         エリアのコンテナ＋プレイヤー＋UI
scenes/areas/            home_interior / home_exterior / town
scenes/characters/       player / black_cat / worker_npc（見た目は chibi_builder.gd で組み立て）
scenes/ui/               hud / dialogue_box / name_input / quest_board / chat_input
tools/mock_agent.py      プロトコルを話すモックエージェント
tools/check.sh           受け入れゲート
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
4. ヘッドレステスト：レベルアップ、セーブ／ロード、名前のバリデーション、外部プロセスでのタスク実行・割り込み・キャンセル・異常終了、入力を模擬して階段を降りる物理テスト、`main.tscn` から最初の起動でクエスト完了まで進める通しテスト
5. `main.tscn` を 600 フレーム動かすスモークテスト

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

- 見た目（キャラクターの造形・UI の配置・フォントの表示・カメラ）は表示環境でまだ確認していない。
- 日本語 IME での名前入力は、Godot の `LineEdit` 標準の対応に任せており、実機では未確認。
- エクスポートしたビルドでは `res://tools/mock_agent.py` を起動できないため、外部プロセスのクエストは失敗扱いになる。エディタまたはプロジェクトのフォルダから起動して遊ぶ（フェーズ2の Agent Hub で解消予定）。
- `python3` コマンドが無い環境（Windows など）では、クエストはエンジン内のモックで代用される。

## ライセンス・クレジット

- コードのライセンスは未定。
- フォント：[M PLUS Rounded 1c](https://fonts.google.com/specimen/M+PLUS+Rounded+1c) — SIL Open Font License 1.1（[`assets/fonts/OFL.txt`](assets/fonts/OFL.txt)）。
- 登場を予定しているヒロイン NPC の名前（Claude / Gemini / GPT）は、それぞれの権利者の商標です。本プロジェクトは各社と関係のない非公式の個人プロジェクトです。
