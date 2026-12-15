import * as THREE from "three";
import { toon, toonMesh } from "../toon";
import { rng, fbm } from "../noise";
import { buildTree, roundedBoxGeo, smoothBlob, tintGeo, LINE } from "../world";
import { cottage, exitGate, flowerClumps, grassPatch, labelSprite, makeTerrain, pines, ringHill, rock, waterDisc, snowfall, distToPolyline } from "./kit";
import type { AreaView, Bounds, Blocker, ExitDef, SpawnDef, SpotDef } from "./types";

const B: Bounds = { minX: -19.5, maxX: 19.5, minZ: -14.5, maxZ: 14.8 };
type Rect = [number, number, number, number];

const inRect = (x: number, z: number, r: Rect, pad = 0): boolean => x > r[0] - pad && x < r[2] + pad && z > r[1] - pad && z < r[3] + pad;

interface Cfg {
  id: string;
  seed: number;
  height?: (x: number, z: number) => number;
  paths: [number, number][][];
  ground: { a: string; b: string; c?: string; path: string; hill: string };
  clear: Rect[]; // 木や岩を置かない範囲（NPC が歩く帯）
  exits: { to: string; node: string; label: string; x: number; z: number; yaw: number }[];
  spawns: Record<string, SpawnDef>;
  extra?: (root: THREE.Group, ctx: Ctx) => void;
  treeCount: number;
  treeKind: "pine" | "round" | "snowpine";
  noGrass?: boolean;
  spots?: SpotDef[];
}

interface Ctx {
  gy: (x: number, z: number) => number;
  blockers: Blocker[];
  ticks: ((t: number, dt: number, p: THREE.Vector3) => void)[];
  keepFree: (x: number, z: number, pad?: number) => boolean;
}

