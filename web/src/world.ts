import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { toon, toonMesh } from "./toon";
import { fbm, rng } from "./noise";

export const LINE = "#6a4660";

// ------------------------------------------------------------------ 地形

/** 小道の通る点（XZ）。家の扉から手前へゆるやかに曲がる。 */
export const PATH_PTS = [
  new THREE.Vector3(0, 0, -3.3),
  new THREE.Vector3(0.1, 0, -1.2),
  new THREE.Vector3(-0.9, 0, 0.9),
  new THREE.Vector3(-0.6, 0, 3.2),
  new THREE.Vector3(0.7, 0, 5.6),
  new THREE.Vector3(1.4, 0, 8.5),
  new THREE.Vector3(1.1, 0, 14),
  new THREE.Vector3(0.5, 0, 24),
];
const PATH = new THREE.CatmullRomCurve3(PATH_PTS, false, "catmullrom", 0.5);
const PATH_SAMPLES = PATH.getSpacedPoints(120);

export function distToPath(x: number, z: number): number {
  let best = 1e9;
  for (const p of PATH_SAMPLES) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < best) best = d;
  }
  return best;
}

/** 地面の高さ。庭は平らで、まわりはなだらかな丘になる。 */
export function groundY(x: number, z: number): number {
  const xe = x > 6 ? 6 + (x - 6) * 0.4 : x; // 東（右の庭）はゆるやかにのばす
  const r = Math.hypot(xe * 0.85, (z + 2) * 0.6);
  const hills = THREE.MathUtils.smoothstep(r, 8, 24) * (2.8 + fbm(x * 0.08 + 9, z * 0.08, 3) * 6.5);
  const rolling = (fbm(x * 0.22, z * 0.22, 3) - 0.35) * 0.32 * THREE.MathUtils.smoothstep(r, 2, 8);
  const pathFlat = 1 - THREE.MathUtils.smoothstep(distToPath(x, z), 0.9, 2.4);
  return (hills + rolling) * (1 - pathFlat * 0.8);
}

function buildGround(): THREE.Mesh {
  const size = 140;
  const seg = 220;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const grassA = new THREE.Color("#b6e2a0");
  const grassB = new THREE.Color("#dff0a8");
  const grassC = new THREE.Color("#93d6a8");
  const hill = new THREE.Color("#c3d6ff");
  const pathC = new THREE.Color("#ffe9c9");
  const pathE = new THREE.Color("#f5cfae");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = groundY(x, z);
    pos.setY(i, y);
    const n = fbm(x * 0.15 + 3, z * 0.15, 3);
    c.copy(grassA).lerp(grassB, THREE.MathUtils.smoothstep(n, 0.4, 0.75)).lerp(grassC, THREE.MathUtils.smoothstep(fbm(x * 0.05, z * 0.05 + 7, 2), 0.55, 0.8) * 0.6);
    c.lerp(hill, THREE.MathUtils.smoothstep(y, 2.5, 9) * 0.55);
    const d = distToPath(x, z);
    const w = 1 - THREE.MathUtils.smoothstep(d, 0.55, 0.95);
    const edge = (1 - THREE.MathUtils.smoothstep(d, 0.8, 1.15)) * (1 - w);
    c.lerp(pathE, edge * 0.8).lerp(pathC, w);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, toon({ color: "#ffffff", vertexColors: true, rim: null }));
  m.receiveShadow = true;
  m.name = "Ground";
  return m;
}

// ------------------------------------------------------------------ テクスチャ

export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat?: [number, number]): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...repeat);
  }
  return t;
}

export function plasterTex(base: string, repeat: [number, number]): THREE.CanvasTexture {
  const r = rng(5);
  return canvasTex(256, 256, (g) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1800; i++) {
      g.fillStyle = `rgba(${r() < 0.5 ? "255,255,255" : "190,150,150"},${0.03 + r() * 0.05})`;
      g.beginPath();
      g.arc(r() * 256, r() * 256, 1 + r() * 4, 0, Math.PI * 2);
      g.fill();
    }
  }, repeat);
}

export function tileTex(a: string, b: string, repeat: [number, number]): THREE.CanvasTexture {
  return canvasTex(256, 256, (g) => {
    const rows = 4;
    const cols = 4;
    for (let y = 0; y < rows; y++) {
      for (let x = -1; x < cols; x++) {
        const ox = (y % 2) * (256 / cols / 2);
        const tx = x * (256 / cols) + ox;
        const ty = y * (256 / rows);
        const grad = g.createLinearGradient(0, ty, 0, ty + 64);
        grad.addColorStop(0, a);
        grad.addColorStop(1, b);
        g.fillStyle = grad;
        g.beginPath();
        g.roundRect(tx + 2, ty + 2, 256 / cols - 4, 64 - 3, [4, 4, 22, 22]);
        g.fill();
        g.strokeStyle = "rgba(120,60,90,0.22)";
        g.lineWidth = 2;
        g.stroke();
      }
    }
  }, repeat);
}

