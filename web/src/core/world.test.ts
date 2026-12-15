import { describe, expect, it } from "vitest";
import { InteractionQueue, desiredFor, ROAM, TO_WORKSHOP, TO_PLAYER, WORK, TALK, ASK, DELIVER, type SpawnInfo } from "./index";
import { finishTutorial, makeCore } from "./testutil";

describe("AreaGraph", () => {
  const { graph } = makeCore();
  it("最短経路と所要秒数", () => {
    expect(graph.shortestPath("town", "pond")).toEqual(["town", "pond"]);
    expect(graph.pathSeconds(graph.shortestPath("town", "pond"))).toBe(16);
    const p = graph.shortestPath("home_exterior", "snow_mountain");
    expect(p).toEqual(["home_exterior", "town", "pond", "waterfall", "snow_mountain"]);
    expect(graph.pathSeconds(p)).toBe(14 + 16 + 22 + 26);
  });
  it("往復は同じ、同じ場所は1点、未知のエリアは空", () => {
    expect(graph.pathSeconds(graph.shortestPath("pond", "town"))).toBe(16);
    expect(graph.shortestPath("town", "town")).toEqual(["town"]);
    expect(graph.shortestPath("town", "nowhere")).toEqual([]);
    expect(graph.shortestPath("nowhere", "town")).toEqual([]);
  });
  it("隣接・辺", () => {
    expect(graph.hasEdge("town", "pond")).toBe(true);
    expect(graph.hasEdge("town", "snow_mountain")).toBe(false);
    expect(graph.seconds("town", "snow_mountain")).toBe(-1);
    expect(graph.areaName("home_interior")).toBe("自宅");
  });
});

describe("InteractionQueue", () => {
  it("質問は納品より先、1度に1人", () => {
    const q = new InteractionQueue();
    q.request("a", "deliver");
    q.request("b", "ask");
    expect(q.pendingIds()).toEqual(["b", "a"]);
    expect(q.grant(true)).toMatchObject({ id: "b", kind: "ask" });
    expect(q.isBusy()).toBe(true);
    expect(q.grant(true)).toBeNull();
    q.release("b");
    expect(q.grant(true)).toMatchObject({ id: "a" });
  });
  it("始められない間は渡さない・資格のない人は飛ばす・同順位は並んだ順", () => {
    const q = new InteractionQueue();
    q.request("a", "ask");
    q.request("b", "ask");
    expect(q.grant(false)).toBeNull();
    expect(q.grant(true, (id) => id !== "a")?.id).toBe("b");
    expect(q.has("a")).toBe(true);
    q.release("b");
    expect(q.grant(true)?.id).toBe("a");
  });
  it("取り消し", () => {
    const q = new InteractionQueue();
    q.request("a", "ask");
    q.cancel("a");
    expect(q.has("a")).toBe(false);
  });
});

describe("desiredFor", () => {
  it("タスク状態の表", () => {
    expect(desiredFor(null)).toEqual({ mode: ROAM, kind: "" });
    expect(desiredFor({ id: "t", state: "running" })).toEqual({ mode: TO_WORKSHOP, kind: "" });
    expect(desiredFor({ id: "t", state: "queued" }).mode).toBe(TO_WORKSHOP);
    expect(desiredFor({ id: "t", state: "waiting_input" })).toEqual({ mode: TO_PLAYER, kind: "ask" });
    expect(desiredFor({ id: "t", state: "waiting_input", answered: true }).mode).toBe(TO_WORKSHOP);
    expect(desiredFor({ id: "t", state: "awaiting_review" })).toEqual({ mode: TO_PLAYER, kind: "deliver" });
    expect(desiredFor({ id: "t", state: "awaiting_review", received: true }).mode).toBe(ROAM);
    expect(desiredFor({ id: "t", state: "completed" }).mode).toBe(ROAM);
  });
});

describe("NpcDirector：画面外の移動", () => {
  it("作業を始めると工房エリアへ向かい、着くと WORK", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.place("claude", "forest");
    c.npc.setTask("claude", { id: "t1", state: "running" });
    expect(c.npc.isInTransit("claude")).toBe(true);
    expect(c.npc.etaOf("claude")).toBe(c.state.worldTime + 20);
    c.npc.advance(19);
    expect(c.npc.isInTransit("claude")).toBe(true);
    c.npc.advance(1);
    expect(c.npc.areaOf("claude")).toBe("town");
    expect(c.npc.modeOf("claude")).toBe(WORK);
  });
  it("複数エリアをまたぐ", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.place("codex", "waterfall");
    c.npc.setTask("codex", { id: "t1", state: "running" }); // 工房は waterfall
    expect(c.npc.areaOf("codex")).toBe("waterfall");
    c.npc.place("codex", "home_exterior");
    c.npc.setTask("codex", { id: "t2", state: "running" });
    expect(c.npc.routePath("codex")).toEqual(["home_exterior", "town", "pond", "waterfall"]);
    c.npc.advance(14 + 16 + 22);
    expect(c.npc.areaOf("codex")).toBe("waterfall");
  });
  it("巡回は自分のエリアだけ", () => {
    const c = makeCore(5);
    finishTutorial(c);
    c.npc.setPlayerArea("home_interior");
    const own = new Set(c.npc.roamAreas("claude"));
    for (let i = 0; i < 400; i++) {
      c.npc.advance(5);
      if (!c.npc.isInTransit("claude")) expect(own.has(c.npc.areaOf("claude"))).toBe(true);
    }
  });
  it("チュートリアル完了前は動かない", () => {
    const c = makeCore();
    c.npc.advance(100);
    expect(c.state.worldTime).toBe(0);
    expect(c.npc.isActive()).toBe(false);
  });
});

