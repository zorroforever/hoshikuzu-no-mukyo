import { describe, expect, it } from "vitest";
import { Items, PROMPT_MAX_LENGTH, TITLE_MAX_LENGTH } from "./index";
import { makeCore } from "./testutil";

describe("道具屋", () => {
  it("価格", () => {
    const { items } = makeCore();
    expect(items.priceOf("brush_ink")).toBe(4);
    expect(items.priceOf("blank_scroll")).toBe(10);
    expect(items.priceOf("return_scroll")).toBe(10);
  });
  it("買うと価格ぴったり減って1つ増える", () => {
    const c = makeCore();
    c.state.addGold(100);
    const r = c.items.buy("brush_ink");
    expect(r.ok).toBe(true);
    expect(c.state.gold).toBe(96);
    expect(c.state.itemCount("brush_ink")).toBe(1);
  });
  it("お金が足りなければ買えず、何も変わらない", () => {
    const c = makeCore();
    c.state.addGold(9);
    const r = c.items.buy("blank_scroll");
    expect(r.ok).toBe(false);
    expect(c.state.gold).toBe(9);
    expect(c.state.itemCount("blank_scroll")).toBe(0);
  });
  it("売っていない物・持てる上限を超える買い物は断る", () => {
    const c = makeCore();
    c.state.addGold(10_000);
    expect(c.items.buy("request_scroll").ok).toBe(false);
    expect(c.items.buy("nothing").ok).toBe(false);
    for (let i = 0; i < 99; i++) expect(c.items.buy("brush_ink").ok).toBe(true);
    const before = c.state.gold;
    expect(c.items.buy("brush_ink").ok).toBe(false);
    expect(c.state.gold).toBe(before);
    expect(c.state.itemCount("brush_ink")).toBe(99);
  });
  it("所持品の一覧は道具→巻物の順", () => {
    const c = makeCore();
    c.state.addItem("brush_ink", 2);
    c.state.addScroll({ item_id: "request_scroll", title: "題", prompt: "p", created_at: 1 });
    const e = c.items.entries();
    expect(e).toHaveLength(2);
    expect(e[0]!.count).toBe(2);
    expect(e[1]!.scroll).toBeTruthy();
  });
});

describe("巻物を書く", () => {
  const stocked = () => {
    const c = makeCore();
    c.state.addItem("blank_scroll", 2);
    c.state.addItem("brush_ink", 1);
    return c;
  };
  it("白紙→依頼：材料を1つずつ消費して依頼の巻物ができる", () => {
    const c = stocked();
    const r = c.items.writeRequestScroll("  ログイン画面を作って\n詳しくは…  ");
    expect(r.ok).toBe(true);
    expect(r.scroll!.item_id).toBe("request_scroll");
    expect(r.scroll!.title).toBe("ログイン画面を作って");
    expect(c.state.itemCount("blank_scroll")).toBe(1);
    expect(c.state.itemCount("brush_ink")).toBe(0);
    expect(c.state.scrolls).toHaveLength(1);
  });
  it("材料が欠けていれば何も消費しない", () => {
    const c = makeCore();
    c.state.addItem("blank_scroll", 1);
    expect(c.items.writeRequestScroll("x").ok).toBe(false);
    expect(c.state.itemCount("blank_scroll")).toBe(1);
    const d = makeCore();
    d.state.addItem("brush_ink", 1);
    expect(d.items.writeRequestScroll("x").ok).toBe(false);
  });
  it("本文が空・長すぎ・制御文字なら消費しない", () => {
    const c = stocked();
    expect(c.items.writeRequestScroll("   ").ok).toBe(false);
    expect(c.items.writeRequestScroll("a".repeat(PROMPT_MAX_LENGTH + 1)).ok).toBe(false);
    expect(c.items.writeRequestScroll("a\u0000b").ok).toBe(false);
    expect(c.state.itemCount("blank_scroll")).toBe(2);
    expect(c.items.writeRequestScroll("a".repeat(PROMPT_MAX_LENGTH)).ok).toBe(true);
  });
  it("題名は1行目、長ければ切って…", () => {
    expect(Items.makeTitle("\n\n  題名  \n本文")).toBe("題名");
    const long = "あ".repeat(TITLE_MAX_LENGTH + 5);
    expect(Items.makeTitle(long)).toBe("あ".repeat(TITLE_MAX_LENGTH) + "…");
    expect(Items.makeTitle("  ")).toBe("（題なし）");
  });
  it("巻物を持てる数に上限がある", () => {
    const c = stocked();
    for (let i = 0; i < 200; i++) c.state.addScroll({ item_id: "request_scroll", title: "t", prompt: "p", created_at: i });
    expect(c.items.writeRequestScroll("x").ok).toBe(false);
    expect(c.state.itemCount("blank_scroll")).toBe(2);
  });
});

describe("帰還の巻物", () => {
  const env = { modalOpen: false, busy: false, currentAreaId: "town" };
  it("使えない理由", () => {
    const c = makeCore();
    expect(c.items.returnReason(env)).not.toBe("");
    c.state.addItem("return_scroll", 1);
    expect(c.items.returnReason(env)).toBe("");
    expect(c.items.returnReason({ ...env, modalOpen: true })).not.toBe("");
    expect(c.items.returnReason({ ...env, busy: true })).not.toBe("");
    expect(c.items.returnReason({ ...env, currentAreaId: "" })).not.toBe("");
    expect(c.items.returnReason({ ...env, currentAreaId: "home_interior" })).not.toBe("");
  });
  it("使うと1つ消費して自宅へ", async () => {
    const c = makeCore();
    c.state.addItem("return_scroll", 2);
    const calls: string[] = [];
    const r = await c.items.useReturnScroll(env, (a, s) => (calls.push(`${a}/${s}`), true));
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["home_interior/door"]);
    expect(c.state.itemCount("return_scroll")).toBe(1);
  });
  it("移動できなければ巻物を返す", async () => {
    const c = makeCore();
    c.state.addItem("return_scroll", 1);
    const r = await c.items.useReturnScroll(env, () => false);
    expect(r.ok).toBe(false);
    expect(c.state.itemCount("return_scroll")).toBe(1);
  });
  it("使えないときは何も消費しない", async () => {
    const c = makeCore();
    c.state.addItem("return_scroll", 1);
    const r = await c.items.useReturnScroll({ ...env, busy: true }, () => true);
    expect(r.ok).toBe(false);
    expect(c.state.itemCount("return_scroll")).toBe(1);
  });
});
