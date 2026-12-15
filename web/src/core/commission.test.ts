/**
 * 委託の流れを、本物の Hub（mock アダプタ。globalSetup が hub/tools/run_with_hub.py で起動）に対して確かめる。
 * シナリオ mock_story（ヒロイン gemini）：権限の確認 → 聞き返し → 納品 → 差し戻し → 再納品＋usage。
 */
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { cappedLog, tokensOf, tokensText, type CommissionTask, type Core, type LogEntry } from "./index";
import { MemoryStore, finishTutorial, makeCore, type TestCore } from "./testutil";

const hubInfo = inject("hub");
const hubError = inject("hubError");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => T | null | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`待ちきれませんでした：${what}`);
    await sleep(25);
  }
}

function newCore(store = new MemoryStore(), fresh = true): TestCore {
  const c = makeCore(7, store, fresh);
  c.hub.configure(hubInfo!.url, hubInfo!.token);
  c.hub.stop();
  if (fresh) finishTutorial(c);
  return c;
}

async function connect(c: Core): Promise<void> {
  c.hub.start();
  await waitFor("Hub に接続", () => c.hub.state === "CONNECTED");
}

function addScroll(c: Core, prompt: string): string {
  return c.state.addScroll({ item_id: "request_scroll", title: prompt, prompt, created_at: 1 })!.id;
}

function openSlot(c: Core): string {
  const q = c.quests.acceptOffer("commission");
  expect(q).not.toBe("");
  return q;
}

/** 渡して許可するまで。 */
async function handover(c: Core, heroine: string, prompt: string, project = "testrepo") {
  const slot = openSlot(c);
  const sid = addScroll(c, prompt);
  const r = await c.commission.submit(sid, heroine, project);
  expect(r.ok).toBe(true);
  if (!r.ok) throw new Error(r.reason);
  const d = await c.commission.decideStart(r.taskId, true);
  expect(d).toMatchObject({ ok: true, allowed: true });
  return { slot, sid, taskId: r.taskId, question: r.question };
}

const task = (c: Core, id: string): CommissionTask | undefined => c.commission.tasks.get(id);

const stoppers: Core[] = [];
function track<T extends Core>(c: T): T {
  stoppers.push(c);
  return c;
}

beforeAll(() => {
  if (!hubInfo) throw new Error(`テスト用 Hub を起動できませんでした（uv と git が要ります）：${hubError}`);
});
// 前のテストの接続が残ると、Hub の通知（result）に反応して ack を送ってしまう。毎回止める。
afterEach(() => {
  for (const c of stoppers.splice(0)) c.hub.stop();
});
afterAll(() => {
  for (const c of stoppers.splice(0)) c.hub.stop();
});

describe("Hub なし", () => {
  it("接続していないと渡せない理由を返す", async () => {
    const c = makeCore();
    finishTutorial(c);
    expect(c.commission.handoverReason("gemini")).toBe("Hub につながっていません。");
    const slot = openSlot(c);
    const sid = addScroll(c, "x");
    const r = await c.commission.submit(sid, "gemini", "testrepo");
    expect(r).toMatchObject({ ok: false });
    expect(c.state.getScroll(sid)).not.toBeNull();
    expect(c.quests.findOpenCommission()).toBe(slot);
  });

  it("token が無いと接続せず、理由を出す（token は文字列に出ない）", () => {
    const c = makeCore();
    c.hub.configure("ws://127.0.0.1:9", "");
    c.hub.start();
    expect(c.hub.state).toBe("DISCONNECTED");
    expect(c.hub.statusText()).toContain("token が未設定");
    c.hub.stop();
  });

  it("トークン数：不明なら 0 で「不明」と表示", () => {
    expect(tokensOf({ known: false, total_tokens: 99 })).toBe(0);
    expect(tokensText({ known: false })).toBe("不明");
    expect(tokensOf({ known: true, total_tokens: 7500 })).toBe(7500);
    expect(tokensText({ known: true, total_tokens: 7500 })).toBe("7500");
  });

  it("保存するログは先頭＋最新に絞られ、全文はメモリに残る", () => {
    const c = makeCore();
    finishTutorial(c);
    const slot = openSlot(c);
    c.quests.bindCommission("t-long", "gemini");
    const entries: LogEntry[] = [];
    for (let i = 0; i < 250; i++) entries.push({ t: i, who: "Hub", kind: "say", text: i === 0 ? "あ".repeat(900) : `n${i}` });
    c.hub.events.emit("history", { type: "history_result", task_id: "t-long", entries: entries.map((e) => ({ ts: e.t, kind: e.kind, actor: "hub", text: e.text })) });
    expect(c.commission.hasFullLog(slot)).toBe(true);
    expect(c.commission.displayLog(slot)).toHaveLength(250);
    const saved = JSON.parse(c.store.getItem("hoshikuzu.save")!);
    const log = saved.quests[0].log as LogEntry[];
    expect(log.length).toBe(100);
    expect(log[0]!.text).toHaveLength(400);
    expect(log.at(-1)!.text).toBe("n249");
    expect(cappedLog(entries)).toHaveLength(100);
  });
});