describe("NpcDirector：会う・話す・やり取り", () => {
  it("同じエリアに居ればアクターが出て、話すと初回は友達になる（1回だけ）", () => {
    const c = makeCore();
    finishTutorial(c);
    const spawned: SpawnInfo[] = [];
    c.npc.events.on("actorSpawned", (s) => spawned.push(s));
    const met: string[] = [];
    c.npc.events.on("heroineMet", (id) => met.push(id));
    c.npc.setPlayerArea("town");
    c.npc.place("claude", "town");
    expect(spawned.map((s) => s.id)).toContain("claude");
    expect(c.npc.isPresent("claude")).toBe(true);
    const t = c.npc.talk("claude")!;
    expect(t.first).toBe(true);
    expect(t.lines.length).toBe(2);
    expect(c.npc.modeOf("claude")).toBe(TALK);
    expect(c.npc.talk("claude")).toBeNull();
    c.npc.endTalk("claude");
    expect(c.npc.modeOf("claude")).toBe(ROAM);
    const t2 = c.npc.talk("claude")!;
    expect(t2.first).toBe(false);
    expect(met).toEqual(["claude"]);
    expect(c.npc.isMet("claude")).toBe(true);
  });
  it("居ない相手には話しかけられない", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.setPlayerArea("town");
    expect(c.npc.talk("pi")).toBeNull();
  });
  it("質問→納品の順に、1度に1人だけ始まる", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.setPlayerArea("town");
    c.npc.place("claude", "town");
    c.npc.place("gemini", "town");
    const started: string[] = [];
    c.npc.events.on("interactionStarted", (id, kind) => started.push(`${id}:${kind}`));
    c.npc.setTask("claude", { id: "a", state: "awaiting_review" });
    c.npc.setTask("gemini", { id: "b", state: "waiting_input" });
    for (let i = 0; i < 40; i++) {
      c.npc.advance(1);
      for (const id of ["claude", "gemini"]) {
        const m = c.npc.modeOf(id);
        if (m === TO_PLAYER) c.npc.reportPosition(id, [0, 0, 0]);
      }
    }
    // 近くまで来たことにして順番を進める
    c.npc.nearPlayer = () => true;
    c.npc.canStartInteraction = () => true;
    c.npc.autoFinish = false;
    for (let i = 0; i < 40; i++) c.npc.advance(1);
    expect(started[0]).toBe("gemini:ask");
    const first = started.length;
    expect(first).toBe(1);
    c.npc.finishInteraction("gemini");
    c.npc.setTask("gemini", null);
    for (let i = 0; i < 40; i++) c.npc.advance(1);
    expect(started).toContain("claude:deliver");
    expect([ASK, DELIVER]).toContain(c.npc.modeOf("claude"));
  });
});

describe("NpcDirector：セーブ", () => {
  it("NPC の居場所は保存され、読み込みで戻る（実行時の状態は捨てる）", () => {
    const c = makeCore();
    finishTutorial(c);
    c.npc.place("pi", "forest", [1, 0, 2]);
    c.npc.advance(3);
    c.state.save();
    const d = makeCore(1, c.store, false);
    d.state.load();
    expect(d.npc.areaOf("pi")).toBe("forest");
    expect(d.state.worldTime).toBe(3);
    expect(d.state.npcs.pi!.pos).toEqual([1, 0, 2]);
  });
  it("壊れた NPC 記録は直る", () => {
    const store = makeCore().store;
    store.setItem(
      "hoshikuzu.save",
      JSON.stringify({ schema_version: 1, flags: { tutorial_done: true }, player_name: "ハル", npcs: { claude: { area_id: 5, mode: "bogus", route: "x" }, ghost: { areaId: "town" } } }),
    );
    const d = makeCore(1, store, false);
    expect(d.state.load()).toBe(true);
    d.npc.advance(1);
    expect(d.npc.getRecord("claude").mode).toBe(ROAM);
    expect(d.graph.hasArea(d.npc.areaOf("claude"))).toBe(true);
  });
});
