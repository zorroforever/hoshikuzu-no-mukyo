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