export function stoneTex(repeat: [number, number]): THREE.CanvasTexture {
  const r = rng(9);
  return canvasTex(256, 256, (g) => {
    g.fillStyle = "#e4d9ec";
    g.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 4; y++) {
      let x = (y % 2) * 30;
      while (x < 256) {
        const w = 50 + r() * 40;
        g.fillStyle = `hsl(${270 + r() * 30},${18 + r() * 12}%,${84 + r() * 8}%)`;
        g.beginPath();
        g.roundRect(x + 2, y * 64 + 2, w - 4, 60, 10);
        g.fill();
        x += w;
      }
    }
  }, repeat);
}

// ------------------------------------------------------------------ 家

export function box(w: number, h: number, d: number, mat: THREE.Material, outline = 0.012): THREE.Mesh {
  return toonMesh(new THREE.BoxGeometry(w, h, d), mat, outline, LINE);
}

export function roundedBoxGeo(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 4, curveSegments: 6 });
  g.translate(0, 0, -(d - 2 * r) / 2);
  return g;
}

export function window3(w: number, h: number, withShutters: boolean, flowers: boolean): THREE.Group {
  const g = new THREE.Group();
  const frameM = toon({ color: "#fffaf2", rim: "#ffe8f2" });
  const glassM = toon({ color: "#bfe3ff", emissive: "#ffe2a8", emissiveIntensity: 0.55, rim: "#ffffff" });
  const frame = toonMesh(roundedBoxGeo(w + 0.22, h + 0.22, 0.14, 0.03), frameM, 0.008, LINE);
  g.add(frame);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.1), glassM);
  glass.position.z = 0.04;
  g.add(glass);
  const barM = frameM;
  const v = box(0.045, h, 0.05, barM, 0.004);
  v.position.z = 0.1;
  g.add(v);
  const hbar = box(w, 0.045, 0.05, barM, 0.004);
  hbar.position.z = 0.1;
  g.add(hbar);
  // まどのひさし
  const sill = toonMesh(roundedBoxGeo(w + 0.5, 0.1, 0.34, 0.03), frameM, 0.006, LINE);
  sill.position.set(0, -(h / 2) - 0.16, 0.12);
  g.add(sill);
  if (withShutters) {
    for (const sx of [-1, 1]) {
      const sh = toonMesh(roundedBoxGeo(0.34, h + 0.1, 0.08, 0.025), toon({ color: "#a8e0cf", rim: "#e6fff7" }), 0.007, LINE);
      sh.position.set(sx * (w / 2 + 0.36), 0, 0.08);
      g.add(sh);
      for (let i = 0; i < 5; i++) {
        const slat = box(0.26, 0.022, 0.03, toon({ color: "#8fd0bb" }), 0);
        slat.position.set(sx * (w / 2 + 0.36), -h / 2 + 0.2 + i * (h / 5.2), 0.14);
        g.add(slat);
      }
    }
  }
  if (flowers) {
    const bx = toonMesh(roundedBoxGeo(w + 0.3, 0.22, 0.3, 0.03), toon({ color: "#ffd3b8", rim: "#fff" }), 0.007, LINE);
    bx.position.set(0, -(h / 2) - 0.34, 0.3);
    g.add(bx);
    const r = rng(33);
    const cols = ["#ff9ec0", "#fff3a0", "#c9a8ff", "#ffffff", "#ffb48a"];
    for (let i = 0; i < 11; i++) {
      const f = toonMesh(new THREE.SphereGeometry(0.07 + r() * 0.04, 12, 10), toon({ color: cols[i % cols.length], rim: "#fff" }), 0.004, LINE);
      f.position.set(-w / 2 + 0.05 + (i / 10) * (w - 0.1), -(h / 2) - 0.14 + r() * 0.06, 0.34 + (r() - 0.5) * 0.1);
      g.add(f);
      const leaf = toonMesh(new THREE.SphereGeometry(0.08, 10, 8), toon({ color: "#8fd69c", rim: "#e5ffe0" }));
      leaf.scale.set(1.4, 0.7, 1);
      leaf.position.set(f.position.x + 0.05, -(h / 2) - 0.24, 0.34);
      g.add(leaf);
    }
  }
  return g;
}

export interface House {
  group: THREE.Group;
  smoke: THREE.Mesh[];
  lamps: THREE.PointLight[];
  /** プレイヤーが入れない範囲（XZ の矩形） */
  blocker: { minX: number; maxX: number; minZ: number; maxZ: number };
}

