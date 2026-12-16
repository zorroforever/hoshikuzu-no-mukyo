import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/core/**/*.test.ts", "src/areas/**/*.test.ts"],
    environment: "node",
    // 本物の Hub（uv で起動）を使うテストがあるため、起動を待つ。
    globalSetup: ["src/core/hubtest/globalSetup.ts"],
    testTimeout: 30_000,
    hookTimeout: 200_000,
    // Hub は1つを共有するので、ファイルは順番に動かす。
    fileParallelism: false,
  },
});