function buildNature(cfg: Cfg): AreaView {
  const root = new THREE.Group();
  root.name = cfg.id;
  const gy = (x: number, z: number): number => (cfg.height ? cfg.height(x, z) : 0) + ringHill(B, x, z, cfg.seed) + (fbm(x * 0.2 + cfg.seed, z * 0.2, 2) - 0.4) * 0.12;
  const blockers: Blocker[] = [];
  const ticks: Ctx["ticks"] = [];
  const g = cfg.ground;
  const cA = new THREE.Color(g.a);
  const cB = new THREE.Color(g.b);
  const cC = new THREE.Color(g.c ?? g.a);
  const cP = new THREE.Color(g.path);
  const cH = new THREE.Color(g.hill);
  root.add(
    makeTerrain(gy, (x, z, y, c) => {
      const n = fbm(x * 0.15 + 3, z * 0.15, 3);
      c.copy(cA).lerp(cB, THREE.MathUtils.smoothstep(n, 0.4, 0.75)).lerp(cC, THREE.MathUtils.smoothstep(fbm(x * 0.05, z * 0.05 + 7, 2), 0.55, 0.8) * 0.6);
      c.lerp(cH, THREE.MathUtils.smoothstep(y, 2.5, 9) * 0.55);
      const d = Math.min(...cfg.paths.map((p) => distToPolyline(x, z, p)));
      const w = 1 - THREE.MathUtils.smoothstep(d, 0.8, 1.3);
      const e = (1 - THREE.MathUtils.smoothstep(d, 1.1, 1.7)) * (1 - w);
      c.lerp(cP, e * 0.6).lerp(cP, w);
    }),
  );
  const keepFree = (x: number, z: number, pad = 1.2): boolean => {
    if (Math.abs(x) > 18.3 || z < -13.3 || z > 14 ) return false;
    for (const r of cfg.clear) if (inRect(x, z, r, pad)) return false;
    for (const p of cfg.paths) if (distToPolyline(x, z, p) < pad + 0.6) return false;
    for (const e of cfg.exits) if (Math.hypot(x - e.x, z - e.z) < 3) return false;
    for (const b of blockers) {
      if ("r" in b) {
        if (Math.hypot(x - b.x, z - b.z) < b.r + 0.8) return false;
      } else if (x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1) return false;
    }
    return true;
  };
  const ctx: Ctx = { gy, blockers, ticks, keepFree };
  cfg.extra?.(root, ctx);

  // 木・岩
  const r = rng(cfg.seed * 13 + 1);
  const treePts: [number, number, number][] = [];
  let guard = 0;
  while (treePts.length < cfg.treeCount && guard++ < 4000) {
    const x = -22 + r() * 44;
    const z = -17 + r() * 34;
    if (Math.abs(x) < 19.2 && z > -14.2 && z < 14.4 && !keepFree(x, z, 1.4)) continue;
    // 縁より外は、ふちを隠すため密に
    const s = 1.0 + r() * 0.7;
    if (treePts.some(([ox, oz]) => Math.hypot(ox - x, oz - z) < 2.2)) continue;
    treePts.push([x, z, s]);
    if (Math.abs(x) < 19.2 && z > -14.2 && z < 14.4) blockers.push({ x, z, r: 0.4 * s });
  }
  if (cfg.treeKind === "round") {
    const some = treePts.filter((_, i) => i % 5 === 0);
    for (const [x, z, s] of some) root.add(buildTree(x, z, Math.floor(x * 5 + z * 3), (x + z) % 2 > 1 ? "blossom" : "green", s * 0.95));
    root.add(pines(treePts.filter((_, i) => i % 5 !== 0), gy, false));
  } else root.add(pines(treePts, gy, cfg.treeKind === "snowpine"));
  const rockTone: [string, string] = cfg.treeKind === "snowpine" ? ["#b8c8e0", "#ffffff"] : ["#c9bfe0", "#f1ecfb"];
  let rc = 0;
  guard = 0;
  while (rc < 9 && guard++ < 400) {
    const x = -18 + r() * 36;
    const z = -13 + r() * 26;
    if (!keepFree(x, z, 1.2)) continue;
    const s = 0.5 + r() * 0.7;
    root.add(rock(x, z, s, gy, rockTone, rc));
    blockers.push({ x, z, r: s * 0.7 });
    rc++;
  }
  if (!cfg.noGrass) {
    const pal = cfg.treeKind === "snowpine" ? ["#e8f2ff", "#cfe3f5"] : ["#9fdc9a", "#c4ee9c", "#7fcf9b", "#d6f2a0"];
    root.add(grassPatch(2400, [-19, -14, 19, 14], gy, (x, z) => cfg.paths.every((p) => distToPolyline(x, z, p) > 1.1) && keepFreeLoose(x, z), pal, cfg.seed * 7));
    root.add(
      flowerClumps(
        [[-8, 9, 2, 26], [9, 10, 2, 26], [-12, -8, 2, 22], [12, -9, 2, 22], [3, 12, 1.6, 18]],
        gy,
        (x, z) => cfg.paths.every((p) => distToPolyline(x, z, p) > 1.2) && keepFreeLoose(x, z),
        ["#ff9ec0", "#fff3a0", "#c9a8ff", "#ffffff", "#ffb48a", "#a9d8ff"],
        cfg.seed,
      ),
    );
  }
  function keepFreeLoose(x: number, z: number): boolean {
    for (const b of blockers) {
      if ("r" in b) {
        if (Math.hypot(x - b.x, z - b.z) < b.r + 0.2) return false;
      } else if (x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ) return false;
    }
    return true;
  }
  for (const e of cfg.exits) root.add(exitGate(e.label, e.x, e.z, e.yaw, gy));

  const exits: ExitDef[] = cfg.exits.map((e) => ({ to: e.to, node: e.node, x: e.x, z: e.z, r: 1.0 }));
  return {
    id: cfg.id,
    root,
    groundY: gy,
    bounds: { minX: -18.8, maxX: 18.8, minZ: -13.8, maxZ: 14.2 },
    inside: (x, z) => x > -18.8 && x < 18.8 && z > -13.8 && z < 14.2,
    blockers,
    exits,
    spawns: cfg.spawns,
    spots: cfg.spots ?? [],
    update(t, dt, p) {
      for (const f of ticks) f(t, dt, p);
      root.traverse((o) => {
        if (o.name === "ExitRing") ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.3 + (0.5 + Math.sin(t * 3) * 0.5) * 0.4;
      });
    },
  };
}