function buildHouse(): House {
  const g = new THREE.Group();
  g.name = "House";
  const plaster = toon({ color: "#ffffff", map: plasterTex("#fff0e1", [2, 1]), rim: "#ffe0ee" });
  const plasterUp = toon({ color: "#ffffff", map: plasterTex("#ffe8ee", [2, 1]), rim: "#fff0f6" });
  const stone = toon({ color: "#ffffff", map: stoneTex([3, 1]), rim: "#f3e8ff" });
  const timber = toon({ color: "#c58a77", rim: "#ffd9c8" });
  const roofM = toon({ color: "#ffffff", map: tileTex("#f9a9bd", "#e98aa5", [5, 3]), rim: "#ffd7e6", rimStrength: 0.35 });
  const roofSide = toon({ color: "#e98aa5", rim: "#ffd7e6" });

  const W = 5.6;
  const D = 4.2;
  // 土台
  const base = toonMesh(roundedBoxGeo(W + 0.3, 0.55, D + 0.3, 0.05), stone, 0.012, LINE);
  base.position.y = 0.27;
  g.add(base);
  // 1階
  const f1 = toonMesh(roundedBoxGeo(W, 2.3, D, 0.07), plaster, 0.014, LINE);
  f1.position.y = 0.55 + 1.15;
  g.add(f1);
  // 2階（すこしはり出す）
  const f2 = toonMesh(roundedBoxGeo(W + 0.25, 2.1, D + 0.2, 0.07), plasterUp, 0.014, LINE);
  f2.position.y = 0.55 + 2.3 + 1.05;
  g.add(f2);
  // はり出しの梁
  const beam = toonMesh(roundedBoxGeo(W + 0.32, 0.22, D + 0.27, 0.04), timber, 0.01, LINE);
  beam.position.y = 0.55 + 2.3;
  g.add(beam);
  // 柱（ハーフティンバー風）
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const post = toonMesh(roundedBoxGeo(0.2, 2.3, 0.2, 0.04), timber, 0.008, LINE);
      post.position.set(sx * (W / 2 - 0.02), 0.55 + 1.15, sz * (D / 2 - 0.02));
      g.add(post);
      const post2 = toonMesh(roundedBoxGeo(0.2, 2.1, 0.2, 0.04), timber, 0.008, LINE);
      post2.position.set(sx * (W / 2 + 0.1), 0.55 + 2.3 + 1.05, sz * (D / 2 + 0.08));
      g.add(post2);
    }
  }
  // 屋根（2枚の傾いた板＋破風）
  const roofY = 0.55 + 2.3 + 2.1;
  const pitch = 0.62;
  const half = W / 2 + 0.9;
  const slabLen = half / Math.cos(pitch);
  const roofGroup = new THREE.Group();
  roofGroup.position.y = roofY;
  for (const sx of [-1, 1]) {
    const slab = toonMesh(roundedBoxGeo(slabLen, 0.22, D + 1.5, 0.05), roofM, 0.014, LINE);
    slab.rotation.z = -sx * pitch;
    slab.position.set(sx * (half / 2), Math.tan(pitch) * half * 0.5 - 0.0, 0.1);
    roofGroup.add(slab);
  }
  const ridge = toonMesh(new THREE.CylinderGeometry(0.15, 0.15, D + 1.55, 16).rotateX(Math.PI / 2), roofSide, 0.01, LINE);
  ridge.position.set(0, Math.tan(pitch) * half + 0.07, 0.1);
  roofGroup.add(ridge);
  // 破風の三角（前と後ろ）
  const tri = new THREE.Shape();
  tri.moveTo(-half + 0.3, 0.0);
  tri.lineTo(half - 0.3, 0.0);
  tri.lineTo(0, Math.tan(pitch) * half - 0.1);
  tri.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(tri, { depth: 0.12, bevelEnabled: false });
  for (const sz of [-1, 1]) {
    const gable = toonMesh(gableGeo, plasterUp, 0.01, LINE);
    gable.position.set(0, -0.02, sz * (D / 2 + 0.1) - (sz > 0 ? 0 : 0.12));
    roofGroup.add(gable);
  }
  g.add(roofGroup);
  // まる窓（屋根裏）
  const attic = new THREE.Group();
  const af = toonMesh(new THREE.TorusGeometry(0.34, 0.07, 12, 32), toon({ color: "#fffaf2", rim: "#ffe8f2" }), 0.007, LINE);
  const ag = new THREE.Mesh(new THREE.CircleGeometry(0.34, 28), toon({ color: "#bfe3ff", emissive: "#ffe2a8", emissiveIntensity: 0.6, rim: "#fff" }));
  ag.position.z = 0.0;
  attic.add(af, ag);
  attic.position.set(0, roofY + 0.78, D / 2 + 0.2);
  g.add(attic);
  // 煙突
  const chimney = toonMesh(roundedBoxGeo(0.7, 1.9, 0.7, 0.05), stone, 0.012, LINE);
  chimney.position.set(1.7, roofY + 1.5, -0.4);
  g.add(chimney);
  const cap = toonMesh(roundedBoxGeo(0.92, 0.18, 0.92, 0.04), toon({ color: "#e98aa5", rim: "#fff0f6" }), 0.01, LINE);
  cap.position.set(1.7, roofY + 2.5, -0.4);
  g.add(cap);
  const smoke: THREE.Mesh[] = [];
  for (let i = 0; i < 5; i++) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.6, fog: true, depthWrite: false }));
    s.userData.k = i / 5;
    smoke.push(s);
    g.add(s);
  }
  // 玄関ポーチ
  const door = new THREE.Group();
  door.position.set(0, 0.55, D / 2 + 0.02);
  const arch = new THREE.Shape();
  arch.moveTo(-0.55, 0);
  arch.lineTo(-0.55, 1.45);
  arch.absarc(0, 1.45, 0.55, Math.PI, 0, true);
  arch.lineTo(0.55, 0);
  arch.closePath();
  const doorGeo = new THREE.ExtrudeGeometry(arch, { depth: 0.12, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 });
  const doorM = toonMesh(doorGeo, toon({ color: "#8fd4c8", rim: "#e3fff8" }), 0.012, LINE);
  door.add(doorM);
  const frame = new THREE.Shape();
  frame.moveTo(-0.7, 0);
  frame.lineTo(-0.7, 1.45);
  frame.absarc(0, 1.45, 0.7, Math.PI, 0, true);
  frame.lineTo(0.7, 0);
  frame.closePath();
  const holeFrame = new THREE.Path();
  holeFrame.moveTo(-0.58, 0);
  holeFrame.lineTo(-0.58, 1.45);
  holeFrame.absarc(0, 1.45, 0.58, Math.PI, 0, true);
  holeFrame.lineTo(0.58, 0);
  holeFrame.closePath();
  frame.holes.push(holeFrame);
  const fr = toonMesh(new THREE.ExtrudeGeometry(frame, { depth: 0.2, bevelEnabled: false }), toon({ color: "#fffaf2", rim: "#ffe8f2" }), 0.008, LINE);
  fr.position.z = -0.02;
  door.add(fr);
  const panel = toonMesh(roundedBoxGeo(0.36, 0.5, 0.05, 0.02), toon({ color: "#7cc0b4" }), 0.004, LINE);
  panel.position.set(0, 0.4, 0.2);
  door.add(panel);
  const panel2 = toonMesh(roundedBoxGeo(0.36, 0.5, 0.05, 0.02), toon({ color: "#7cc0b4" }), 0.004, LINE);
  panel2.position.set(0, 1.0, 0.2);
  door.add(panel2);
  const knob = toonMesh(new THREE.SphereGeometry(0.055, 14, 12), toon({ color: "#ffd36e", rim: "#fff6cf" }), 0.004, LINE);
  knob.position.set(0.34, 0.85, 0.2);
  door.add(knob);
  const winRound = new THREE.Mesh(new THREE.CircleGeometry(0.17, 24), toon({ color: "#bfe3ff", emissive: "#ffe2a8", emissiveIntensity: 0.55 }));
  winRound.position.set(0, 1.62, 0.17);
  door.add(winRound);
  g.add(door);
  // 玄関の階段・マット
  for (let i = 0; i < 2; i++) {
    const st = toonMesh(roundedBoxGeo(1.9 - i * 0.3, 0.2, 0.8 - i * 0.2, 0.05), stone, 0.01, LINE);
    st.position.set(0, 0.12 + (1 - i) * 0.0 + i * 0.2, D / 2 + 0.55 - i * 0.2 + 0.2);
    g.add(st);
  }
  const mat = toonMesh(roundedBoxGeo(0.9, 0.04, 0.55, 0.015), toon({ color: "#ffb7ce" }), 0.004, LINE);
  mat.position.set(0, 0.46, D / 2 + 0.8);
  g.add(mat);
  // ひさし
  const hood = toonMesh(roundedBoxGeo(2.5, 0.16, 1.4, 0.05), roofM, 0.012, LINE);
  hood.position.set(0, 0.55 + 2.35, D / 2 + 0.6);
  hood.rotation.x = 0.16;
  g.add(hood);
  for (const sx of [-1, 1]) {
    const post = toonMesh(new THREE.CylinderGeometry(0.07, 0.08, 2.4, 14), toon({ color: "#fffaf2", rim: "#ffe8f2" }), 0.008, LINE);
    post.position.set(sx * 1.05, 0.55 + 1.2, D / 2 + 1.1);
    g.add(post);
  }
  // ランタン
  const lamps: THREE.PointLight[] = [];
  for (const sx of [-1, 1]) {
    const lan = new THREE.Group();
    lan.position.set(sx * 0.95, 0.55 + 1.9, D / 2 + 0.2);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.2, 0.8) }));
    lan.add(bulb);
    const topc = toonMesh(new THREE.ConeGeometry(0.13, 0.12, 12), toon({ color: "#c58a77" }), 0.004, LINE);
    topc.position.y = 0.14;
    lan.add(topc);
    const pl = new THREE.PointLight("#ffd29a", 1.6, 4, 2);
    lan.add(pl);
    lamps.push(pl);
    g.add(lan);
  }
  // 窓
  const wy1 = 0.55 + 1.35;
  for (const sx of [-1, 1]) {
    const w = window3(0.85, 1.05, true, true);
    w.position.set(sx * 1.95, wy1, D / 2 + 0.06);
    g.add(w);
  }
  const wy2 = 0.55 + 2.3 + 1.1;
  for (const sx of [-1, 1]) {
    const w = window3(0.8, 1.0, true, sx > 0);
    w.position.set(sx * 1.15, wy2, D / 2 + 0.2);
    g.add(w);
  }
  // 側面の窓
  const ws = window3(0.8, 1.0, false, false);
  ws.position.set(W / 2 + 0.01, wy1, 0.3);
  ws.rotation.y = Math.PI / 2;
  g.add(ws);

  return {
    group: g,
    smoke,
    lamps,
    blocker: { minX: -W / 2 - 0.4, maxX: W / 2 + 0.4, minZ: -D / 2 - 0.4, maxZ: D / 2 + 0.2 },
  };
}

