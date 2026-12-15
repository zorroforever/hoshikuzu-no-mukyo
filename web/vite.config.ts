import { defineConfig, type Plugin } from "vite";
import fs from "node:fs";
import path from "node:path";

// 開発サーバー限定：ページが撮った画面写真（PNG の dataURL）を web/shots/ に保存する。
function saveShots(): Plugin {
  return {
    name: "save-shots",
    configureServer(server) {
      server.middlewares.use("/__save-shot", (req, res) => {
        const url = new URL(req.url ?? "", "http://localhost");
        const name = (url.searchParams.get("name") ?? "shot").replace(/[^a-zA-Z0-9_-]/g, "");
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const b64 = body.replace(/^data:image\/png;base64,/, "");
          const dir = path.resolve(import.meta.dirname, "shots");
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, name + ".png"), Buffer.from(b64, "base64"));
          res.end("ok");
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [saveShots()],
  build: {
    chunkSizeWarningLimit: 1500,
    // 本体の index.html のほか、UI 開発ページ（ui-dev.html）もビルドに含める。
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        "ui-dev": path.resolve(import.meta.dirname, "ui-dev.html"),
      },
    },
  },
});