// ------------------------------------------------------------------ 森
export function buildForest(): AreaView {
  return buildNature({
    id: "forest",
    seed: 4,
    paths: [[[-19, 0], [-8, 0.3], [0, 0], [0, -14]], [[0, 0], [3, 2], [3.6, 6.5], [4, 9]]],
    ground: { a: "#a9dc98", b: "#d3eb9c", c: "#7fc79b", path: "#ecd3ae", hill: "#b5cfef" },
    clear: [[-15, -2.5, -3, 2.5], [-2, -10, 2, -2], [3, -3, 15, 1], [2.5, 3.5, 16, 10.5]],
    exits: [
      { to: "town", node: "TownExit", label: "町へ", x: -18.2, z: 0, yaw: Math.PI / 2 },
      { to: "pond", node: "PondExit", label: "池へ", x: 0, z: -13.3, yaw: 0 },
    ],
    spawns: { from_town: { x: -16.4, z: 0, yaw: Math.PI / 2 }, from_pond: { x: 0, z: -11.4, yaw: 0 } },
    treeCount: 70,
    treeKind: "round",
    extra(root, ctx) {
      // パイの畑：うねと野菜
      const soil = toon({ color: "#c9a07c", rim: "#ffe0c0" });
      const veg = ["#8fd49e", "#ff9e7a", "#ffe07a", "#c7a8f0"];
      const rr = rng(9);
      for (let i = 0; i < 5; i++) {
        const row = toonMesh(roundedBoxGeo(8.0, 0.22, 0.8, 0.06), soil, 0.01, LINE);
        row.position.set(10.6, ctx.gy(10.6, 4.2 + i * 1.3) + 0.08, 4.2 + i * 1.3);
        root.add(row);
        for (let k = 0; k < 9; k++) {
          const v = toonMesh(smoothBlob(0.16, i * 9 + k), toon({ color: veg[(i + k) % 4]!, rim: "#fff" }), 0.01, LINE);
          v.position.set(7.0 + k * 0.9 + rr() * 0.1, ctx.gy(7, 4.2 + i * 1.3) + 0.3, 4.2 + i * 1.3);
          root.add(v);
        }
      }
      const sl = labelSprite("パイのはたけ", { scale: 1.6 });
      sl.position.set(10.6, 2.0, 3.2);
      root.add(sl);
      // パイの工房：のぼりと小さな作業台
      const bench = toonMesh(roundedBoxGeo(1.4, 0.8, 0.7, 0.05), toon({ color: "#e5c394", rim: "#fff0e0" }), 0.01, LINE);
      bench.position.set(5.2, 0.4, 6.5);
      bench.rotation.y = Math.PI / 2;
      root.add(bench);
      ctx.blockers.push({ minX: 4.8, maxX: 5.6, minZ: 5.7, maxZ: 7.3 });
      const flag = toonMesh(roundedBoxGeo(0.8, 0.55, 0.04, 0.02), toon({ color: "#4fbf7f", rim: "#fff" }), 0.006, LINE);
      flag.position.set(3.4, 2.4, 5.3);
      root.add(flag);
      const pole = toonMesh(new THREE.CylinderGeometry(0.04, 0.05, 2.6, 8), toon({ color: "#c58a77" }), 0.006, LINE);
      pole.position.set(3.0, 1.3, 5.3);
      root.add(pole);
      ctx.blockers.push({ x: 3.0, z: 5.3, r: 0.25 });
    },
  });
}

