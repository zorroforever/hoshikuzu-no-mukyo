import { describe, expect, it } from "vitest";
import { makeCore } from "./testutil";

describe("家の始まりの流れ", () => {
  it("目覚めの場面は名前もフラグも無いときだけ", () => {
    const c = makeCore();
    expect(c.house.shouldShowWakeup()).toBe(true);
    expect(c.house.nextStep()).toBe("wakeup");
    c.house.markWakeupSeen();
    expect(c.house.shouldShowWakeup()).toBe(false);
    const d = makeCore();
    d.state.setPlayerName("ハル");
    expect(d.house.shouldShowWakeup()).toBe(false);
  });
  it("2階の机は 100G を1回だけ、台所の机は白紙の巻物2枚を1回だけ", () => {
    const c = makeCore();
    expect(c.house.takeDesk("study")).toBe(true);
    expect(c.house.takeDesk("study")).toBe(false);
    expect(c.state.gold).toBe(100);
    expect(c.house.takeDesk("kitchen")).toBe(true);
    expect(c.house.takeDesk("kitchen")).toBe(false);
    expect(c.state.itemCount("blank_scroll")).toBe(2);
    expect(c.toasts).toContain("初期資金 100 G を受け取りました");
    expect(c.toasts).toContain("白紙の巻物を 2 枚受け取りました");
  });
  it("黒猫に名前を伝えると登録され、NPC が動き出す。不正な名前は断る", () => {
    const c = makeCore();
    expect(c.house.registerName("")).not.toBe("");
    expect(c.house.registerName("a".repeat(13))).not.toBe("");
    expect(c.house.isRegistered()).toBe(false);
    expect(c.npc.isActive()).toBe(false);
    expect(c.house.registerName(" ハル ")).toBe("");
    expect(c.state.playerName).toBe("ハル");
    expect(c.house.isRegistered()).toBe(true);
    expect(c.npc.isActive()).toBe(true);
  });
  it("進行の順と、セーブ・ロードで続きから", () => {
    const c = makeCore();
    c.house.markWakeupSeen();
    expect(c.house.nextStep()).toBe("study");
    c.house.takeDesk("study");
    expect(c.house.nextStep()).toBe("kitchen");
    c.house.takeDesk("kitchen");
    expect(c.house.nextStep()).toBe("name");
    c.house.registerName("ハル");
    expect(c.house.nextStep()).toBe("free");
    const d = makeCore(1, c.store, false);
    d.state.load();
    expect(d.house.nextStep()).toBe("free");
    expect(d.house.takeDesk("study")).toBe(false);
    expect(d.state.gold).toBe(100);
  });
  it("道具屋の初回あいさつは1回だけ", () => {
    const c = makeCore();
    expect(c.house.meetShopkeeper()).toBe(true);
    expect(c.house.meetShopkeeper()).toBe(false);
  });
});
