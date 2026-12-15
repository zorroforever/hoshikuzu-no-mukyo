# 星屑夢境 Web 版の試作（家の前庭の 1 場面）

Three.js + TypeScript + Vite。ゲームロジックなし、見た目の検証用。

## 使い方
```
npm install
npm run dev      # http://127.0.0.1:5173/
npm run build    # 型検査 + 本番ビルド
npm run preview
```
操作：WASD で歩く、右ドラッグ／Q E でカメラ、ホイールで寄り引き。

## 撮影
dev サーバーで `window.__shoot('名前', 'wide'|'heroine'|'cat')` を呼ぶと `shots/名前.png` に保存される（dev 専用）。
`window.__view('cat')` でカメラ固定、引数なしで解除。

## VRoid（VRM）への差し替え
ヒロインの生成口は `src/characters.ts` の `loadHeroine()` ひとつ。
1. VRoid Studio から VRM を書き出し、`web/public/models/heroine.vrm` に置く。
2. `http://127.0.0.1:5173/?vrm=/models/heroine.vrm` を開く（`src/vrm.ts` が @pixiv/three-vrm で読み込み、腕を下げ、まばたきを付ける）。
3. 常用するなら `loadHeroine()` の既定を VRM に変える。トゥーン化・輪郭線が必要なら `src/toon.ts` の材質に差し替える。

## キャラの見比べ案
URL で切り替える：`?cat=a|b|c&face=a|b|c`（既定は cat=a, face=a）。dev 専用フック：`__setCat('b')` / `__setFace('c')`（その場で作り直し）、`__view('face'|'catface'|…)`、`__shoot(名前, view)`、`__compose(左URL, 右URL, 名前)`。
- 猫 a：丸頭・金の四角サングラス・鈴・くるん尾（既定）／b：もち頭・ほっぺ毛・白い手袋・ピンク丸サングラス・リボン／c：高い耳・シルバーのキャットアイ・星のチャーム・長い尾
- 顔 a：センター分けのふんわり前髪・潤んだ大きな菫色の目（既定）／b：ぱっつん前髪・星のきらめく青い目・開いた口／c：斜め流しの前髪・たれ目のやさしい桃色

## core（ゲームの中身）

`src/core/` は three.js に依存しない TypeScript で、セーブ・所持品とお店・掲示板クエスト・NPC の行動を持つ。描画側は状態を読み、`events` を購読して画面を更新する。テストは `npm test`（vitest。時計・乱数・ストレージを差し込んで決定的に動かす）。

```ts
import { createCore } from "./core";
const core = createCore();          // localStorage を使う。テストでは { storage, clock, seed } を渡す
core.state.load() || core.state.newGame();
```

- `core.state`（`GameState`）：プレイヤー名・レベル・EXP・ゴールド・フラグ・所持品・巻物・NPC・クエストを持つ。`save()` / `load()` / `newGame()`。保存先は localStorage の `hoshikuzu.save`（版 `schema_version`）。壊れたデータは丸めて読む。
- `core.items`（`Items`）：`buy(id)`、`writeRequestScroll(本文)`、`useReturnScroll(env, teleport)`、`entries()`。
- `core.quests`（`QuestManager`）：`getOffers()` / `acceptOffer(offerId)` / `abandon(id)`、`getActiveQuests()` / `getHistory()`、流れ星 `onAreaChanged` / `getStar` / `collectStar`、委託の入口 `findOpenCommission` / `bindCommission` / `completeCommission`、ログ `appendLog` / `getLog`。
- `core.npc`（`NpcDirector`）：毎フレーム `advance(dt)`、エリア出入りは `setPlayerArea` / `onAreaLeaving` / `onTeleported`、`talk(id)` → `endTalk(id)`。`events` の `actorSpawned` / `actorDespawned` / `goalChanged` に従ってアクターを動かし、着いたら `reachedExit` / `reachedPoint` を返す。
- `core.house`（`HouseFlow`）：目覚め・2 つの机・黒猫の名前登録・道具屋の初対面（すべてフラグ）。
- `core.graph`（`AreaGraph`）：エリアの経路と所要秒数。
- 通知は `core.bus`（`toast` / `log` / `flagChanged`）と各クラスの `events.on(名前, 関数)`（戻り値の関数で購読解除）。

### Hub と開発の委託（`core.hub` / `core.commission`）

Agent Hub（`hub/`、Python）とは WebSocket（プロトコル v3）で話す。`core.hub`（`HubClient`）が接続・認証・自動再接続（1 → 15 秒の指数バックオフ）を持ち、`core.commission`（`Commission`）が「巻物を渡す → 最初の確認 → 作業 → 質問 → 納品 → 承認／差し戻し → 報酬（task_id ごとに1回）→ ack」を持つ。画面は持たない。

**token と接続先**：ブラウザは Hub の token ファイルを読めない。設定画面で **一度だけ貼り付ける**。`HubSettings.update(url, token, enabled)` が localStorage の `hoshikuzu.hub`（セーブとは別のキー）に保存し、`applyTo(core.hub)` で反映する。localStorage はオリジン（`http://127.0.0.1:5173` など）ごとに分かれ、他のサイトからは読めない。token は画面・ログ・toast に出さない（`HubClient` は読み出し口を持たず、`hasToken()` だけ）。

**Origin**：Hub は Origin ヘッダのあるハンドシェイクを、`hub.toml` の `allowed_origins` に無ければ拒否する（HTTP 403、`hub/tests/test_auth.py`）。ブラウザは必ず Origin を送るので、Web 版を動かすオリジンを書く：

```toml
allowed_origins = ["http://127.0.0.1:5173", "http://localhost:5173"]
```

token が本当の関門で、Origin の許可は「このページから接続してよい」という追加の絞り込み。`localhost` 系だけを許可する。

**テスト**：`npm test` は本物の Hub（mock アダプタ）を使う。`src/core/hubtest/globalSetup.ts` が `uv run python tools/run_with_hub.py` で一時 Hub を起動する（uv と git が要る。`$HOME/.local/bin` を PATH に足す）。`src/core/commission.test.ts` が mock_story の流れ（権限の確認 → 聞き返し → 納品 → 差し戻し → 再納品 → 承認）と、ack なしで再接続しても報酬は1回、再起動で質問が戻る、破棄で cancel、渡す途中で画面を閉じたら確認を拒否して巻物を残す、を確かめる。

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

**実機で pi を試す手順（ユーザー自身の PC、Web 版）**

1. Hub を用意する：`hub/hub.example.toml` を `hub.toml` にコピーし、`[projects.<名前>]` に作業用リポジトリの `path` を書く。`[agents.pi]`（pi-acp）と `[heroines.pi]` は例のまま使える。`allowed_origins` に上の 2 つを書く。
2. `uv run python -m hoshikuzu_hub --data-dir <データdir>` で Hub を起動する。初回に `<データdir>/token` ができる。
3. `cd web && npm install && npm run dev` で `http://127.0.0.1:5173` を開く。
4. 設定画面で接続先（既定 `ws://127.0.0.1:8765`）と token ファイルの中身を貼って有効にする。「Hub：接続中」になれば成功。
5. 掲示板で委託を受け、依頼の巻物を書き、ヒロイン pi に渡して作業場を選び、最初の確認で許可する。
6. 質問に答える／納品を受け取る → 承認（または差し戻し）。承認で報酬が入り、Hub のタスクは ack で片づく。