// ------------------------------------------------------------------ 池
export function buildPond(): AreaView {
  const LAKE = { x: 0, z: -7.0, r: 5.5 };
  return buildNature({
    id: "pond",
    seed: 6,
    height: (x, z) => -THREE.MathUtils.smoothstep(6.4 - Math.hypot(x - LAKE.x, z - LAKE.z), 0, 2.4) * 0.5,
    paths: [[[-19, 0], [0, 0], [19, 0]], [[0, 0], [0, 14.5]]],
    ground: { a: "#a8e0a0", b: "#d6efa6", c: "#8cd2b2", path: "#f1dcb8", hill: "#b8d2f2" },
    clear: [[-14, 1, 14, 8], [-14, -7.5, -10, -4]],
    exits: [
      { to: "town", node: "TownExit", label: "町へ", x: -18.2, z: 0, yaw: Math.PI / 2 },
      { to: "forest", node: "ForestExit", label: "森へ", x: 0, z: 13.4, yaw: Math.PI },
      { to: "waterfall", node: "WaterfallExit", label: "滝へ", x: 18.2, z: 0, yaw: -Math.PI / 2 },
    ],
    spawns: { from_town: { x: -16.4, z: 0, yaw: Math.PI / 2 }, from_forest: { x: 0, z: 11.6, yaw: Math.PI }, from_waterfall: { x: 16.4, z: 0, yaw: -Math.PI / 2 } },
    treeCount: 46,
    treeKind: "round",
    extra(root, ctx) {
      const shore = new THREE.Mesh(new THREE.CircleGeometry(LAKE.r + 1.3, 56).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#efdcb0" }));
      shore.position.set(LAKE.x, -0.1, LAKE.z);
      root.add(shore);
      const w = waterDisc(LAKE.r + 0.1, "#8fd3ee");
      w.mesh.position.set(LAKE.x, -0.05, LAKE.z);
      root.add(w.mesh);
      ctx.ticks.push((t) => w.tick(t));
      ctx.blockers.push({ x: LAKE.x, z: LAKE.z, r: LAKE.r + 0.4 });
      // ヨシ
      const rr = rng(21);
      const reed = new THREE.CylinderGeometry(0.02, 0.03, 1.1, 5);
      reed.translate(0, 0.55, 0);
      const reeds = new THREE.InstancedMesh(reed, toon({ color: "#9bd18a", rim: "#f0ffd6" }), 60);
      const m = new THREE.Matrix4();
      for (let i = 0; i < 60; i++) {
        const a = rr() * Math.PI * 2;
        const rad = LAKE.r + 0.2 + rr() * 0.8;
        const x = LAKE.x + Math.cos(a) * rad;
        const z = LAKE.z + Math.sin(a) * rad;
        m.compose(new THREE.Vector3(x, ctx.gy(x, z) - 0.05, z), new THREE.Quaternion().setFromEuler(new THREE.Euler((rr() - 0.5) * 0.3, 0, (rr() - 0.5) * 0.3)), new THREE.Vector3(1, 0.7 + rr() * 0.7, 1));
        reeds.setMatrixAt(i, m);
      }
      root.add(reeds);
      // 睡蓮
      for (let i = 0; i < 7; i++) {
        const a = i * 0.9 + 0.4;
        const rad = 1.5 + (i % 3) * 1.1;
        const pad = new THREE.Mesh(new THREE.CircleGeometry(0.32, 14).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#8fd49e" }));
        pad.position.set(LAKE.x + Math.cos(a) * rad, -0.03, LAKE.z + Math.sin(a) * rad);
        root.add(pad);
        const fl = toonMesh(new THREE.SphereGeometry(0.1, 10, 8), toon({ color: "#ffb7d4", rim: "#fff" }), 0.004, LINE);
        fl.position.set(pad.position.x, 0.04, pad.position.z);
        root.add(fl);
      }
      // 小さな桟橋
      const dock = toonMesh(roundedBoxGeo(1.4, 0.14, 3.2, 0.03), toon({ color: "#d9a87e", rim: "#fff0e0" }), 0.01, LINE);
      dock.position.set(0, 0.1, -2.6);
      root.add(dock);
      // 天文台（ジェミニの）：石の塔とドーム
      const stoneM = toon({ color: "#e6dcf0", rim: "#fff" });
      const tower = toonMesh(new THREE.CylinderGeometry(1.7, 1.9, 4.6, 20), stoneM, 0.014, LINE);
      tower.position.set(-12, 2.3, -8.6);
      tower.castShadow = true;
      root.add(tower);
      const dome = toonMesh(new THREE.SphereGeometry(1.75, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), toon({ color: "#8f86e0", rim: "#e6e0ff" }), 0.014, LINE);
      dome.position.set(-12, 4.6, -8.6);
      root.add(dome);
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.4, 0.2), toon({ color: "#ffe9b8", emissive: "#ffe2a8", emissiveIntensity: 0.8 }));
      slit.position.set(-12, 5.0, -7.0);
      slit.rotation.x = -0.3;
      root.add(slit);
      const dr = toonMesh(roundedBoxGeo(0.9, 1.6, 0.14, 0.04), toon({ color: "#6d63d9", rim: "#e6e0ff" }), 0.01, LINE);
      dr.position.set(-12, 0.8, -6.7);
      root.add(dr);
      ctx.blockers.push({ x: -12, z: -8.6, r: 2.2 });
      const sl = labelSprite("ジェミニの天文台", { scale: 1.9 });
      sl.position.set(-12, 7.6, -8.6);
      root.add(sl);
      // 望遠鏡
      const scope = toonMesh(new THREE.CylinderGeometry(0.1, 0.14, 1.0, 10).rotateZ(0.9), toon({ color: "#b8a8f2", rim: "#fff" }), 0.008, LINE);
      scope.position.set(-9.8, 0.8, -4.2);
      root.add(scope);
      ctx.blockers.push({ x: -9.8, z: -4.2, r: 0.35 });
    },
  });
}