// ------------------------------------------------------------------ 木・花・草・柵

export function blobGeo(r: number, seed: number, detail = 3): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i));
    const n = 1 + (fbm(v.x * 1.4 + seed, v.y * 1.4 + v.z * 0.7 + seed, 3) - 0.5) * 0.45;
    v.multiplyScalar(n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const merged = g.index ? g.toNonIndexed() : g;
  // 同位置の頂点を共有して滑らかな法線にする
  merged.computeVertexNormals();
  return merged;
}

export function smoothBlob(r: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(r, 4);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)).normalize();
    const n = 1 + (fbm(v.x * 1.6 + seed, v.y * 1.6 + v.z * 1.1 + seed, 3) - 0.5) * 0.5;
    v.multiplyScalar(r * n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  // IcosahedronGeometry は非インデックス。位置で頂点を溶接して法線をなめらかに
  const welded = weld(g);
  welded.computeVertexNormals();
  return welded;
}

export function weld(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const map = new Map<string, number>();
  const verts: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      map.set(key, id);
      verts.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    }
    idx.push(id);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  out.setIndex(idx);
  return out;
}

export function tintGeo(g: THREE.BufferGeometry, bottom: THREE.Color, top: THREE.Color, y0: number, y1: number): void {
  const p = g.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    c.copy(bottom).lerp(top, THREE.MathUtils.smoothstep(p.getY(i), y0, y1));
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(cols, 3));
}

