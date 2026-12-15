import { createCore, type Core, type KeyValueStore } from "./index";

export class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
}

export interface TestCore extends Core {
  store: MemoryStore;
  toasts: string[];
  time: { now: number };
}

/** 固定の時計・乱数・メモリ上のストレージで core を作る。 */
export function makeCore(seed = 1, store = new MemoryStore(), fresh = true): TestCore {
  const time = { now: 1_700_000_000 };
  const core = createCore({ storage: store, clock: () => time.now, seed });
  const toasts: string[] = [];
  core.bus.on("toast", (t) => toasts.push(t));
  if (fresh) core.state.newGame();
  return { ...core, store, toasts, time };
}

/** チュートリアル完了（NPC が動く）状態にする。 */
export function finishTutorial(c: Core): void {
  c.state.setPlayerName("ハル");
  c.state.setFlag("tutorial_done", true);
}