// ------------------------------------------------------------------ 滝
export function buildWaterfall(): AreaView {
  return buildNature({
    id: "waterfall",
    seed: 8,
    paths: [[[-19, 0], [-6, 0.5], [6, 0], [19, 0]], [[6, 0], [10, -1.8], [10, -2.6]]],
    ground: { a: "#a2d8a0", b: "#cfe8a4", c: "#8dc8b0", path: "#e8d4b8", hill: "#b3c8e8" },
    clear: [[-14, -3, 5, 6], [-14, 7, 14, 11], [8.5, -3.5, 11.5, -1.5]],
    exits: [
      { to: "pond", node: "PondExit", label: "池へ", x: -18.2, z: 0, yaw: Math.PI / 2 },
      { to: "snow_mountain", node: "SnowExit", label: "雪山へ", x: 18.2, z: 0, yaw: -Math.PI / 2 },
    ],
    spawns: { from_pond: { x: -16.4, z: 0, yaw: Math.PI / 2 }, from_snow_mountain: { x: 16.4, z: 0, yaw: -Math.PI / 2 } },
    treeCount: 40,
    treeKind: "pine",
    extra(root, ctx) {
      // 北の崖と滝
      const cliffM = toon({ color: "#c9bcb2", rim: "#f0e6e0" });
      const cliff = toonMesh(roundedBoxGeo(40, 12, 3, 0.2), cliffM, 0.02, LINE);
      cliff.position.set(0, 6, -14.6);
      cliff.castShadow = true;
      root.add(cliff);
      const top = new THREE.Mesh(new THREE.BoxGeometry(40, 0.8, 3.4), toon({ color: "#9ed48e", rim: null }));
      top.position.set(0, 12.2, -14.5);
      root.add(top);
      const fallTex = new THREE.CanvasTexture(
        (() => {
          const c = document.createElement("canvas");
          c.width = 64;
          c.height = 256;
          const g = c.getContext("2d")!;
          g.fillStyle = "rgba(160,215,245,0.8)";
          g.fillRect(0, 0, 64, 256);
          g.fillStyle = "rgba(255,255,255,0.75)";
          for (let i = 0; i < 9; i++) g.fillRect(4 + i * 7, (i * 53) % 256, 3, 80 + ((i * 37) % 60));
          return c;
        })(),
      );
      fallTex.wrapS = fallTex.wrapT = THREE.RepeatWrapping;
      fallTex.colorSpace = THREE.SRGBColorSpace;
      const fall = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 12), new THREE.MeshBasicMaterial({ map: fallTex, transparent: true, opacity: 0.88, depthWrite: false }));
      fall.position.set(0, 6.1, -12.95);
      root.add(fall);
      ctx.ticks.push((t) => (fallTex.offset.y = -t * 0.9));
      const pool = waterDisc(4.2, "#8fd3ee");
      pool.mesh.position.set(0, 0.0, -9.6);
      root.add(pool.mesh);
      ctx.ticks.push((t) => pool.tick(t));
      ctx.blockers.push({ x: 0, z: -9.6, r: 4.2 });
      const spray = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 10), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.5, depthWrite: false }));
      spray.position.set(0, 0.5, -12.4);
      spray.scale.set(1.7, 0.7, 0.7);
      root.add(spray);
      ctx.ticks.push((t) => spray.scale.set(1.7 + Math.sin(t * 2) * 0.15, 0.7 + Math.sin(t * 3) * 0.1, 0.7));
      // 鍛冶場（コーデックスの）
      const sx = 10;
      const sz = -6;
      const smithy = new THREE.Group();
      const wall = toon({ color: "#cfc4bd", rim: "#f6efe9" });
      const back = toonMesh(roundedBoxGeo(6, 3, 0.3, 0.05), wall, 0.014, LINE);
      back.position.set(0, 1.5, -1.6);
      smithy.add(back);
      for (const x of [-3, 3]) {
        const s = toonMesh(roundedBoxGeo(0.3, 3, 3.6, 0.05), wall, 0.014, LINE);
        s.position.set(x, 1.5, 0.2);
        smithy.add(s);
        const p = toonMesh(roundedBoxGeo(0.25, 3, 0.25, 0.04), toon({ color: "#b8876a", rim: "#fff0e0" }), 0.01, LINE);
        p.position.set(x, 1.5, 2.1);
        smithy.add(p);
      }
      const roofM = toon({ color: "#5d5560", rim: "#d8cfe0" });
      for (const side of [-1, 1]) {
        const slab = toonMesh(roundedBoxGeo(4.4, 0.2, 4.8, 0.04), roofM, 0.012, LINE);
        slab.rotation.z = -side * 0.42;
        slab.position.set(side * 1.95, 3.7, 0.2);
        smithy.add(slab);
      }
      const forge = toonMesh(roundedBoxGeo(1.6, 1.1, 1.0, 0.05), toon({ color: "#6a6068", rim: "#fff" }), 0.012, LINE);
      forge.position.set(-1.8, 0.55, -1.0);
      smithy.add(forge);
      const glow = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.5, 0.1), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.1, 0.4) }));
      glow.position.set(-1.8, 0.6, -0.48);
      smithy.add(glow);
      const anvil = toonMesh(roundedBoxGeo(0.7, 0.5, 0.4, 0.06), toon({ color: "#4f4a58", rim: "#cfc6e0" }), 0.01, LINE);
      anvil.position.set(1.2, 0.35, 0);
      smithy.add(anvil);
      const fire = new THREE.PointLight("#ff9a55", 6, 7, 2);
      fire.position.set(-1.8, 1.0, 0);
      smithy.add(fire);
      smithy.position.set(sx, ctx.gy(sx, sz), sz);
      smithy.traverse((o) => (o.castShadow = true));
      root.add(smithy);
      ctx.blockers.push({ minX: sx - 3.2, maxX: sx + 3.2, minZ: sz - 1.8, maxZ: sz + 0.6 });
      const sl = labelSprite("コーデックスの鍛冶場", { scale: 2.2 });
      sl.position.set(sx, 5.6, sz);
      root.add(sl);
      ctx.ticks.push((t) => (fire.intensity = 5.5 + Math.sin(t * 9) * 0.8 + Math.sin(t * 13) * 0.5));
      // 飛び石
      for (let i = 0; i < 6; i++) {
        const st = toonMesh(new THREE.CylinderGeometry(0.4, 0.45, 0.14, 10), toon({ color: "#e4dcec" }), 0.006, LINE);
        st.position.set(-2.4 + i * 0.95, 0.04, -4.6 + Math.sin(i) * 0.15);
        root.add(st);
      }
      void tintGeo;
    },
  });
}