export function buildTree(x: number, z: number, seed: number, kind: "green" | "blossom", scale = 1): THREE.Group {
  const t = new THREE.Group();
  const r = rng(seed);
  const trunk = new THREE.LatheGeometry(
    [new THREE.Vector2(0.0, 0), new THREE.Vector2(0.34, 0), new THREE.Vector2(0.27, 0.5), new THREE.Vector2(0.2, 1.4), new THREE.Vector2(0.17, 2.3), new THREE.Vector2(0.0, 2.35)],
    16,
  );
  const trunkM = toonMesh(trunk, toon({ color: "#c79a86", rim: "#ffe0d0" }), 0.02, LINE);
  trunkM.rotation.z = 0.04;
  t.add(trunkM);
  const palette =
    kind === "blossom"
      ? [new THREE.Color("#ffc4dc"), new THREE.Color("#ffe3ee"), new THREE.Color("#f5a9cf")]
      : [new THREE.Color("#8fd49e"), new THREE.Color("#c7eaa0"), new THREE.Color("#6fc3a0")];
  const blobs = [
    [0, 3.6, 0, 1.7], [-1.2, 3.1, 0.3, 1.2], [1.25, 3.3, -0.2, 1.3], [0.2, 4.6, 0.2, 1.2], [-0.6, 3.9, 0.9, 1.0], [0.7, 3.8, 0.9, 1.0],
  ];
  blobs.forEach((b, i) => {
    const geo = smoothBlob(b[3] * (0.9 + r() * 0.2), seed + i * 3);
    tintGeo(geo, palette[2], palette[i % 2], -b[3], b[3]);
    const m = toonMesh(geo, toon({ color: "#ffffff", vertexColors: true, rim: kind === "blossom" ? "#fff4f9" : "#f7ffd9", rimStrength: 0.5 }), 0.03, kind === "blossom" ? "#9a5a7c" : "#4d6a5a");
    m.position.set(b[0], b[1], b[2]);
    t.add(m);
  });
  t.position.set(x, groundY(x, z) - 0.05, z);
  t.scale.setScalar(scale);
  t.rotation.y = r() * 6;
  return t;
}

export function buildBush(x: number, z: number, seed: number, color = "#8fd49e", flower?: string): THREE.Group {
  const g = new THREE.Group();
  const geo = smoothBlob(0.62, seed);
  tintGeo(geo, new THREE.Color(color).multiplyScalar(0.85), new THREE.Color(color).lerp(new THREE.Color("#ffffff"), 0.25), -0.5, 0.6);
  const m = toonMesh(geo, toon({ color: "#ffffff", vertexColors: true, rim: "#f7ffd9" }), 0.02, "#4d6a5a");
  m.scale.set(1.2, 0.85, 1.0);
  m.position.y = 0.4;
  g.add(m);
  if (flower) {
    const r = rng(seed);
    for (let i = 0; i < 9; i++) {
      const f = toonMesh(new THREE.SphereGeometry(0.06, 10, 8), toon({ color: flower, rim: "#fff" }), 0.004, LINE);
      const a = r() * Math.PI * 2;
      const rr = 0.45 + r() * 0.35;
      f.position.set(Math.cos(a) * rr * 1.1, 0.4 + r() * 0.55, Math.sin(a) * rr);
      g.add(f);
    }
  }
  g.position.set(x, groundY(x, z), z);
  return g;
}

