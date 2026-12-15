import { describe, expect, it } from "vitest";
import { MAX_LOG_ENTRIES, type QuestInstance } from "./index";
import { finishTutorial, makeCore } from "./testutil";

const accept = (c: ReturnType<typeof makeCore>, id: string) => c.quests.acceptOffer(id);

describe("掲示板のオファー", () => {
  it("捜索4人＋委託＋流れ星", () => {
    const c = makeCore();
    const ids = c.quests.getOffers().map((o) => o.offerId);
    expect(ids).toEqual(["search:claude", "search:codex", "search:gemini", "search:pi", "commission", "star"]);
  });
  it("会ったヒロインの捜索は出なくなる", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.setPlayerArea("town");
    c.npc.place("claude", "town");
    c.npc.talk("claude");
    expect(c.quests.getOffer("search:claude")).toBeUndefined();
  });
});

describe("受注・破棄・上限", () => {
  it("受注すると進行中に入り、id が増える", () => {
    const c = makeCore();
    const a = accept(c, "search:claude");
    const b = accept(c, "star");
    expect(a).toBe("q1");
    expect(b).toBe("q2");
    expect(c.quests.activeCount()).toBe(2);
  });
  it("捜索と流れ星の重複は断る、委託は何度でも", () => {
    const c = makeCore();
    expect(accept(c, "search:claude")).not.toBe("");
    expect(accept(c, "search:claude")).toBe("");
    expect(accept(c, "star")).not.toBe("");
    expect(accept(c, "star")).toBe("");
    expect(accept(c, "commission")).not.toBe("");
    expect(accept(c, "commission")).not.toBe("");
    expect(c.quests.activeCount()).toBe(4);
  });
  it("同時に受けられるのは全タイプ合わせて10件", () => {
    const c = makeCore();
    for (let i = 0; i < 10; i++) expect(accept(c, "commission")).not.toBe("");
    expect(accept(c, "search:claude")).toBe("");
    expect(c.quests.canAcceptOffer("commission")).not.toBe("");
    expect(c.quests.activeCount()).toBe(10);
  });
  it("破棄すると履歴へ、枠が空く", () => {
    const c = makeCore();
    for (let i = 0; i < 10; i++) accept(c, "commission");
    const first = c.quests.getActiveQuests()[0]!.id;
    expect(c.quests.abandon(first)).toBe(true);
    expect(c.quests.abandon(first)).toBe(false);
    expect(c.quests.getHistory()[0]!.state).toBe("abandoned");
    expect(accept(c, "commission")).not.toBe("");
  });
  it("履歴は新しい100件まで", () => {
    const c = makeCore();
    for (let i = 0; i < 130; i++) c.quests.abandon(accept(c, "commission"));
    const h = c.quests.getHistory();
    expect(h).toHaveLength(100);
    expect(h[99]!.id).toBe("q130");
    expect(h[0]!.id).toBe("q31");
  });
  it("存在しないオファーは受けられない", () => {
    const c = makeCore();
    expect(accept(c, "nope")).toBe("");
  });
});

describe("捜索の達成", () => {
  it("会うと達成して 10EXP / 10G、1回だけ", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.setPlayerArea("town");
    const q = accept(c, "search:claude");
    c.npc.place("claude", "town");
    c.npc.talk("claude");
    expect(c.quests.getInstance(q)!.state).toBe("completed");
    expect(c.state.gold).toBe(10);
    expect(c.state.exp).toBe(10);
    c.npc.endTalk("claude");
    c.npc.talk("claude");
    expect(c.state.gold).toBe(10);
  });
  it("先に会っていたら報酬は付かない（受注もできない）", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.setPlayerArea("town");
    c.npc.place("claude", "town");
    c.npc.talk("claude");
    expect(accept(c, "search:claude")).toBe("");
    expect(c.state.gold).toBe(0);
  });
});

describe("開発の委託の枠", () => {
  it("報酬式：EXP = 100 + tokens÷1000（整数）、ゴールド 100", () => {
    const c = makeCore();
    expect(c.quests.commissionRewards(0)).toEqual({ exp: 100, gold: 100 });
    expect(c.quests.commissionRewards(999)).toEqual({ exp: 100, gold: 100 });
    expect(c.quests.commissionRewards(25_000)).toEqual({ exp: 125, gold: 100 });
    expect(c.quests.commissionRewards(-1)).toEqual({ exp: 100, gold: 100 });
  });
  it("受注時にシステムログが入る", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    const log = c.quests.getLog(q);
    expect(log).toHaveLength(1);
    expect(log[0]!.kind).toBe("system");
  });
  it("空き枠に結びつけて完了、報酬は1回だけ", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    expect(c.quests.findOpenCommission()).toBe(q);
    expect(c.quests.bindCommission("task-1", "claude")).toBe(q);
    expect(c.quests.findOpenCommission()).toBe("");
    expect(c.quests.bindCommission("task-2", "claude")).toBe("");
    expect(c.quests.commissionForTask("task-1")).toBe(q);
    const g = c.quests.completeCommission("task-1", 12_345);
    expect(g).toMatchObject({ exp: 112, gold: 100 });
    expect(c.state.gold).toBe(100);
    expect(c.state.exp).toBe(12); // 112 → Lv2 +12
    expect(c.state.level).toBe(2);
    expect(c.quests.completeCommission("task-1", 99_999)).toBeNull();
    expect(c.state.gold).toBe(100);
    expect(c.quests.getInstance(q)!.granted).toEqual({ exp: 112, gold: 100 });
  });
  it("結びついた委託の破棄は取り消しの入口を呼ぶ", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    c.quests.bindCommission("task-1", "pi");
    const calls: string[] = [];
    c.quests.events.on("commissionCancelRequested", (t) => calls.push(t));
    c.quests.abandon(q);
    expect(calls).toEqual(["task-1"]);
  });
  it("枠が無ければ完了できない", () => {
    const c = makeCore();
    expect(c.quests.completeCommission("zzz", 0)).toBeNull();
  });
});

