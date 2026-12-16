# 星屑夢境 Web 版（`prototype/web`）

Three.js + TypeScript + Vite で作り直している『星屑夢境』のブラウザ版。Godot 版（`prototype/phase2`）からの移植で、2026-12-15 から新しい機能はこちらにだけ足す。

- 7 つのエリア（家の中・家の前庭・町・森・池・滝・雪山）を歩き、エリアの出口で暗転して移る。
- 主人公と黒猫、AI 娘のヒロイン 4 人（Claude・Codex・Gemini・Pi）は、モデルファイルを使わずコードで組み立てている。
- ゲームの中身（セーブ・お店・掲示板クエスト・NPC の行動・Agent Hub への委託）は `src/core/` にあり、three.js に依存しない。テストは vitest。

![主人公と4人のヒロイン](shots/heroines-all.png)

> [!NOTE]
> 試作です。動作確認はヘッドレス Chrome（ソフトウェア描画）でのスクリーンショットが中心で、実際の GPU でのフレームレートはまだ測っていない。

## 使い方

必要なもの：Node.js（開発は v26 で確認）。`npm test` には加えて [uv](https://docs.astral.sh/uv/) と git が要る。

```bash
cd web
npm install
npm run dev      # http://127.0.0.1:5173/
npm run build    # 型検査（tsc --noEmit）+ 本番ビルド
npm test         # vitest（本物の Agent Hub を一時起動する）
npm run preview  # ビルド結果を http://127.0.0.1:4173/ で確認
```

## 操作

| 操作 | キー・マウス |
|---|---|
| 歩く | WASD / 矢印キー |
| 調べる・話す | E |
| カメラを回す | Q / R、または左・右ドラッグ |
| 寄る・引く | マウスホイール |
| 持ち物 | I（HUD のボタンでも） |
| 画面を閉じる | Esc |
| 決定 | Enter / Space |

セーブは自動（localStorage の `hoshikuzu.save`）。最初からやり直すときは、ブラウザの開発者ツールでこのキーを消す。

## 遊びの流れ

1. 家の 2 階で目を覚まし、2 階の机で 100G、1 階の台所の机で白紙の巻物 2 枚を受け取って前庭に出る。
2. サングラスの黒猫に名前を伝える。以後、黒猫は主人公の左肩に乗る。
3. 町の道具屋で巻物を買い、掲示板でクエストを受ける。
4. ヒロインはエリアの間を歩いて回る（チュートリアルのあとに現れる）。依頼の巻物を渡すと、Agent Hub を通して AI CLI に本物の開発を頼める（下の「Hub と開発の委託」）。
5. 流れ星を拾う、帰還の巻物で家に戻る、などの小さな遊びもある。

## キャラクター

設定画は `../docs/design/ref/heroine-cat-sheet.jpg`。ヒロインの見た目は `src/core/data/heroines.json` の `look`（`design` で作り方を選ぶ）と、`src/characters.ts` の組み立てで決まる。台詞も同じ JSON の `intro` / `lines`。

| キャラ | 見た目 | 口調 |
|---|---|---|
| 主人公 | 白いつば広帽子とリボン、栗色の長いウェーブ髪、白いワンピース、白いサンダル | — |
| 黒猫 | 小さな黒猫、サングラス。名前を登録すると左肩に乗る | — |
| Claude | 銅オレンジのストレートロング、琥珀の目、黒ボディス＋アイボリーのドレス、太陽の髪飾り、本 | 落ち着いたお嬢さま |
| Codex | 白い竜娘：銀白の長い髪、薄紫の目、角・翼・鱗のしっぽ、結び目の紋章 | 上品で長生きの先輩 |
| Gemini | 星の猫娘：青→紫→ピンクのグラデ髪、猫耳としっぽ、ピンクと金のオッドアイ、四方向の星 | 人なつっこい甘えん坊 |
| Pi | 銀のショートボブ＋オレンジの毛束、π のヘアピン、黒×オレンジのジャケット、ノート PC | 頼れるエンジニアのお姉さん |

ヒロイン 3 人と Pi は、ネットで定番になっている各 AI の擬人化の特徴を取り入れたもの。どれも元の絵は写さず、リポジトリにも入れていない。

`shots/` に各キャラの画像（`heroine-*.png`、主人公は `sheet-*.png`）と直す前／後の比較（`before-after-*.png`）がある。

### 古い案と VRoid（VRM）

- 主人公の顔と猫は、既定が設定画どおりの `s`。古い案は URL の `?face=a|b|c` と `?cat=a|b|c` で見られる。
- VRoid Studio で書き出した VRM も読める。`web/public/models/heroine.vrm` に置いて `?vrm=/models/heroine.vrm` を開く（`src/vrm.ts`）。

## ファイル構成

```text
web/
├─ src/
│  ├─ main.ts          シーン・カメラ・入力・エリア移動・開発用フック
│  ├─ characters.ts    主人公・黒猫・ヒロインの組み立て
│  ├─ faces.ts         顔のテクスチャ（目・口）
│  ├─ npcActors.ts     NPC の表示と移動（core の NpcDirector に従う）
│  ├─ areas/           7 エリア（home.ts / town.ts / nature.ts）と共通部品 kit.ts
│  ├─ world.ts, sky.ts, toon.ts, post.ts, noise.ts   地形・空・トゥーン材質・後処理
│  ├─ ui/              HUD と各画面（掲示板・お店・会話・質問・レビュー・Hub 設定）
│  ├─ vrm.ts           VRM の読み込み
│  └─ core/            ゲームの中身（three.js に依存しない）＋ data/*.json
├─ shots/              開発用スクリーンショット
└─ ASSETS.md           素材とライセンス
```

## core（ゲームの中身）

`src/core/` は three.js に依存しない TypeScript。描画側は状態を読み、`events` を購読して画面を更新する。テストは `npm test`（時計・乱数・ストレージを差し込んで決定的に動かす）。

```ts
import { createCore } from "./core";
const core = createCore();          // localStorage を使う。テストでは { storage, clock, seed } を渡す
core.state.load() || core.state.newGame();
```

- `core.state`（`GameState`）：プレイヤー名・レベル・EXP・ゴールド・フラグ・所持品・巻物・NPC・クエストを持つ。`save()` / `load()` / `newGame()`。保存先は localStorage の `hoshikuzu.save`（版 `schema_version`）。壊れたデータは丸めて読む。
- `core.items`（`Items`）：`buy(id)`、`writeRequestScroll(本文)`、`useReturnScroll(env, teleport)`（移動できなかったときは巻物を返す）、`entries()`。
- `core.quests`（`QuestManager`）：`getOffers()` / `acceptOffer(offerId)` / `abandon(id)`、`getActiveQuests()` / `getHistory()`、流れ星 `onAreaChanged` / `getStar` / `collectStar`、委託の入口 `findOpenCommission` / `bindCommission` / `completeCommission`、ログ `appendLog` / `getLog`。
- `core.npc`（`NpcDirector`）：毎フレーム `advance(dt)`、エリア出入りは `setPlayerArea` / `onAreaLeaving` / `onTeleported`、`talk(id)` → `endTalk(id)`。`events` の `actorSpawned` / `actorDespawned` / `goalChanged` に従ってアクターを動かし、着いたら `reachedExit` / `reachedPoint` を返す。
- `core.house`（`HouseFlow`）：目覚め・2 つの机・黒猫の名前登録・道具屋の初対面（すべてフラグ）。
- `core.graph`（`AreaGraph`）：エリアの経路と所要秒数。
- 通知は `core.bus`（`toast` / `log` / `flagChanged`）と各クラスの `events.on(名前, 関数)`（戻り値の関数で購読解除）。

### Hub と開発の委託（`core.hub` / `core.commission`）

Agent Hub（`hub/`、Python）とは WebSocket（プロトコル v3）で話す。`core.hub`（`HubClient`）が接続・認証・自動再接続（1 → 15 秒の指数バックオフ）を持ち、`core.commission`（`Commission`）が「巻物を渡す → 最初の確認 → 作業 → 質問 → 納品 → 承認／差し戻し → 報酬（task_id ごとに1回）→ ack」を持つ。

**token と接続先**：ブラウザは Hub の token ファイルを読めない。設定画面で **一度だけ貼り付ける**。`HubSettings.update(url, token, enabled)` が localStorage の `hoshikuzu.hub`（セーブとは別のキー）に保存し、`applyTo(core.hub)` で反映する。localStorage はオリジン（`http://127.0.0.1:5173` など）ごとに分かれ、他のサイトからは読めない。token は画面・ログ・toast に出さない（`HubClient` は読み出し口を持たず、`hasToken()` だけ）。

**Origin**：Hub は Origin ヘッダのあるハンドシェイクを、`hub.toml` の `allowed_origins` に無ければ拒否する（HTTP 403、`hub/tests/test_auth.py`）。ブラウザは必ず Origin を送るので、Web 版を動かすオリジンを書く：

```toml
allowed_origins = ["http://127.0.0.1:5173", "http://localhost:5173"]
```

token が本当の関門で、Origin の許可は「このページから接続してよい」という追加の絞り込み。`localhost` 系だけを許可する。

**テスト**：`npm test` は本物の Hub（mock アダプタ）を使う。`src/core/hubtest/globalSetup.ts` が `uv run python tools/run_with_hub.py` で一時 Hub を起動する（uv と git が要る。`$HOME/.local/bin` を PATH に足す）。`src/core/commission.test.ts` が mock_story の流れ（権限の確認 → 聞き返し → 納品 → 差し戻し → 再納品 → 承認）と、ack なしで再接続しても報酬は1回、再起動で質問が戻る、破棄で cancel、渡す途中で画面を閉じたら確認を拒否して巻物を残す、を確かめる。終わりに出る「something prevents 2 Vite servers from exiting」は害がない。

**renderer が使う API**

```ts
core.hub.configure(url, token); core.hub.start();       // stop() / reconnect()
core.hub.state; core.hub.stateText(); core.hub.statusText();   // DISABLED / DISCONNECTED / CONNECTING / AUTHENTICATING / CONNECTED / AUTH_FAILED
core.hub.projects; core.hub.heroines; core.hub.limits;   // welcome の内容

core.commission.handoverReason(heroineId);                // "" なら渡せる。理由は画面にそのまま出せる日本語
const r = await core.commission.submit(scrollId, heroineId, projectId, () => dialogIsOpen);
// r.ok → r.taskId / r.question（最初の確認）。画面が閉じていたら自動で拒否して { ok:false, cancelled:true }
await core.commission.decideStart(taskId, allow);         // 許可で巻物を消費し委託と結びつく。拒否は巻物を残す
core.commission.answerReason(taskId, optionId, text); core.commission.answer(taskId, optionId, text);
core.commission.receiveResult(taskId);                    // 納品を受け取り「完成した巻物」を持ち物へ
core.commission.review(taskId, "approve" | "revise", text);
core.commission.tasks / taskOf(heroineId) / stateText(taskId) / displayLog(questId) / requestHistory(taskId)
core.commission.attachUi();                               // 会話の画面を持つなら。以後 events "conversation" を待つ
```

`events`：`changed`、`finished(taskId, status, summary)`、`logChanged(questId)`、`conversation(heroineId, taskId, "ask" | "deliver")`（`attachUi` 済みのとき。画面を出し、終わったら `core.npc.finishInteraction(heroineId)`）。`attachUi` していなければ、納品は自動で受け取って会話を終える。

**画面の状態**（`CommissionTask.state` と `stateText`）

| state | stateText | 画面 |
|---|---|---|
| running / verifying | 作業中 | 進捗（`step`） |
| waiting_input（未回答） | 質問あり | `question`：選択肢・自由記述（`allow_text`）・あとで |
| waiting_input（回答済み） | 作業中 | |
| awaiting_review（未受取） | 納品待ち | ヒロインが納品に来る |
| awaiting_review（受取済み／承認送信済み） | レビュー待ち | `ready`：要約・branch・diff_stat・acceptance・トークン（`tokensText`）。承認／差し戻し |

「あとで」は答えずに閉じるだけ（質問は残り、再起動しても戻る）。

### 実機で pi を試す手順（自分の PC で）

1. Hub を用意する：`hub/hub.example.toml` を `hub.toml` にコピーし、`[projects.<名前>]` に作業用リポジトリの `path` を書く。`[agents.pi]`（pi-acp）と `[heroines.pi]` は例のまま使える。`allowed_origins` に上の 2 つを書く。
2. `uv run python -m hoshikuzu_hub --data-dir <データdir>` で Hub を起動する。初回に `<データdir>/token` ができる。
3. `cd web && npm install && npm run dev` で `http://127.0.0.1:5173` を開く。
4. 設定画面（HUD の Hub ボタン）で接続先（既定 `ws://127.0.0.1:8765`）と token ファイルの中身を貼って有効にする。「Hub：接続中」になれば成功。
5. 掲示板で委託を受け、依頼の巻物を書き、ヒロイン Pi に渡して作業場を選び、最初の確認で許可する。
6. 質問に答える／納品を受け取る → 承認（または差し戻し）。承認で報酬が入り、Hub のタスクは ack で片づく。

## 開発用フック（`npm run dev` のときだけ）

ブラウザのコンソールから呼ぶ。撮影した画像は dev サーバーが `shots/<名前>.png` に保存する。

| フック | 用途 |
|---|---|
| `__shoot(名前, view?, w?, h?)` | 撮影。view は `wide` / `heroine` / `cat` / `catface` / `face` / `sheet-front` / `sheet-34` / `sheet-side` / `sheet-back` / `pair` / `custom` |
| `__view(view)` | カメラを固定（引数なしで解除） |
| `__goto(エリア, スポーン?)` / `__tp(x, z)` | エリアへ移動／その場で位置を移す |
| `__lineup(["player", "claude", …], 間隔?)` / `__pair(a, b)` / `__pairClear()` | キャラを横に並べる |
| `__cam(dx, dy, dz, ly, fov, lx?)` | `custom` ビューのカメラを置く |
| `__still()` / `__tick(n, dt?, 速さ?)` / `__frozen(真偽)` | 描画ループを止めてコマ送り（撮影用） |
| `__blur(強さ)` | 画面上下のぼかし（0 で切る） |
| `__setFace(v)` / `__setCat(v)` / `__mountCat(真偽)` | 顔・猫の案の入れ替え、猫を肩にのせる／おろす |
| `__step(n, dt?)` / `__actors()` | NPC だけを進める歩行テスト、NPC の位置 |
| `__compose(左URL, 右URL, 名前)` | 2 枚を左右に並べて保存 |
| `__core` / `__ui` / `__scene` | core・UI・シーンへの直接の参照 |

ヘッドレス Chrome（SwiftShader）では 1 fps 前後しか出ず、キャラを何人も同時に組み立てると落ちることがある。並び画像は 1 人ずつ撮って合成している。

## 既知の課題

- Codex の前髪に灰色の四角い継ぎ目が少し見える。髪の横や後ろの房が、斜めからは平たい板に見える。
- Gemini のしっぽは正面から見えにくい。
- 黒猫のサングラスが透明な丸メガネに見える。ふだんのカメラでは猫が小さい。
- Pi はノート PC を抱えたままなので、歩くときに左腕を振らない。
- 実際の GPU でのフレームレートは未計測。
