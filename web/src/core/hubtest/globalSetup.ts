/**
 * vitest の globalSetup：本物の Hub（mock アダプタ）を hub/tools/run_with_hub.py で起動し、
 * 接続先と token をテストへ provide する。テストが終わったら Hub を止める。
 * uv は PATH か $HOME/.local/bin にあるものを使う。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, resolve } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    hub: { url: string; token: string; repo: string } | null;
    hubError: string;
  }
}

const CHILD = `
const e = process.env;
console.log("HZ_READY " + JSON.stringify({ url: e.HZ_TEST_HUB_URL, tokenFile: e.HZ_TEST_HUB_TOKEN_FILE, repo: e.HZ_TEST_HUB_REPO }));
setInterval(() => {}, 1 << 30);
`;

let proc: ChildProcess | null = null;

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const hubDir = resolve(import.meta.dirname, "../../../../hub");
  const env = { ...process.env, PATH: `${homedir()}/.local/bin${delimiter}${process.env.PATH ?? ""}`, PYTHONUTF8: "1" };
  let info: { url: string; tokenFile: string; repo: string } | null = null;
  let error = "";
  try {
    proc = spawn("uv", ["run", "python", "tools/run_with_hub.py", "--", process.execPath, "-e", CHILD], {
      cwd: hubDir,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    info = await new Promise((res, rej) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => rej(new Error(`Hub の起動待ちがタイムアウトしました\n${err.slice(-800)}`)), 180_000);
      proc!.on("error", (e) => rej(e));
      proc!.on("exit", (code) => rej(new Error(`Hub の起動に失敗しました（終了コード ${code}）\n${err.slice(-800)}`)));
      proc!.stderr!.on("data", (d: Buffer) => (err += d.toString()));
      proc!.stdout!.on("data", (d: Buffer) => {
        out += d.toString();
        const m = /HZ_READY (.*)\n/.exec(out);
        if (m) {
          clearTimeout(timer);
          res(JSON.parse(m[1]!));
        }
      });
    });
  } catch (e) {
    error = String(e instanceof Error ? e.message : e);
  }
  if (info) {
    const token = readFileSync(info.tokenFile, "utf8").trim();
    project.provide("hub", { url: info.url, token, repo: info.repo });
    project.provide("hubError", "");
  } else {
    project.provide("hub", null);
    project.provide("hubError", error);
  }
  return async () => {
    const p = proc;
    if (!p || p.exitCode !== null || !p.pid) return;
    const done = new Promise<void>((r) => p.once("exit", () => r()));
    try {
      process.kill(-p.pid, "SIGINT");
    } catch {
      p.kill("SIGINT");
    }
    await Promise.race([done, new Promise((r) => setTimeout(r, 20_000))]);
    if (p.exitCode === null) {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {
        /* 終了済み */
      }
    }
  };
}
