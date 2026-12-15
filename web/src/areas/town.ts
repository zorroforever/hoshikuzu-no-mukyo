import * as THREE from "three";
import { toon, toonMesh } from "../toon";
import { rng, fbm } from "../noise";
import { buildTree, roundedBoxGeo, LINE, canvasTex } from "../world";
import { buildHeroineFor, type Character } from "../characters";
import { cottage, exitGate, flowerClumps, grassPatch, labelSprite, makeTerrain, pines, ringHill, rock, distToPolyline } from "./kit";
import type { AreaView, Bounds, Blocker } from "./types";

const B: Bounds = { minX: -17, maxX: 17, minZ: -14, maxZ: 16 };
export const SHOP_POS = { x: -9.7, z: 1.5 };

const PATHS: [number, number][][] = [
  [[0, 17], [0, 10], [0, 2], [3, 0.5], [16, 0.5]],
  [[0, 2], [-4, -2], [-9, -5], [-17, -6]],
  [[0, 2], [0, -5]],
];

function townY(x: number, z: number): number {
  return ringHill(B, x, z, 3) + (fbm(x * 0.2, z * 0.2, 2) - 0.4) * 0.12 * (1 - Math.min(1, distToPolyline(x, z, PATHS[0]!) / 3));
}

export function buildTown(): AreaView {
  const root = new THREE.Group();
  root.name = "town";
  const cPlaza = new THREE.Color("#fff0dc");
  const cPlazaE = new THREE.Color("#f6d9bd");
  const cPath = new THREE.Color("#f9e1c2");
  const gA = new THREE.Color("#b6e2a0");
  const gB = new THREE.Color("#dff0a8");
  const hill = new THREE.Color("#c3d6ff");
  root.add(
    makeTerrain(townY, (x, z, y, c) => {
      const n = fbm(x * 0.15 + 3, z * 0.15, 3);
      c.copy(gA).lerp(gB, THREE.MathUtils.smoothstep(n, 0.4, 0.75)).lerp(hill, THREE.MathUtils.smoothstep(y, 2.5, 9) * 0.55);
      const d = Math.min(...PATHS.map((p) => distToPolyline(x, z, p)));
      const w = 1 - THREE.MathUtils.smoothstep(d, 0.9, 1.35);
      const e = (1 - THREE.MathUtils.smoothstep(d, 1.15, 1.7)) * (1 - w);
      c.lerp(cPath, e * 0.7).lerp(cPath, w);
      const pr = Math.hypot(x, z - 1.2);
      const pw = 1 - THREE.MathUtils.smoothstep(pr, 4.6, 5.2);
      c.lerp(cPlazaE, pw).lerp(cPlaza, pw * (1 - THREE.MathUtils.smoothstep(pr, 3.6, 4.6)));
    }),
  );
  const blockers: Blocker[] = [];
  const noBlock = (x: number, z: number): boolean => {
    for (const p of PATHS) if (distToPolyline(x, z, p) < 1.5) return false;
    return !(Math.abs(x) < 6.4 && z > -1.4 && z < 4.4) && !(Math.abs(x) < 3.4 && z > 6.1 && z < 11.4);
  };
  root.add(grassPatch(2600, [-17, -14, 17, 16], townY, (x, z) => noBlock(x, z) && !(x > -13 && x < -6 && z > -1 && z < 4.5), ["#9fdc9a", "#c4ee9c", "#7fcf9b", "#d6f2a0"], 31));
  root.add(
    flowerClumps([[-5, 7, 1.6, 26], [5, 8, 1.6, 26], [-13, 8, 2, 30], [12, 8, 2, 30], [-12, -10, 2, 26], [4, -11, 2, 26], [-4, 14, 1.4, 18], [4, 14, 1.4, 18]], townY, noBlock, ["#ff9ec0", "#fff3a0", "#c9a8ff", "#ffffff", "#ffb48a", "#a9d8ff"], 12),
  );

  // 広場の噴水
  const stone = toon({ color: "#f1e8f4", rim: "#fff" });
  const fountain = new THREE.Group();
  fountain.add(toonMesh(new THREE.CylinderGeometry(1.5, 1.6, 0.5, 28), stone, 0.012, LINE));
  const pool = new THREE.Mesh(new THREE.CylinderGeometry(1.32, 1.32, 0.04, 28), new THREE.MeshBasicMaterial({ color: "#a6dcf5" }));
  pool.position.y = 0.26;
  fountain.add(pool);
  const col = toonMesh(new THREE.CylinderGeometry(0.15, 0.2, 1.1, 12), stone, 0.01, LINE);
  col.position.y = 0.8;
  fountain.add(col);
  const bowl = toonMesh(new THREE.CylinderGeometry(0.6, 0.3, 0.2, 18), stone, 0.01, LINE);
  bowl.position.y = 1.3;
  fountain.add(bowl);
  const jet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), new THREE.MeshBasicMaterial({ color: "#d9f3ff", transparent: true, opacity: 0.8 }));
  jet.position.y = 1.55;
  fountain.add(jet);
  fountain.position.set(0, 0.22, 7.5);
  fountain.children.forEach((o) => (o.castShadow = true));
  root.add(fountain);
  blockers.push({ x: 0, z: 7.5, r: 1.9 });

  // 掲示板
  const board = new THREE.Group();
  const wood = toon({ color: "#d9a87e", rim: "#fff0e0" });
  for (const sx of [-1, 1]) {
    const p = toonMesh(roundedBoxGeo(0.16, 2.3, 0.16, 0.03), wood, 0.01, LINE);
    p.position.set(sx * 1.0, 1.15, 0);
    board.add(p);
  }
  const panel = toonMesh(roundedBoxGeo(2.4, 1.3, 0.14, 0.04), toon({ color: "#f5e3c3", rim: "#fff" }), 0.012, LINE);
  panel.position.y = 1.55;
  board.add(panel);
  const roof = toonMesh(roundedBoxGeo(2.8, 0.14, 0.7, 0.04), toon({ color: "#f9a9bd", rim: "#ffd7e6" }), 0.01, LINE);
  roof.position.set(0, 2.35, 0.1);
  roof.rotation.x = 0.15;
  board.add(roof);
  const rr = rng(5);
  for (let i = 0; i < 6; i++) {
    const memo = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.52), new THREE.MeshBasicMaterial({ color: ["#fff6a8", "#ffd1dc", "#cfe8ff", "#e1f5c8"][i % 4]! }));
    memo.position.set(-0.8 + (i % 3) * 0.8 + (rr() - 0.5) * 0.1, 1.85 - Math.floor(i / 3) * 0.55, 0.09);
    memo.rotation.z = (rr() - 0.5) * 0.25;
    board.add(memo);
  }
  const bl = labelSprite("掲示板", { scale: 1.3 });
  bl.position.set(0, 2.95, 0);
  board.add(bl);
  board.position.set(0, 0, -5);
  board.children.forEach((o) => (o.castShadow = true));
  root.add(board);
  blockers.push({ minX: -1.3, maxX: 1.3, minZ: -5.3, maxZ: -4.7 });

  // 道具屋（屋台）：しま模様のひさし、カウンター、店主
  const shop = new THREE.Group();
  const counter = toonMesh(roundedBoxGeo(1.1, 0.95, 3.0, 0.05), toon({ color: "#f1d3a8", rim: "#fff0e0" }), 0.012, LINE);
  counter.position.set(1.0, 0.475, 0);
  counter.castShadow = true;
  shop.add(counter);
  const stripe = canvasTex(128, 128, (g) => {
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 ? "#ffffff" : "#f4a3b5";
      g.fillRect(i * 22, 0, 22, 128);
    }
  }, [1, 1]);
  const awning = toonMesh(roundedBoxGeo(2.3, 0.14, 3.5, 0.04), toon({ color: "#ffffff", map: stripe, rim: "#fff" }), 0.012, LINE);
  awning.position.set(0.3, 2.45, 0);
  awning.rotation.z = 0.2;
  awning.castShadow = true;
  shop.add(awning);
  for (const sz of [-1, 1]) {
    const post = toonMesh(roundedBoxGeo(0.14, 2.4, 0.14, 0.03), toon({ color: "#c58a77", rim: "#ffd9c8" }), 0.01, LINE);
    post.position.set(-0.7, 1.2, sz * 1.6);
    shop.add(post);
    const post2 = post.clone();
    post2.position.set(1.4, 1.1, sz * 1.6);
    shop.add(post2);
  }
  // 並べた品物
  const goods = ["#ff9ec0", "#fff3a0", "#9fd8f2", "#c9a8ff", "#a6dd9a"];
  goods.forEach((c, i) => {
    const it = toonMesh(new THREE.SphereGeometry(0.11, 12, 10), toon({ color: c, rim: "#fff" }), 0.005, LINE);
    it.position.set(1.0, 1.06, -1.1 + i * 0.55);
    shop.add(it);
  });
  const sl = labelSprite("道具屋 ぬくもり堂", { scale: 2.2 });
  sl.position.set(0.4, 3.1, 0);
  shop.add(sl);
  shop.position.set(SHOP_POS.x, 0, SHOP_POS.z);
  root.add(shop);
  blockers.push({ minX: SHOP_POS.x - 1.0, maxX: SHOP_POS.x + 1.7, minZ: SHOP_POS.z - 1.9, maxZ: SHOP_POS.z + 1.9 });
  const chars: Character[] = [];
  const keeper = buildHeroineFor("b", { dress_color: "#f0d9b8", hair_color: "#7a5240", hat: "none", ribbon_color: "#e58aa4", collar_color: "#ffffff", shoe_color: "#8a5a44", outfit: "dress", long_hair: false, scale: 0.98, props: [] });
  keeper.root.position.set(SHOP_POS.x - 0.7, townY(SHOP_POS.x - 0.7, SHOP_POS.z), SHOP_POS.z);
  keeper.root.rotation.y = Math.PI / 2;
  root.add(keeper.root);
  chars.push(keeper);

  // 家々
  const houses: [number, number, number, string, string, number][] = [
    [-9, -9, 0.2, "#fff0e1", "#f9a9bd", 3.4],
    [5.5, -10.5, -0.15, "#ffe8d4", "#a9d3f2", 3.8],
    [-13, 9.5, 0.7, "#f5ecff", "#c8a9f0", 3.2],
    [11, 10.5, -0.6, "#fff6dc", "#f7c27a", 3.4],
    [-4.5, -10.5, 0, "#e9f6ec", "#8fd4a8", 3.0],
  ];
  houses.forEach(([x, z, yaw, wall, roofC, w]) => {
    const c = cottage({ w, d: 3.0, h: 2.4, wall, roof: roofC });
    c.position.set(x, townY(x, z), z);
    c.rotation.y = yaw;
    root.add(c);
    blockers.push({ x, z, r: w * 0.62 });
  });
  // クロードの工房（町の東）
  {
    const c = cottage({ w: 3.6, d: 3.0, h: 2.5, wall: "#fff3e6", roof: "#e9967a", doorColor: "#d9573b" });
    c.position.set(11, townY(11, -9.4), -9.4);
    root.add(c);
    blockers.push({ minX: 9.1, maxX: 12.9, minZ: -11.1, maxZ: -7.8 });
    const sl2 = labelSprite("クロードの書庫", { scale: 1.6 });
    sl2.position.set(11, 4.6, -9.4);
    root.add(sl2);
    const desk = toonMesh(roundedBoxGeo(1.3, 0.8, 0.7, 0.05), toon({ color: "#e5c394", rim: "#fff0e0" }), 0.01, LINE);
    desk.position.set(11, 0.4, -7.2);
    root.add(desk);
    blockers.push({ minX: 10.3, maxX: 11.7, minZ: -7.6, maxZ: -6.9 });
  }
  // 街灯・ベンチ・木
  for (const [x, z] of [[-3.5, 4.8], [3.5, 4.8], [-3.5, 10.5], [3.5, 10.5]] as [number, number][]) {
    const pole = toonMesh(new THREE.CylinderGeometry(0.05, 0.07, 1.9, 10), toon({ color: "#8b6f86", rim: "#e9d6ff" }), 0.008, LINE);
    pole.position.set(x, townY(x, z) + 0.95, z);
    root.add(pole);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.4, 0.9) }));
    head.position.set(x, townY(x, z) + 2.0, z);
    root.add(head);
    blockers.push({ x, z, r: 0.2 });
  }
  for (const [x, z, s, k] of [[-14, -2, 1.3, "green"], [14.5, 4, 1.2, "blossom"], [-15, -11, 1.5, "green"], [15, -12, 1.4, "blossom"], [-8.5, 13, 1.2, "blossom"], [8, 14, 1.2, "green"]] as [number, number, number, "green" | "blossom"][]) {
    root.add(buildTree(x, z, Math.floor(x * 7 + z), k, s));
    blockers.push({ x, z, r: 0.5 * s });
  }
  root.add(pines([[-16, 3, 1.3], [-16.5, -4, 1.5], [16.5, 8, 1.4], [16.5, -6, 1.5], [-3, -13, 1.6], [2, -13.5, 1.5], [-10, 15, 1.3], [12, 15.5, 1.4]], townY, false));
  root.add(rock(7, 6, 0.8, townY), rock(-7.5, 7, 0.7, townY));
  blockers.push({ x: 7, z: 6, r: 0.8 }, { x: -7.5, z: 7, r: 0.7 });

  // 出口
  root.add(exitGate("おうちへ", 0, 15.2, 0, townY));
  root.add(exitGate("森へ", 16.0, 0.5, -Math.PI / 2, townY));
  root.add(exitGate("池へ", -16.0, -6, Math.PI / 2, townY));

  return {
    id: "town",
    root,
    groundY: townY,
    bounds: { minX: -16.4, maxX: 16.4, minZ: -13.5, maxZ: 15.6 },
    inside: (x, z) => x > -16.4 && x < 16.4 && z > -13.5 && z < 15.6,
    blockers,
    exits: [
      { to: "home_exterior", node: "HomeExit", x: 0, z: 15.2, r: 1.0 },
      { to: "forest", node: "ForestExit", x: 16.0, z: 0.5, r: 1.0 },
      { to: "pond", node: "PondExit", x: -16.0, z: -6, r: 1.0 },
    ],
    spawns: {
      from_home: { x: 0, z: 12.6, yaw: Math.PI },
      from_forest: { x: 14.4, z: 0.5, yaw: -Math.PI / 2 },
      from_pond: { x: -14.4, z: -6, yaw: Math.PI / 2 },
    },
    spots: [
      { spot: "board", x: 0, z: -3.6, r: 1.9, label: "掲示板を見る" },
      { spot: "shop", x: SHOP_POS.x + 2.2, z: SHOP_POS.z, r: 1.7, label: "道具屋に話しかける" },
    ],
    update(t, dt) {
      jet.scale.setScalar(1 + Math.sin(t * 4) * 0.12);
      for (const c of chars) c.update(dt, t, 0);
      root.traverse((o) => {
        if (o.name === "ExitRing") ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.3 + (0.5 + Math.sin(t * 3) * 0.5) * 0.4;
      });
    },
  };
}