function buildFlowers(): THREE.Group {
  const g = new THREE.Group();
  const r = rng(404);
  // 1輪の花（花びら5枚＋中心）を1つのジオメトリに
  const petals: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const p = new THREE.SphereGeometry(0.05, 8, 6);
    p.scale(1.1, 0.45, 0.8);
    p.translate(0.06, 0, 0);
    p.rotateY((i / 5) * Math.PI * 2);
    petals.push(p);
  }
  const head = mergeGeometries(petals)!;
  const center = new THREE.SphereGeometry(0.035, 8, 6);
  center.translate(0, 0.02, 0);
  const stem = new THREE.CylinderGeometry(0.008, 0.01, 0.3, 5);
  stem.translate(0, -0.15, 0);
  const headMat = toon({ color: "#ffffff", rim: "#ffffff" });
  const N = 760;
  const heads = new THREE.InstancedMesh(head, headMat, N);
  const centers = new THREE.InstancedMesh(center, toon({ color: "#ffd860", rim: "#fff" }), N);
  const stems = new THREE.InstancedMesh(stem, toon({ color: "#7cc78e", rim: "#e9ffd6" }), N);
  const cols = ["#ff9ec0", "#fff3a0", "#c9a8ff", "#ffffff", "#ffb48a", "#a9d8ff"].map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  let n = 0;
  const place = (x: number, z: number, s: number, c: THREE.Color): void => {
    if (n >= N) return;
    const y = groundY(x, z) + 0.28 * s;
    q.setFromEuler(new THREE.Euler((r() - 0.5) * 0.4, r() * 6, (r() - 0.5) * 0.4));
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s, s));
    heads.setMatrixAt(n, m);
    centers.setMatrixAt(n, m);
    stems.setMatrixAt(n, m);
    heads.setColorAt(n, c);
    n++;
  };
  // 小道の両わき・家のまわり・柵のそばに花の群れ
  const clumps: [number, number, number, number][] = [
    [-3.4, -1.2, 1.3, 40], [3.6, -0.8, 1.2, 36], [-2.4, 4.8, 1.4, 38], [3.1, 5.2, 1.3, 36], [-6.2, 1.5, 2.0, 55], [6.4, 3.0, 2.0, 55],
    [-2.8, -3.0, 1.0, 30], [2.9, -3.1, 1.0, 28], [-8.0, -2.0, 2.2, 40], [8.4, -1.0, 2.0, 38], [-1.4, 9.2, 1.4, 22], [3.2, 9.6, 1.3, 22],
    [13.5, 6.5, 2.0, 40], [9.5, 7.5, 1.6, 30], [14.5, -1.0, 2.2, 45], [9.0, -7.0, 1.8, 36], [13.0, -5.0, 1.6, 30], [6.0, 0.5, 1.4, 26],
  ];
  for (const [cx, cz, rad, count] of clumps) {
    const dom = cols[Math.floor(r() * cols.length)];
    for (let i = 0; i < count; i++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * rad;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (distToPath(x, z) < 1.05) continue;
      place(x, z, 0.8 + r() * 0.6, r() < 0.6 ? dom : cols[Math.floor(r() * cols.length)]);
    }
  }
  heads.count = centers.count = stems.count = n;
  for (const im of [heads, centers, stems]) {
    im.castShadow = false;
    im.receiveShadow = true;
    im.instanceMatrix.needsUpdate = true;
  }
  stems.instanceMatrix = heads.instanceMatrix;
  g.add(heads, centers, stems);
  return g;
}

function buildGrass(): THREE.InstancedMesh {
  const blade = new THREE.ConeGeometry(0.05, 0.38, 4, 1);
  blade.translate(0, 0.19, 0);
  const tuft: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const b = blade.clone();
    b.rotateZ((i - 1) * 0.35);
    b.rotateY(i * 2.1);
    tuft.push(b);
  }
  const geo = mergeGeometries(tuft)!;
  const N = 5600;
  const im = new THREE.InstancedMesh(geo, toon({ color: "#ffffff", rim: "#f6ffd0", rimStrength: 0.3 }), N);
  const r = rng(808);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  let n = 0;
  const c = new THREE.Color();
  const greens = ["#9fdc9a", "#c4ee9c", "#7fcf9b", "#d6f2a0"].map((s) => new THREE.Color(s));
  while (n < N) {
    const x = -14 + r() * 32;
    const z = (r() - 0.5) * 32 + 2;
    if (distToPath(x, z) < 1.1) continue;
    if (x > -3.2 && x < 3.2 && z > -8.6 && z < -3.0) continue; // 家の下
    q.setFromEuler(new THREE.Euler(0, r() * 6, 0));
    const s = 0.7 + r() * 1.0;
    m.compose(new THREE.Vector3(x, groundY(x, z), z), q, new THREE.Vector3(s, s * (0.8 + r() * 0.8), s));
    im.setMatrixAt(n, m);
    c.copy(greens[Math.floor(r() * greens.length)]);
    im.setColorAt(n, c);
    n++;
  }
  im.receiveShadow = true;
  return im;
}

export const FENCE_Z = 9.5;
export const FENCE_X1 = 17;

