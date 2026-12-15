import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, cappedLog, expRequired, validateName, MAX_REWARDED_TASKS } from "./index";
import { MemoryStore, makeCore } from "./testutil";

describe("レベルと EXP", () => {
  it("必要 EXP は 100×レベル、連続レベルアップする", () => {
    const c = makeCore();
    expect(expRequired(1)).toBe(100);
    expect(c.state.addExp(99)).toBe(0);
    expect(c.state.addExp(1)).toBe(1);
    expect(c.state.level).toBe(2);
    expect(c.state.exp).toBe(0);
    expect(c.state.addExp(500)).toBe(2); // 200 + 300
    expect(c.state.level).toBe(4);
    expect(c.state.exp).toBe(0);
  });
  it("レベル上限で止まり、ゴールドは負にならない", () => {
    const c = makeCore();
    c.state.addExp(10_000_000);
    expect(c.state.level).toBe(99);
    c.state.addGold(5);
    c.state.addGold(-100);
    expect(c.state.gold).toBe(0);
  });
  it("レベルアップをイベントで知らせる", () => {
    const c = makeCore();
    const seen: number[] = [];
    c.state.events.on("levelUp", (l) => seen.push(l));
    c.state.addExp(100);
    expect(seen).toEqual([2]);
  });
});

describe("名前", () => {
  it("検証", () => {
    expect(validateName("").ok).toBe(false);
    expect(validateName("   ").ok).toBe(false);
    expect(validateName("a".repeat(13)).ok).toBe(false);
    expect(validateName("あ".repeat(12)).ok).toBe(true);
    expect(validateName("a\u0001b").ok).toBe(false);
    expect(validateName("　ハル　").name).toBe("ハル");
  });
  it("設定", () => {
    const c = makeCore();
    expect(c.state.setPlayerName("")).toBe(false);
    expect(c.state.setPlayerName(" ハル ")).toBe(true);
    expect(c.state.playerName).toBe("ハル");
  });
});