describe("本物の Hub：物語つきの委託", () => {
  it("権限の確認→聞き返し→納品→差し戻し→再納品→承認→報酬1回→ack", async () => {
    const c = track(newCore());
    await connect(c);
    expect(c.hub.hasHeroine("gemini")).toBe(true);
    expect(c.hub.projects.map((p) => p.id)).toContain("testrepo");
    const goldBefore = c.state.gold;

    const slot = openSlot(c);
    const sid = addScroll(c, "README の見出しを整えてください。");
    expect(c.commission.handoverReason("gemini")).toBe("");
    const r = await c.commission.submit(sid, "gemini", "testrepo");
    if (!r.ok) throw new Error(r.reason);
    expect(r.question?.kind).toBe("approval");
    expect(c.state.getScroll(sid)).not.toBeNull(); // 許可するまで巻物は消費しない
    expect(c.commission.isBusy("gemini")).toBe(true);
    await c.commission.decideStart(r.taskId, true);
    expect(c.state.getScroll(sid)).toBeNull();
    const taskId = r.taskId;
    expect(c.quests.commissionForTask(taskId)).toBe(slot);
    expect(c.npc.getTask("gemini")?.id).toBe(taskId);

    // 権限の確認
    const perm = await waitFor("権限の質問", () => {
      const t = task(c, taskId);
      return t?.state === "waiting_input" && t.question?.kind === "permission" ? t : null;
    });
    expect(perm.question!.text).toContain("README.md");
    expect(c.commission.stateText(taskId)).toBe("質問あり");
    expect(c.npc.getTask("gemini")?.state).toBe("waiting_input");
    expect(c.commission.answerReason(taskId, "nonexistent", "")).not.toBe("");
    const allow = perm.question!.options.find((o) => o.id === "allow") ?? perm.question!.options[0]!;
    expect(c.commission.answer(taskId, allow.id)).toEqual({ ok: true });
    expect(c.commission.stateText(taskId)).toBe("作業中");

    // 聞き返し（選択肢2つ）
    const clar = await waitFor("聞き返し", () => {
      const t = task(c, taskId);
      return t?.state === "waiting_input" && t.question?.kind === "clarify" ? t : null;
    });
    expect(clar.question!.options).toHaveLength(2);
    expect(c.commission.answer(taskId, clar.question!.options[0]!.id).ok).toBe(true);

    // 納品（1回目）
    const ready1 = await waitFor("1回目の納品", () => (task(c, taskId)?.state === "awaiting_review" ? task(c, taskId) : null));
    expect(ready1.round).toBe(1);
    expect(ready1.ready!.summary).not.toBe("");
    expect(c.commission.stateText(taskId)).toBe("納品待ち");
    expect(c.npc.getTask("gemini")?.received).toBe(false);
    expect(c.commission.receiveResult(taskId).ok).toBe(true);
    expect(c.commission.hasResultScroll(taskId, 1)).toBe(true);
    expect(c.commission.stateText(taskId)).toBe("レビュー待ち");
    expect(c.npc.getTask("gemini")?.received).toBe(true);
    expect(c.commission.review(taskId, "revise", "").ok).toBe(false); // 本文が要る
    expect(c.commission.review(taskId, "revise", "あ".repeat(4001)).ok).toBe(false);

    // 差し戻し → 2回目の納品
    expect(c.commission.review(taskId, "revise", "もう少し短くしてください。")).toEqual({ ok: true });
    expect(task(c, taskId)!.round).toBe(2);
    expect(c.commission.hasResultScroll(taskId, 1)).toBe(false);
    const ready2 = await waitFor("2回目の納品", () => {
      const t = task(c, taskId);
      return t?.state === "awaiting_review" && t.round === 2 && t.ready ? t : null;
    });
    expect(ready2.ready!.summary).toContain("2 回目");
    const tokens = tokensOf(ready2.ready!.usage);
    expect(tokens).toBeGreaterThan(0);
    expect(c.commission.receiveResult(taskId).ok).toBe(true);

    // 承認 → 報酬は1回
    expect(c.commission.review(taskId, "approve")).toEqual({ ok: true });
    expect(c.commission.review(taskId, "approve")).toEqual({ ok: true }); // 二度目は何もしない
    await waitFor("報酬", () => c.state.hasRewarded(taskId));
    expect(c.state.gold).toBe(goldBefore + 100);
    const done = c.quests.getHistory().find((q) => q.taskId === taskId)!;
    expect(done.state).toBe("completed");
    expect(done.tokens).toBe(tokens);
    expect(c.quests.commissionRewards(tokens).exp).toBe(100 + Math.floor(tokens / 1000));
    expect(c.commission.tasks.size).toBe(0);
    expect(c.npc.getTask("gemini")).toBeNull();
    expect(c.state.scrolls.filter((s) => s.item_id === "result_scroll")).toHaveLength(0);

    // ログ：Hub の履歴から作り直される（保存は100件以内）
    await waitFor("履歴", () => c.commission.hasFullLog(done.id));
    const texts = c.commission.displayLog(done.id).map((e) => e.text).join("\n");
    expect(texts).toContain("README の見出しを整えてください。");
    expect(texts).toContain("README.md");
    expect(texts).toContain("もう少し短くしてください。");
    const saved = c.quests.getLog(done.id);
    expect(saved.length).toBeGreaterThanOrEqual(5);
    expect(saved.length).toBeLessThanOrEqual(100);

    // 完了後、ack で Hub から消えている：再接続しても報酬は増えない
    c.hub.reconnect();
    await waitFor("再接続", () => c.hub.state === "CONNECTED");
    expect(c.hub.lastSnapshot.some((t) => t.task_id === taskId)).toBe(false);
    expect(c.state.gold).toBe(goldBefore + 100);
  });

  it("ack を送らなくても、再接続を繰り返して報酬は1回だけ", async () => {
    const c = track(newCore());
    c.hub.suppressAck = true;
    await connect(c);
    c.commission.debugParams = { scenario: { turns: [{ steps: ["書く"], step_seconds: 0.05, final: "できました。", usage: { input: 5000, output: 2500 } }] } };
    const { taskId } = await handover(c, "claude", "ひとつ書いてください。");
    c.commission.debugParams = null;
    const ready = await waitFor("納品", () => (task(c, taskId)?.state === "awaiting_review" ? task(c, taskId) : null));
    expect(tokensOf(ready.ready!.usage)).toBe(7500);
    const gold0 = c.state.gold;
    expect(c.commission.review(taskId, "approve").ok).toBe(true);
    await waitFor("報酬", () => c.state.hasRewarded(taskId));
    expect(c.state.gold).toBe(gold0 + 100);
    expect(c.quests.getHistory().find((q) => q.taskId === taskId)!.tokens).toBe(7500);
    const histBefore = c.quests.getHistory().length;
    for (let i = 0; i < 2; i++) {
      c.hub.reconnect();
      await waitFor("再接続", () => c.hub.state === "CONNECTED");
      if (i === 0) await waitFor("success がまだ Hub にある", () => c.hub.lastSnapshot.some((t) => t.task_id === taskId));
    }
    expect(c.state.gold).toBe(gold0 + 100);
    expect(c.quests.getHistory()).toHaveLength(histBefore);
    // 後始末：ack を送って Hub から消す
    c.hub.suppressAck = false;
    c.hub.reconnect();
    await waitFor("再接続", () => c.hub.state === "CONNECTED");
    c.hub.reconnect();
    await waitFor("再接続", () => c.hub.state === "CONNECTED");
    await waitFor("Hub から消えた", () => !c.hub.lastSnapshot.some((t) => t.task_id === taskId));
  });

  it("再起動すると、答えていない質問（自由記述）が戻る", async () => {
    const store = new MemoryStore();
    const a = track(newCore(store));
    await connect(a);
    a.commission.debugParams = {
      scenario: { turns: [{ steps: ["書く"], step_seconds: 0.05, final: "できました。", usage: { input: 100, output: 50 }, clarify: { question: "何色にしますか？" } }] },
    };
    const { taskId } = await handover(a, "pi", "色を決めて書いてください。");
    a.commission.debugParams = null;
    const q1 = await waitFor("質問", () => (task(a, taskId)?.state === "waiting_input" && task(a, taskId)!.question ? task(a, taskId) : null));
    expect(q1.question!.allow_text).toBe(true);
    expect(q1.question!.options).toHaveLength(0);
    a.hub.stop();

    // 再起動：保存から読み直す
    const b = track(makeCore(8, store, false));
    b.hub.configure(hubInfo!.url, hubInfo!.token);
    b.state.load();
    await connect(b);
    const q2 = await waitFor("戻った質問", () => (task(b, taskId)?.state === "waiting_input" && task(b, taskId)!.question ? task(b, taskId) : null));
    expect(q2.question!.text).toContain("何色");
    expect(q2.heroine).toBe("pi");
    expect(b.npc.getTask("pi")?.state).toBe("waiting_input");
    expect(b.commission.answer(taskId, "", "").ok).toBe(false);
    expect(b.commission.answer(taskId, "", "青").ok).toBe(true);
    expect(b.commission.stateText(taskId)).toBe("作業中");
    // 後始末：破棄して Hub の作業を止める
    expect(b.quests.abandon(b.quests.commissionForTask(taskId))).toBe(true);
  });

  it("破棄すると cancel を送り、ヒロインは解放される", async () => {
    const c = track(newCore());
    await connect(c);
    c.commission.debugParams = { scenario: { turns: [{ steps: ["書く"], step_seconds: 0.05, final: "できました。" }] }, hold: true };
    const { slot, taskId } = await handover(c, "codex", "長く掛かる依頼です。");
    c.commission.debugParams = null;
    await waitFor("作業中", () => task(c, taskId)?.state === "running");
    expect(c.npc.getTask("codex")?.id).toBe(taskId);
    expect(c.quests.abandon(slot)).toBe(true);
    expect(c.commission.tasks.size).toBe(0);
    expect(c.npc.getTask("codex")).toBeNull();
    expect(c.commission.isBusy("codex")).toBe(false);
    // Hub 側でも取り消されて、再接続で残らない
    await sleep(400);
    c.hub.reconnect();
    await waitFor("再接続", () => c.hub.state === "CONNECTED");
    await waitFor("Hub から消えた", () => !c.hub.lastSnapshot.some((t) => t.task_id === taskId));
  });

  it("渡す画面を途中で閉じたら、確認を拒否して巻物とヒロインを解放する", async () => {
    const c = track(newCore());
    await connect(c);
    const slot = openSlot(c);
    const sid = addScroll(c, "渡す途中で閉じます。");
    let open = true;
    const p = c.commission.submit(sid, "claude", "testrepo", () => open);
    open = false; // 確認の返事を待っているあいだに閉じた
    const r = await p;
    expect(r).toMatchObject({ ok: false, cancelled: true });
    expect(c.state.getScroll(sid)).not.toBeNull();
    expect(c.quests.findOpenCommission()).toBe(slot);
    expect(c.commission.isBusy("claude")).toBe(false);
    expect(c.commission.tasks.size).toBe(0);
    // Hub では許可が出ておらず、作業は始まらない
    await sleep(500);
    c.hub.reconnect();
    await waitFor("再接続", () => c.hub.state === "CONNECTED");
    await waitFor("Hub に作業が残っていない", () => !c.hub.lastSnapshot.some((t) => t.heroine === "claude" && ["running", "waiting_input", "verifying", "awaiting_review"].includes(String(t.status))));
    // 同じヒロインにもう一度渡せる
    expect(c.commission.handoverReason("claude")).toBe("");
  });

  it("許可を拒否すると巻物が残り、作業は始まらない", async () => {
    const c = track(newCore());
    await connect(c);
    const slot = openSlot(c);
    const sid = addScroll(c, "やっぱりやめます。");
    const r = await c.commission.submit(sid, "claude", "testrepo");
    if (!r.ok) throw new Error(r.reason);
    expect(await c.commission.decideStart(r.taskId, false)).toEqual({ ok: true, allowed: false });
    expect(c.state.getScroll(sid)).not.toBeNull();
    expect(c.quests.findOpenCommission()).toBe(slot);
    expect(c.commission.isBusy("claude")).toBe(false);
  });

  it("作業場が違う・巻物が無いと渡せない", async () => {
    const c = track(newCore());
    await connect(c);
    openSlot(c);
    const sid = addScroll(c, "x");
    expect(await c.commission.submit(sid, "claude", "nope")).toMatchObject({ ok: false });
    expect(await c.commission.submit("sc-none", "claude", "testrepo")).toMatchObject({ ok: false });
    expect(c.commission.handoverReason("unknown")).toContain("登録されていません");
  });
});