// ------------------------------------------------------------------ 雪山
export function buildSnow(): AreaView {
  let snow: ReturnType<typeof snowfall> | null = null;
  return buildNature({
    id: "snow_mountain",
    seed: 10,
    paths: [[[-19, 0], [-6, 1], [4, -1], [12, 0.5]]],
    ground: { a: "#f2f7ff", b: "#dce9fa", c: "#ffffff", path: "#e3edf9", hill: "#ffffff" },
    clear: [[-14, -4, 12, 5], [-10, 6, 12, 11]],
    exits: [{ to: "waterfall", node: "WaterfallExit", label: "滝へ", x: -18.2, z: 0, yaw: Math.PI / 2 }],
    spawns: { from_waterfall: { x: -16.4, z: 0, yaw: Math.PI / 2 } },
    treeCount: 44,
    treeKind: "snowpine",
    noGrass: true,
    extra(root, ctx) {
      // 奥の雪山
      const rockC = new THREE.Color("#8d9bb8");
      for (const [x, h, w] of [[-12, 16, 14], [4, 21, 18], [16, 14, 12], [-3, 11, 10]] as [number, number, number][]) {
        const body = new THREE.ConeGeometry(w * 0.7, h, 6);
        tintGeo(body, rockC, new THREE.Color("#ffffff"), -h * 0.2, h * 0.5);
        const m = toonMesh(body, toon({ color: "#ffffff", vertexColors: true, rim: "#ffffff", rimStrength: 0.4 }), 0.02, "#6f7a98");
        m.position.set(x, h / 2 - 0.5, -26);
        root.add(m);
      }
      // ちいさな雪だるま
      for (const [x, z] of [[6, 7], [-6, -6.5]] as [number, number][]) {
        const sm = new THREE.Group();
        const mat = toon({ color: "#ffffff", rim: "#dbe8ff" });
        const b = toonMesh(new THREE.SphereGeometry(0.5, 16, 12), mat, 0.012, LINE);
        b.position.y = 0.45;
        const h = toonMesh(new THREE.SphereGeometry(0.34, 16, 12), mat, 0.012, LINE);
        h.position.y = 1.15;
        const nose = toonMesh(new THREE.ConeGeometry(0.05, 0.22, 8).rotateX(Math.PI / 2), toon({ color: "#ff9e5a" }), 0.004, LINE);
        nose.position.set(0, 1.15, 0.36);
        sm.add(b, h, nose);
        sm.position.set(x, ctx.gy(x, z), z);
        sm.rotation.y = x;
        root.add(sm);
        ctx.blockers.push({ x, z, r: 0.55 });
      }
      snow = snowfall();
      root.add(snow.points);
      ctx.ticks.push((t, _dt, p) => snow!.tick(t, p));
      void cottage;
    },
  });
}