describe("セーブ", () => {
  it("往復で全項目が戻る", () => {
    const c = makeCore();
    c.state.setPlayerName("ハル");
    c.state.addGold(321);
    c.state.addExp(250);
    c.state.addItem("brush_ink", 3);
    c.state.addScroll({ item_id: "request_scroll", title: "題", prompt: "本文", created_at: 5 });
    c.state.setFlag("wakeup_seen", true);
    c.state.markRewarded("t1");
    c.state.worldTime = 77;
    c.quests.acceptOffer("commission");
    expect(c.state.save()).toBe(true);

    const d = makeCore(1, c.store, false);
    expect(d.state.load()).toBe(true);
    expect(d.state.playerName).toBe("ハル");
    expect(d.state.gold).toBe(321);
    expect(d.state.level).toBe(c.state.level);
    expect(d.state.exp).toBe(c.state.exp);
    expect(d.state.itemCount("brush_ink")).toBe(3);
    expect(d.state.scrolls).toHaveLength(1);
    expect(d.state.scrolls[0]!.prompt).toBe("本文");
    expect(d.state.getFlag("wakeup_seen")).toBe(true);
    expect(d.state.hasRewarded("t1")).toBe(true);
    expect(d.state.worldTime).toBe(77);
    expect(d.state.quests).toHaveLength(1);
    expect(d.state.questSeq).toBe(1);
  });
  it("セーブ版を持ち、保存先はキー1つ", () => {
    const c = makeCore();
    c.state.save();
    const raw = JSON.parse(c.store.getItem("hoshikuzu.save")!);
    expect(raw.schema_version).toBe(SCHEMA_VERSION);
    expect(c.state.hasSave()).toBe(true);
    c.state.deleteSave();
    expect(c.state.hasSave()).toBe(false);
  });
  it("壊れた JSON は読まず、初期状態のまま", () => {
    const store = new MemoryStore();
    store.setItem("hoshikuzu.save", "{not json");
    const c = makeCore(1, store, false);
    expect(c.state.load()).toBe(false);
    expect(c.state.level).toBe(1);
    store.setItem("hoshikuzu.save", "[1,2]");
    expect(c.state.load()).toBe(false);
    store.setItem("hoshikuzu.save", '"x"');
    expect(c.state.load()).toBe(false);
  });
  it("型違い・範囲外の値は丸める", () => {
    const store = new MemoryStore();
    store.setItem(
      "hoshikuzu.save",
      JSON.stringify({
        schema_version: 1,
        player_name: 123,
        level: "abc",
        exp: -5,
        gold: -10,
        flags: [1],
        items: { brush_ink: 99999, blank_scroll: -3, junk: "x" },
        scrolls: "no",
        quests: "no",
        quest_history: 5,
      }),
    );
    const c = makeCore(1, store, false);
    expect(c.state.load()).toBe(true);
    expect(c.state.level).toBe(1);
    expect(c.state.exp).toBe(0);
    expect(c.state.gold).toBe(0);
    expect(c.state.playerName).toBe("");
    expect(c.state.itemCount("brush_ink")).toBe(9999);
    expect(c.state.itemCount("blank_scroll")).toBe(0);
    expect(c.state.quests).toEqual([]);
    expect(c.state.scrolls).toEqual([]);
  });
  it("旧版（版なし）は読め、未来の版は読める範囲で読む", () => {
    const store = new MemoryStore();
    store.setItem("hoshikuzu.save", JSON.stringify({ gold: 40, level: 3 }));
    const c = makeCore(1, store, false);
    expect(c.state.load()).toBe(true);
    expect(c.state.gold).toBe(40);
    store.setItem("hoshikuzu.save", JSON.stringify({ schema_version: SCHEMA_VERSION + 1, gold: 999 }));
    const d = makeCore(1, store, false);
    expect(d.state.load()).toBe(true);
    expect(d.state.gold).toBe(999);
  });
  it("重複したクエスト id は捨て、quest_seq は最大の番号まで進める", () => {
    const store = new MemoryStore();
    const q = (id: string) => ({ id, type: "search", title: "t", state: "active", target: "claude", rewards: { exp: 10, gold: 10 } });
    store.setItem("hoshikuzu.save", JSON.stringify({ schema_version: 1, quests: [q("q3"), q("q3"), q("q9")], quest_seq: 1 }));
    const c = makeCore(1, store, false);
    expect(c.state.load()).toBe(true);
    expect(c.state.quests.map((x) => x.id)).toEqual(["q3", "q9"]);
    expect(c.state.questSeq).toBe(9);
  });
  it("付与済みタスクは新しい200件まで", () => {
    const c = makeCore();
    for (let i = 0; i < MAX_REWARDED_TASKS + 20; i++) c.state.markRewarded(`t${i}`);
    expect(c.state.rewardedTasks.length).toBeLessThanOrEqual(MAX_REWARDED_TASKS);
    expect(c.state.hasRewarded(`t${MAX_REWARDED_TASKS + 19}`)).toBe(true);
    expect(c.state.hasRewarded("t0")).toBe(false);
  });
  it("対話ログの保存は先頭と最新で100件・400文字", () => {
    const entries = Array.from({ length: 250 }, (_, i) => ({ t: i, who: "x", kind: "say" as const, text: i === 0 ? "あ".repeat(900) : `m${i}` }));
    const capped = cappedLog(entries);
    expect(capped).toHaveLength(100);
    expect(capped[0]!.t).toBe(0);
    expect(capped[99]!.t).toBe(249);
    expect(Array.from(capped[0]!.text).length).toBeLessThanOrEqual(401);
  });
  it("newGame は初期状態に戻し、保存を消す", () => {
    const c = makeCore();
    c.state.addGold(50);
    c.state.save();
    c.state.newGame();
    expect(c.state.gold).toBe(0);
  });
});
