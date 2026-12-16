import { beforeAll, describe, expect, it, vi } from "vitest";
import { walkable, type AreaView } from "./types";
import { buildHomeExterior, buildHomeInterior } from "./home";
import { buildTown } from "./town";
import { buildForest, buildPond, buildSnow, buildWaterfall } from "./nature";

// 画面のない環境：canvas は何を呼んでも黙って受ける偽物で済ませる（形だけ組めればよい）
function fakeCtx(): unknown {
  const fn: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "canvas" ? undefined : fn),
    set: () => true,
    apply: () => fn,
  });
  return fn;
}

const BUILDERS: Record<string, () => AreaView> = {
  home_interior: buildHomeInterior,
  home_exterior: buildHomeExterior,
  town: buildTown,
  forest: buildForest,
  pond: buildPond,
  waterfall: buildWaterfall,
  snow_mountain: buildSnow,
};

beforeAll(() => {
  vi.stubGlobal("document", {
    createElement: () => ({ width: 0, height: 0, getContext: fakeCtx, toDataURL: () => "" }),
  });
});

describe("エリアの歩ける範囲", () => {
  for (const [id, build] of Object.entries(BUILDERS)) {
    it(`${id}：どのスポーンも歩ける場所にあり、そこから動き出せる`, () => {
      const a = build();
      for (const [name, sp] of Object.entries(a.spawns)) {
        expect(walkable(a, sp.x, sp.z), `${id}/${name} が障害物の中`).toBe(true);
        const free = [
          [0.2, 0],
          [-0.2, 0],
          [0, 0.2],
          [0, -0.2],
        ].filter(([dx, dz]) => walkable(a, sp.x + dx!, sp.z + dz!));
        expect(free.length, `${id}/${name} から動けない`).toBeGreaterThan(0);
      }
    });
  }
});