function buildFence(): THREE.Group {
  const g = new THREE.Group();
  const picketShape = new THREE.Shape();
  picketShape.moveTo(-0.07, 0);
  picketShape.lineTo(0.07, 0);
  picketShape.lineTo(0.07, 0.62);
  picketShape.quadraticCurveTo(0.07, 0.72, 0, 0.8);
  picketShape.quadraticCurveTo(-0.07, 0.72, -0.07, 0.62);
  picketShape.closePath();
  const picketGeo = new THREE.ExtrudeGeometry(picketShape, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2 });
  const mat = toon({ color: "#fffdf8", rim: "#ffdcec" });
  const segs: { a: THREE.Vector3; b: THREE.Vector3 }[] = [
    { a: new THREE.Vector3(-12, 0, FENCE_Z), b: new THREE.Vector3(-1.9, 0, FENCE_Z) },
    { a: new THREE.Vector3(3.3, 0, FENCE_Z), b: new THREE.Vector3(FENCE_X1, 0, FENCE_Z) },
    { a: new THREE.Vector3(-12, 0, FENCE_Z), b: new THREE.Vector3(-12, 0, -9) },
    { a: new THREE.Vector3(FENCE_X1, 0, FENCE_Z), b: new THREE.Vector3(FENCE_X1, 0, -9) },
  ];
  const pickets: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (const s of segs) {
    const len = s.a.distanceTo(s.b);
    const n = Math.floor(len / 0.3);
    const ang = Math.atan2(s.b.x - s.a.x, s.b.z - s.a.z) - Math.PI / 2;
    const dir = s.b.clone().sub(s.a).normalize();
    for (let i = 0; i <= n; i++) {
      const p = s.a.clone().addScaledVector(dir, (i / n) * len);
      q.setFromEuler(new THREE.Euler(0, ang, 0));
      m.compose(new THREE.Vector3(p.x, groundY(p.x, p.z) - 0.04, p.z), q, new THREE.Vector3(1, 0.92 + ((i * 7) % 5) * 0.03, 1));
      pickets.push(m.clone());
    }
    // 横木
    for (const h of [0.2, 0.5]) {
      const rail = toonMesh(roundedBoxGeo(len, 0.07, 0.05, 0.015), mat, 0.006, LINE);
      const mid = s.a.clone().add(s.b).multiplyScalar(0.5);
      rail.position.set(mid.x, groundY(mid.x, mid.z) + h, mid.z);
      rail.rotation.y = ang + Math.PI;
      rail.position.add(new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)).multiplyScalar(-0.04));
      g.add(rail);
    }
  }
  const im = new THREE.InstancedMesh(picketGeo, mat, pickets.length);
  pickets.forEach((p, i) => im.setMatrixAt(i, p));
  im.castShadow = true;
  im.receiveShadow = true;
  g.add(im);
  // 柵のうらがわのアウトライン代わりに、すこし太らせた暗い版
  const outMat = new THREE.MeshBasicMaterial({ color: LINE, side: THREE.BackSide });
  const imO = new THREE.InstancedMesh(picketGeo.clone().scale(1.18, 1.05, 2.2), outMat, pickets.length);
  pickets.forEach((p, i) => imO.setMatrixAt(i, p));
  g.add(imO);
  // 柵の入口の門柱
  for (const x of [-1.9, 3.3]) {
    const post = toonMesh(roundedBoxGeo(0.28, 1.2, 0.28, 0.05), mat, 0.01, LINE);
    post.position.set(x, groundY(x, FENCE_Z) + 0.58, FENCE_Z);
    g.add(post);
    const cap = toonMesh(new THREE.SphereGeometry(0.17, 16, 12), toon({ color: "#ffd36e", rim: "#fff6cf", emissive: "#ffcf5a", emissiveIntensity: 0.3 }), 0.006, LINE);
    cap.position.set(x, groundY(x, FENCE_Z) + 1.3, FENCE_Z);
    g.add(cap);
  }
  return g;
}