describe("対話ログ", () => {
  it("追加・種類の検証・上限", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    expect(c.quests.appendLog(q, "ハル", "prompt", "本文")).toBe(true);
    expect(c.quests.appendLog(q, "ハル", "bogus", "x")).toBe(false);
    expect(c.quests.appendLog("none", "a", "say", "x")).toBe(false);
    for (let i = 0; i < MAX_LOG_ENTRIES + 20; i++) c.quests.appendLog(q, "a", "say", `m${i}`);
    expect(c.quests.getLog(q)).toHaveLength(MAX_LOG_ENTRIES);
    c.quests.appendLog(q, "a", "say", "あ".repeat(9000));
    const last = c.quests.getLog(q).at(-1)!;
    expect(Array.from(last.text)).toHaveLength(8000);
  });
  it("setLog は知らない種類を捨てる", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    c.quests.setLog(q, [
      { who: "a", kind: "say", text: "1", t: 5 },
      { who: "a", kind: "xx" as never, text: "2" },
    ]);
    expect(c.quests.getLog(q)).toHaveLength(1);
  });
  it("セーブには先頭と最新の100件・400文字だけ、メモリには全部", () => {
    const c = makeCore();
    const q = accept(c, "commission");
    for (let i = 0; i < 300; i++) c.quests.appendLog(q, "a", "say", i === 0 ? "あ".repeat(900) : `m${i}`);
    c.state.save();
    const saved = JSON.parse(c.store.getItem("hoshikuzu.save")!).quests[0].log;
    expect(saved).toHaveLength(100);
    expect(saved.at(-1).text).toBe("m299");
    expect(c.quests.getLog(q)).toHaveLength(301);
    const d = makeCore(1, c.store, false);
    d.state.load();
    expect(d.quests.getLog(q)).toHaveLength(100);
  });
});

describe("流れ星", () => {
  it("受けていなければ落ちない", () => {
    const c = makeCore();
    expect(c.quests.onAreaChanged("town", [0, 0])).toBeNull();
  });
  it("屋内では落ちない", () => {
    const c = makeCore();
    accept(c, "star");
    for (let i = 0; i < 50; i++) expect(c.quests.onAreaChanged("home_interior")).toBeNull();
  });
  it("屋外では確率 0.2 で、同じ種なら同じ結果", () => {
    const run = () => {
      const c = makeCore(7);
      accept(c, "star");
      const out: (string | null)[] = [];
      for (let i = 0; i < 40; i++) {
        const s = c.quests.onAreaChanged("town", [0, 0]);
        out.push(s ? s.pos.map((v) => v.toFixed(3)).join(",") : null);
      }
      return out;
    };
    const a = run();
    expect(run()).toEqual(a);
    const fell = a.filter((x) => x !== null).length;
    expect(fell).toBeGreaterThan(0);
    expect(fell).toBeLessThan(40);
  });
  it("拾うと達成 1000EXP/1000G、星は消える。エリアを離れても消える", () => {
    const c = makeCore(3);
    const q = accept(c, "star");
    let star = null;
    for (let i = 0; i < 200 && !star; i++) star = c.quests.onAreaChanged("town", [0, 0]);
    expect(star).not.toBeNull();
    expect(c.quests.getStar()).toBe(star);
    c.quests.onAreaLeaving();
    expect(c.quests.getStar()).toBeNull();
    for (let i = 0; i < 200 && !c.quests.getStar(); i++) c.quests.onAreaChanged("town", [0, 0]);
    expect(c.quests.collectStar(q)).toMatchObject({ exp: 1000, gold: 1000 });
    expect(c.quests.getStar()).toBeNull();
    expect(c.state.gold).toBe(1000);
    expect(c.quests.collectStar(q)).toBeNull();
  });
  it("破棄すれば星も消える", () => {
    const c = makeCore(3);
    const q = accept(c, "star");
    for (let i = 0; i < 200 && !c.quests.getStar(); i++) c.quests.onAreaChanged("town", [0, 0]);
    expect(c.quests.getStar()).not.toBeNull();
    c.quests.abandon(q);
    expect(c.quests.getStar()).toBeNull();
  });
});

describe("型の確認", () => {
  it("QuestInstance の履歴は state を持つ", () => {
    const c = makeCore();
    c.quests.abandon(accept(c, "star"));
    const h: QuestInstance = c.quests.getHistory()[0]!;
    expect(h.finishedAt).toBeGreaterThan(0);
  });
});
