/**
 * 星屑夢境 Web版の core（ゲームの中身）。three.js には依存しない。
 * 描画側は各クラスの状態を読み、`events` を購読して画面を更新する。
 */
import { AreaGraph } from "./areaGraph";
import { EventBus } from "./eventBus";
import { GameState, type KeyValueStore } from "./gameState";
import { HouseFlow } from "./house";
import { InteractionQueue } from "./interactionQueue";
import { Items } from "./items";
import { NpcDirector } from "./npcDirector";
import { QuestManager, type QuestWorld } from "./questManager";
import { Rng } from "./rng";

export * from "./emitter";
export * from "./rng";
export * from "./eventBus";
export * from "./types";
export * from "./gameState";
export * from "./items";
export * from "./areaGraph";
export * from "./interactionQueue";
export * from "./npcDirector";
export * from "./questManager";
export * from "./house";

export interface CoreOptions {
  /** 既定は localStorage（無ければ保存しない）。 */
  storage?: KeyValueStore | null;
  saveKey?: string;
  /** unix 秒を返す。テストでは固定する。 */
  clock?: () => number;
  /** 乱数の種。指定すると結果が毎回同じになる。 */
  seed?: number;
}

export interface Core {
  bus: EventBus;
  state: GameState;
  items: Items;
  graph: AreaGraph;
  npc: NpcDirector;
  quests: QuestManager;
  house: HouseFlow;
}

/** core 一式を組み立てる。起動後は state.load() か state.newGame() を呼ぶ。 */
export function createCore(opts: CoreOptions = {}): Core {
  const bus = new EventBus();
  const seeded = opts.seed !== undefined;
  const mk = (offset: number) => (seeded ? new Rng(opts.seed! + offset) : new Rng());
  const state = new GameState({ bus, storage: opts.storage, saveKey: opts.saveKey, clock: opts.clock, rng: mk(0) });
  const items = new Items(state, bus);
  const graph = new AreaGraph();
  const npc = new NpcDirector(state, graph, undefined, { rng: mk(1), bus });
  const world: QuestWorld = {
    heroineIds: () => npc.heroineIds(),
    isMet: (id) => npc.isMet(id),
    heroineName: (id) => npc.heroineName(id),
    roamAreas: (id) => npc.roamAreas(id),
    areaName: (id) => graph.areaName(id),
    wanderRects: (id) => graph.wanderRects(id),
    onHeroineMet: (fn) => {
      npc.events.on("heroineMet", fn);
    },
  };
  const quests = new QuestManager(state, world, { rng: mk(2), posRng: mk(3) });
  const house = new HouseFlow(state, items);
  return { bus, state, items, graph, npc, quests, house };
}