function buildPathExtras(): THREE.Group {
  const g = new THREE.Group();
  const r = rng(61);
  const stoneM = toon({ color: "#fff6ea", rim: "#ffe3ee" });
  // 小道の縁の丸い飛び石
  for (let i = 0; i < PATH_SAMPLES.length; i += 3) {
    const p = PATH_SAMPLES[i];
    const nxt = PATH_SAMPLES[Math.min(PATH_SAMPLES.length - 1, i + 1)];
    const dir = new THREE.Vector3(nxt.x - p.x, 0, nxt.z - p.z).normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    for (const s of [-1, 1]) {
      const off = 0.82 + r() * 0.12;
      const x = p.x + side.x * off * s;
      const z = p.z + side.z * off * s;
      const rock = toonMesh(new THREE.SphereGeometry(0.1 + r() * 0.07, 10, 8), stoneM, 0.006, LINE);
      rock.scale.y = 0.55;
      rock.position.set(x, groundY(x, z) + 0.03, z);
      g.add(rock);
    }
  }
  // 街灯
  const lamps: [number, number][] = [[-3.2, 1.2], [3.3, 3.8], [-2.6, 10.5]];
  for (const [x, z] of lamps) {
    const pole = toonMesh(new THREE.CylinderGeometry(0.045, 0.06, 1.7, 10), toon({ color: "#8b6f86", rim: "#e9d6ff" }), 0.008, LINE);
    pole.position.set(x, groundY(x, z) + 0.85, z);
    g.add(pole);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.4, 0.9) }));
    head.position.set(x, groundY(x, z) + 1.85, z);
    g.add(head);
    const hat = toonMesh(new THREE.ConeGeometry(0.2, 0.16, 12), toon({ color: "#8b6f86", rim: "#e9d6ff" }), 0.006, LINE);
    hat.position.set(x, groundY(x, z) + 2.05, z);
    g.add(hat);
    const l = new THREE.PointLight("#ffd29a", 1.4, 5, 2);
    l.position.copy(head.position);
    g.add(l);
  }
  // ポスト
  const mb = new THREE.Group();
  const post = toonMesh(new THREE.CylinderGeometry(0.05, 0.05, 0.95, 8), toon({ color: "#c79a86" }), 0.006, LINE);
  post.position.y = 0.47;
  mb.add(post);
  const boxG = toonMesh(roundedBoxGeo(0.42, 0.3, 0.3, 0.07), toon({ color: "#ff9ec0", rim: "#ffe3ee" }), 0.008, LINE);
  boxG.position.y = 1.08;
  mb.add(boxG);
  const flag = toonMesh(roundedBoxGeo(0.05, 0.2, 0.03, 0.01), toon({ color: "#ffd36e" }), 0.004, LINE);
  flag.position.set(0.24, 1.18, 0);
  mb.add(flag);
  mb.position.set(2.6, groundY(2.6, 7.4), 7.4);
  g.add(mb);
  // 岩
  for (const [x, z, s] of [[-4.6, -2.0, 0.55], [5.0, 2.0, 0.7], [-7.5, 5.5, 0.9]] as [number, number, number][]) {
    const geo = smoothBlob(0.5, x + z);
    tintGeo(geo, new THREE.Color("#c9bfe0"), new THREE.Color("#f1ecfb"), -0.4, 0.5);
    const rk = toonMesh(geo, toon({ color: "#ffffff", vertexColors: true, rim: "#fff" }), 0.02, LINE);
    rk.scale.set(s * 1.3, s * 0.8, s);
    rk.position.set(x, groundY(x, z) + 0.15, z);
    g.add(rk);
  }
  return g;
}

/** 庭のさえぎるもの（木・茂み・門柱・街灯）。 */
export const YARD_CIRCLES: [number, number, number][] = [
  [-6.8, -5.4, 0.5], [7.2, -4.2, 0.55], [-10.5, 1.0, 0.45], [11, 4.2, 0.45], [-3.4, -3.4, 0.55], [3.5, -3.4, 0.55], [-2.0, -3.3, 0.5], [2.3, -3.3, 0.5],
  [-7.8, 3.6, 0.6], [8.0, 6.0, 0.6], [-3.2, 1.2, 0.2], [3.3, 3.8, 0.2], [2.6, 7.4, 0.25], [-4.6, -2.0, 0.6], [5.0, 2.0, 0.7],
];

export interface World {
  root: THREE.Group;
  house: House;
  update(t: number): void;
}

export function buildWorld(): World {
  const root = new THREE.Group();
  root.name = "World";
  root.add(buildGround());
  const house = buildHouse();
  house.group.position.set(0, groundY(0, -6), -6);
  root.add(house.group);
  root.add(buildGrass());
  root.add(buildFlowers());
  root.add(buildFence());
  root.add(buildPathExtras());
  // 木
  root.add(buildTree(-6.8, -5.4, 1, "green", 1.15));
  root.add(buildTree(7.2, -4.2, 2, "blossom", 1.25));
  root.add(buildTree(-10.5, 1.0, 3, "green", 1.0));
  root.add(buildTree(11, 4.2, 4, "blossom", 0.95));
  root.add(buildTree(-14, -9, 5, "green", 1.4));
  root.add(buildTree(15, -10, 6, "green", 1.5));
  root.add(buildTree(-4, -15, 7, "blossom", 1.6));
  root.add(buildTree(5, -17, 8, "green", 1.6));
  root.add(buildTree(-9, 15, 9, "green", 1.1));
  root.add(buildTree(10, 16, 10, "blossom", 1.1));
  // 茂み
  root.add(buildBush(-3.4, -3.4, 21, "#8fd49e", "#ff9ec0"));
  root.add(buildBush(3.5, -3.4, 22, "#a6dd9a", "#fff3a0"));
  root.add(buildBush(-2.0, -3.3, 23, "#7fcf9b"));
  root.add(buildBush(2.3, -3.3, 24, "#8fd49e", "#c9a8ff"));
  root.add(buildBush(-7.8, 3.6, 25, "#9fdc9a", "#ffffff"));
  root.add(buildBush(8.0, 6.0, 26, "#8fd49e", "#ff9ec0"));
  const bounds = house.blocker;
  void bounds;
  return {
    root,
    house,
    update(t) {
      for (const s of house.smoke) {
        const k = (t * 0.12 + (s.userData.k as number)) % 1;
        s.position.set(1.7 + k * 0.9 + Math.sin(t + k * 6) * 0.1, 0.55 + 2.3 + 2.1 + 2.7 + k * 2.4, -0.4);
        s.scale.setScalar(0.5 + k * 1.3);
        (s.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - k) * Math.min(1, k * 6);
      }
    },
  };
}
