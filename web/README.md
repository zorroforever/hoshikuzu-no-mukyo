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
