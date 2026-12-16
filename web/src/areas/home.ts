import * as THREE from "three";
import { toon, toonMesh } from "../toon";
import { buildWorld, groundY as yardY, YARD_CIRCLES, FENCE_Z, FENCE_X1, LINE, roundedBoxGeo, plasterTex, canvasTex } from "../world";
import { exitGate, labelSprite } from "./kit";
import type { AreaView, Blocker } from "./types";

/** 自宅周辺（庭）。これまでの前庭の場面を、そのまま町への門つきの庭にした。 */
export function buildHomeExterior(): AreaView {
  const world = buildWorld();
  const root = new THREE.Group();
  root.name = "home_exterior";
  root.add(world.root);
  const hb = world.house.blocker;
  const doorZ = -3.3;
  root.add(exitGate("おうちの中", 0, doorZ + 0.5, 0, yardY));
  // 扉の手前だけ札を出す（門の飾りは出口の目印）。町への出口は門の先。
  const townGate = exitGate("町へ", 1.15, 13.4, Math.PI, yardY);
  root.add(townGate);
  const blockers: Blocker[] = [{ minX: hb.minX, maxX: hb.maxX, minZ: hb.minZ - 6, maxZ: hb.maxZ - 6 }];
  for (const [x, z, r] of YARD_CIRCLES) blockers.push({ x, z, r });
  const bounds = { minX: -11.4, maxX: FENCE_X1 - 0.6, minZ: -14, maxZ: FENCE_Z - 0.4 };
  return {
    id: "home_exterior",
    root,
    groundY: yardY,
    bounds: { minX: bounds.minX, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: 15 },
    inside(x, z) {
      if (z <= bounds.maxZ) return x > bounds.minX && x < bounds.maxX && z > bounds.minZ;
      // 門の先の小道
      return x > -1.5 && x < 3.0 && z < 14.8;
    },
    blockers,
    exits: [
      { to: "home_interior", node: "HouseDoor", x: 0, z: doorZ + 0.4, r: 0.9 },
      { to: "town", node: "TownExit", x: 1.15, z: 13.6, r: 1.0 },
    ],
    spawns: {
      from_home: { x: 0, z: -1.2, yaw: 0 },
      from_town: { x: 1.1, z: 11.4, yaw: Math.PI },
    },
    spots: [{ spot: "cat", x: -1.7, z: 1.9, r: 1.7, label: "黒猫に話しかける" }],
    update(t) {
      world.update(t);
      const k = 0.5 + Math.sin(t * 3) * 0.5;
      root.traverse((o) => {
        if (o.name === "ExitRing") ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.3 + k * 0.4;
      });
    },
  };
}

// ------------------------------------------------------------------ 自宅（中）

const RX = 4.2; // 部屋の半幅
const RZ = 3.6; // 部屋の奥行き（半分）

/** 自宅の中：背と横の壁だけ立てた、ドールハウスのような 1 部屋。 */
export function buildHomeInterior(): AreaView {
  const root = new THREE.Group();
  root.name = "home_interior";
  const gy = (): number => 0;
  const LINE_C = LINE;

  // 地面（外のやわらかい草）と床
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(40, 48).rotateX(-Math.PI / 2), toon({ color: "#bfe6a8", rim: null }));
  lawn.position.y = -0.3;
  lawn.receiveShadow = true;
  root.add(lawn);
  const floorTex = canvasTex(256, 256, (g) => {
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 ? "#f3d5b3" : "#f8dfc2";
      g.fillRect(0, i * 43, 256, 43);
      g.strokeStyle = "rgba(150,100,80,0.28)";
      g.lineWidth = 2;
      g.strokeRect(0, i * 43, 256, 43);
    }
  }, [4, 3]);
  const floor = toonMesh(roundedBoxGeo(RX * 2 + 0.6, 0.3, RZ * 2 + 0.6, 0.05), toon({ color: "#ffffff", map: floorTex, rim: "#fff0e0" }), 0.012, LINE_C);
  floor.position.set(0, -0.15, 0);
  floor.receiveShadow = true;
  root.add(floor);

  const wallM = toon({ color: "#ffffff", map: plasterTex("#ffeef0", [3, 1]), rim: "#fff0f6" });
  const trimM = toon({ color: "#c58a77", rim: "#ffd9c8" });
  const WH = 3.2;
  const back = toonMesh(roundedBoxGeo(RX * 2 + 0.4, WH, 0.3, 0.05), wallM, 0.014, LINE_C);
  back.position.set(0, WH / 2, -RZ - 0.15);
  back.castShadow = true;
  root.add(back);
  for (const sx of [-1, 1]) {
    const side = toonMesh(roundedBoxGeo(0.3, WH, RZ * 2 + 0.4, 0.05), wallM, 0.014, LINE_C);
    side.position.set(sx * (RX + 0.15), WH / 2, 0);
    side.castShadow = true;
    root.add(side);
  }
  // 巾木と梁
  const base = toonMesh(roundedBoxGeo(RX * 2, 0.22, 0.12, 0.03), trimM, 0.008, LINE_C);
  base.position.set(0, 0.11, -RZ + 0.05);
  root.add(base);
  const beam = toonMesh(roundedBoxGeo(RX * 2 + 0.4, 0.2, 0.34, 0.04), trimM, 0.01, LINE_C);
  beam.position.set(0, WH, -RZ - 0.15);
  root.add(beam);
  // 玄関の扉（奥の壁、左）
  const door = toonMesh(roundedBoxGeo(1.1, 2.1, 0.12, 0.04), toon({ color: "#8fd4c8", rim: "#e3fff8" }), 0.012, LINE_C);
  door.position.set(-2.8, 1.05, -RZ + 0.02);
  root.add(door);
  const knob = toonMesh(new THREE.SphereGeometry(0.06, 12, 10), toon({ color: "#ffd36e", rim: "#fff6cf" }), 0.004, LINE_C);
  knob.position.set(-2.45, 1.0, -RZ + 0.1);
  root.add(knob);
  // 窓（奥の壁、中央と右）
  const lights: THREE.Mesh[] = [];
  for (const wx of [-0.2, 3.0]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.2, 0.08), toon({ color: "#bfe3ff", emissive: "#ffe9b8", emissiveIntensity: 0.7, rim: "#fff" }));
    win.position.set(wx, 1.9, -RZ + 0.02);
    root.add(win);
    lights.push(win);
    const fr = toonMesh(roundedBoxGeo(1.35, 1.45, 0.1, 0.03), toon({ color: "#fffaf2", rim: "#ffe8f2" }), 0.008, LINE_C);
    fr.position.set(wx, 1.9, -RZ - 0.04);
    root.add(fr);
  }
  // ラグ
  const rug = new THREE.Mesh(new THREE.CircleGeometry(1.5, 40).rotateX(-Math.PI / 2), toon({ color: "#f9b9cd", rim: null }));
  rug.position.set(-1.5, 0.012, 0.6);
  rug.scale.set(1.0, 1, 1.3);
  root.add(rug);

  const furniture = (w: number, h: number, d: number, color: string, x: number, z: number): THREE.Mesh => {
    const m = toonMesh(roundedBoxGeo(w, h, d, 0.05), toon({ color, rim: "#fff0e0" }), 0.01, LINE_C);
    m.position.set(x, h / 2, z);
    m.castShadow = true;
    root.add(m);
    return m;
  };
  const blockers: Blocker[] = [];
  const addBlock = (cx: number, cz: number, w: number, d: number): void => {
    blockers.push({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2 });
  };
  // 台所の机（奥、中央より右）
  furniture(1.9, 0.9, 0.9, "#f1d3a8", 1.5, -2.7);
  const stove = furniture(0.7, 0.12, 0.5, "#6a6a78", 1.1, -2.7);
  stove.position.y = 0.96;
  addBlock(1.5, -2.7, 1.9, 0.9);
  const pot = toonMesh(new THREE.CylinderGeometry(0.17, 0.15, 0.2, 14), toon({ color: "#ff9ec0", rim: "#fff" }), 0.006, LINE_C);
  pot.position.set(1.1, 1.12, -2.7);
  root.add(pot);
  // 書斎の机（右の壁ぎわ）
  furniture(0.9, 0.85, 1.7, "#e5c394", RX - 0.75, 0.6);
  const book = furniture(0.3, 0.22, 0.4, "#9fb8e0", RX - 0.8, 0.2);
  book.position.y = 0.96;
  const lamp = toonMesh(new THREE.ConeGeometry(0.16, 0.22, 12), toon({ color: "#ffd95a", emissive: "#ffcf5a", emissiveIntensity: 0.5, rim: "#fff" }), 0.005, LINE_C);
  lamp.position.set(RX - 0.8, 1.1, 1.1);
  root.add(lamp);
  addBlock(RX - 0.75, 0.6, 0.9, 1.7);
  // 巻物の机（手前、右よりの小さな机）
  furniture(1.2, 0.8, 0.7, "#d9b186", 2.0, 2.3);
  const scroll = toonMesh(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 12).rotateZ(Math.PI / 2), toon({ color: "#fff3d6", rim: "#fff" }), 0.005, LINE_C);
  scroll.position.set(2.0, 0.88, 2.3);
  root.add(scroll);
  addBlock(2.0, 2.3, 1.2, 0.7);
  // ベッド（左の壁ぎわ）
  furniture(1.5, 0.45, 2.3, "#f2b6c8", -RX + 0.9, 1.4);
  const pil = furniture(1.2, 0.18, 0.5, "#ffffff", -RX + 0.9, 2.2);
  pil.position.y = 0.55;
  addBlock(-RX + 0.9, 1.4, 1.5, 2.3);
  // 食卓（左の壁ぎわ）。ドアから奥へ歩く帯（x -2.8 まわり）をふさがない
  furniture(0.9, 0.7, 0.9, "#e8c9a0", -3.7, -0.9);
  addBlock(-3.7, -0.9, 0.9, 0.9);

  // 灯り
  const warm = new THREE.PointLight("#ffd9a8", 12, 9, 2);
  warm.position.set(0, 2.6, 0.5);
  root.add(warm);

  const bounds = { minX: -RX + 0.3, maxX: RX - 0.3, minZ: -RZ + 0.5, maxZ: RZ - 0.25 };
  return {
    id: "home_interior",
    root,
    groundY: gy,
    bounds,
    inside: (x, z) => x > bounds.minX && x < bounds.maxX && z > bounds.minZ && z < bounds.maxZ,
    blockers,
    exits: [{ to: "home_exterior", node: "DoorExit", x: -2.8, z: -RZ + 0.85, r: 0.8 }],
    spawns: { door: { x: -2.8, z: -1.8, yaw: 0 } },
    spots: [
      { spot: "desk_kitchen", x: 1.5, z: -1.9, r: 1.4, label: "台所の机を調べる" },
      { spot: "desk_study", x: RX - 1.9, z: 0.6, r: 1.5, label: "書斎の机を調べる" },
      { spot: "scroll_desk", x: 2.0, z: 1.4, r: 1.3, label: "巻物を書く机を調べる" },
    ],
    update(t) {
      for (const w of lights) (w.material as THREE.MeshToonMaterial).emissiveIntensity = 0.65 + Math.sin(t * 0.8) * 0.05;
    },
  };
}
void labelSprite;
