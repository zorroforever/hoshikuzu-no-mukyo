import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { toon, toonMesh } from "../toon";
import { fbm, rng } from "../noise";
import { LINE, roundedBoxGeo, smoothBlob, tintGeo, canvasTex } from "../world";
import type { Bounds } from "./types";

export { LINE };

/** 外側へ向かってせり上がる丘（箱庭のふちを隠す）。 */
export function ringHill(b: Bounds, x: number, z: number, seed = 0): number {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
  const d = Math.hypot(dx, dz);
  return THREE.MathUtils.smoothstep(d, 0.5, 13) * (3.2 + fbm(x * 0.07 + seed, z * 0.07, 3) * 7);
}

export function distToPolyline(x: number, z: number, pts: [number, number][]): number {
  let best = 1e9;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i]!;
    const [bx, bz] = pts[i + 1]!;
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz || 1;
    const t = THREE.MathUtils.clamp(((x - ax) * vx + (z - az) * vz) / l2, 0, 1);
    best = Math.min(best, Math.hypot(x - (ax + vx * t), z - (az + vz * t)));
  }
  return best;
}

export function makeTerrain(height: (x: number, z: number) => number, color: (x: number, z: number, y: number, c: THREE.Color) => void, size = 100, seg = 170): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = height(x, z);
    pos.setY(i, y);
    color(x, z, y, c);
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

/** 文字の看板（カメラへ向く）。 */
export function labelSprite(text: string, opts: { scale?: number; color?: string; bg?: string } = {}): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = opts.bg ?? "rgba(255,248,240,0.88)";
  g.beginPath();
  g.roundRect(8, 16, 496, 96, 40);
  g.fill();
  g.strokeStyle = "rgba(106,70,96,0.55)";
  g.lineWidth = 5;
  g.stroke();
  g.fillStyle = opts.color ?? "#6a4660";
  g.font = "bold 56px 'Hiragino Maru Gothic ProN','Noto Sans CJK JP','Noto Sans JP',sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  const s = opts.scale ?? 1.6;
  sp.scale.set(s, s / 4, 1);
  return sp;
}

/** 針葉樹の群れ（InstancedMesh）。points は [x, z, scale]。 */
export function pines(points: [number, number, number][], gy: (x: number, z: number) => number, snow = false): THREE.Group {
  const g = new THREE.Group();
  const trunk = new THREE.CylinderGeometry(0.12, 0.2, 1.0, 7);
  trunk.translate(0, 0.5, 0);
  const tiers: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const cone = new THREE.ConeGeometry(1.25 - i * 0.3, 1.5, 9);
    cone.translate(0, 1.55 + i * 0.95, 0);
    tintGeo(cone, new THREE.Color(snow ? "#9fc9c0" : "#6fb98f"), new THREE.Color(snow ? "#ffffff" : "#b9e59a"), 1.0 + i * 0.95, 2.3 + i * 0.95);
    tiers.push(cone);
  }
  const crown = mergeGeometries(tiers)!;
  const crownM = new THREE.InstancedMesh(crown, toon({ color: "#ffffff", vertexColors: true, rim: "#f7ffd9", rimStrength: 0.4 }), points.length);
  const trunkM = new THREE.InstancedMesh(trunk, toon({ color: "#b98e7a", rim: "#ffe0d0" }), points.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const r = rng(77 + points.length);
  points.forEach(([x, z, s], i) => {
    q.setFromEuler(new THREE.Euler(0, r() * 6, 0));
    m.compose(new THREE.Vector3(x, gy(x, z) - 0.05, z), q, new THREE.Vector3(s, s * (0.9 + r() * 0.3), s));
    crownM.setMatrixAt(i, m);
    trunkM.setMatrixAt(i, m);
  });
  crownM.castShadow = true;
  trunkM.castShadow = true;
  g.add(crownM, trunkM);
  return g;
}

export function rock(x: number, z: number, s: number, gy: (x: number, z: number) => number, tone: [string, string] = ["#c9bfe0", "#f1ecfb"], seed = 1): THREE.Mesh {
  const geo = smoothBlob(0.5, x + z + seed);
  tintGeo(geo, new THREE.Color(tone[0]), new THREE.Color(tone[1]), -0.4, 0.5);
  const rk = toonMesh(geo, toon({ color: "#ffffff", vertexColors: true, rim: "#fff" }), 0.02, LINE);
  rk.scale.set(s * 1.3, s * 0.85, s);
  rk.position.set(x, gy(x, z) + s * 0.2, z);
  rk.rotation.y = x * 3.1;
  rk.castShadow = true;
  return rk;
}

/** 出口：ふたつの柱と梁、行き先の札、足もとのひかる輪。 */
export function exitGate(label: string, x: number, z: number, yaw: number, gy: (x: number, z: number) => number): THREE.Group {
  const g = new THREE.Group();
  const wood = toon({ color: "#e9c4a4", rim: "#fff0e0" });
  const y = gy(x, z);
  for (const sx of [-1, 1]) {
    const p = toonMesh(roundedBoxGeo(0.22, 2.0, 0.22, 0.04), wood, 0.01, LINE);
    p.position.set(sx * 1.25, 1.0, 0);
    g.add(p);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.3, 0.8) }));
    orb.position.set(sx * 1.25, 2.12, 0);
    g.add(orb);
  }
  const beam = toonMesh(roundedBoxGeo(2.9, 0.2, 0.26, 0.04), wood, 0.01, LINE);
  beam.position.y = 1.95;
  g.add(beam);
  const sp = labelSprite(label, { scale: 1.9 });
  sp.position.y = 2.65;
  g.add(sp);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.15, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#fff2b8", transparent: true, opacity: 0.55, depthWrite: false }));
  ring.position.y = 0.06;
  ring.name = "ExitRing";
  g.add(ring);
  g.position.set(x, y, z);
  g.rotation.y = yaw;
  return g;
}

export function cottage(opts: { w: number; d: number; h: number; wall: string; roof: string; doorColor?: string }): THREE.Group {
  const { w, d, h } = opts;
  const g = new THREE.Group();
  const wall = toon({ color: opts.wall, rim: "#ffe8f2" });
  const body = toonMesh(roundedBoxGeo(w, h, d, 0.06), wall, 0.014, LINE);
  body.position.y = h / 2;
  body.castShadow = true;
  g.add(body);
  const roofM = toon({ color: opts.roof, rim: "#ffd7e6", rimStrength: 0.35 });
  const pitch = 0.62;
  const half = w / 2 + 0.35;
  const slabLen = half / Math.cos(pitch);
  for (const sx of [-1, 1]) {
    const slab = toonMesh(roundedBoxGeo(slabLen, 0.18, d + 0.7, 0.04), roofM, 0.012, LINE);
    slab.rotation.z = -sx * pitch;
    slab.position.set(sx * (half / 2), h + Math.tan(pitch) * half * 0.5, 0);
    slab.castShadow = true;
    g.add(slab);
  }
  const door = toonMesh(roundedBoxGeo(0.7, 1.3, 0.1, 0.03), toon({ color: opts.doorColor ?? "#8fd4c8", rim: "#e3fff8" }), 0.01, LINE);
  door.position.set(0, 0.65, d / 2 + 0.03);
  g.add(door);
  for (const sx of [-1, 1]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.06), toon({ color: "#bfe3ff", emissive: "#ffe2a8", emissiveIntensity: 0.55, rim: "#fff" }));
    win.position.set(sx * (w / 2 - 0.65), h * 0.58, d / 2 + 0.03);
    g.add(win);
  }
  return g;
}

/** 動く水面（さざ波の模様を流す）。 */
export function waterDisc(radius: number, color = "#9fd8f2", shape: "circle" | "rect" = "circle", w = 0, d = 0): { mesh: THREE.Mesh; tick(t: number): void } {
  const tex = canvasTex(256, 256, (g) => {
    g.fillStyle = "#e4f4ff";
    g.fillRect(0, 0, 256, 256);
    const r = rng(12);
    g.strokeStyle = "#ffffff";
    g.lineWidth = 3;
    for (let i = 0; i < 26; i++) {
      const x = r() * 256;
      const y = r() * 256;
      const l = 14 + r() * 26;
      g.beginPath();
      g.moveTo(x - l, y);
      g.quadraticCurveTo(x, y - 5, x + l, y);
      g.stroke();
    }
  }, [radius / 2.4, radius / 2.4]);
  const mat = new THREE.MeshBasicMaterial({ color, map: tex, transparent: true, opacity: 0.86, depthWrite: false });
  const geo = shape === "circle" ? new THREE.CircleGeometry(radius, 56).rotateX(-Math.PI / 2) : new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  return {
    mesh,
    tick(t) {
      tex.offset.set(t * 0.012, t * 0.02);
    },
  };
}

/** 雪（プレイヤーのまわりで降りつづける粒）。 */
export function snowfall(): { points: THREE.Points; tick(t: number, p: THREE.Vector3): void } {
  const N = 700;
  const geo = new THREE.BufferGeometry();
  const base = new Float32Array(N * 3);
  const r = rng(5);
  for (let i = 0; i < N; i++) {
    base[i * 3] = (r() - 0.5) * 30;
    base[i * 3 + 1] = r() * 14;
    base[i * 3 + 2] = (r() - 0.5) * 30;
  }
  const pos = new Float32Array(N * 3);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const points = new THREE.Points(geo, new THREE.PointsMaterial({ color: "#ffffff", size: 0.09, transparent: true, opacity: 0.9, depthWrite: false, fog: false }));
  points.frustumCulled = false;
  return {
    points,
    tick(t, p) {
      for (let i = 0; i < N; i++) {
        const bx = base[i * 3]!;
        const by = base[i * 3 + 1]!;
        const bz = base[i * 3 + 2]!;
        const y = (((by - t * 0.9) % 14) + 14) % 14;
        // プレイヤーのまわりを回り込ませて、どこにいても降って見える
        const wx = ((((bx + Math.sin(t * 0.5 + i) * 0.4 - p.x) % 30) + 45) % 30) - 15 + p.x;
        const wz = ((((bz + Math.cos(t * 0.4 + i) * 0.4 - p.z) % 30) + 45) % 30) - 15 + p.z;
        pos[i * 3] = wx;
        pos[i * 3 + 1] = p.y - 1 + y;
        pos[i * 3 + 2] = wz;
      }
      (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}

/** 草（インスタンス）。area は [minX,minZ,maxX,maxZ]。ok が false の場所には生やさない。 */
export function grassPatch(n: number, area: [number, number, number, number], gy: (x: number, z: number) => number, ok: (x: number, z: number) => boolean, palette: string[], seed = 808): THREE.InstancedMesh {
  const blade = new THREE.ConeGeometry(0.05, 0.38, 4, 1);
  blade.translate(0, 0.19, 0);
  const tuft: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const b = blade.clone();
    b.rotateZ((i - 1) * 0.35);
    b.rotateY(i * 2.1);
    tuft.push(b);
  }
  const im = new THREE.InstancedMesh(mergeGeometries(tuft)!, toon({ color: "#ffffff", rim: "#f6ffd0", rimStrength: 0.3 }), n);
  const r = rng(seed);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const cols = palette.map((s) => new THREE.Color(s));
  let k = 0;
  let guard = 0;
  while (k < n && guard++ < n * 20) {
    const x = area[0] + r() * (area[2] - area[0]);
    const z = area[1] + r() * (area[3] - area[1]);
    if (!ok(x, z)) continue;
    q.setFromEuler(new THREE.Euler(0, r() * 6, 0));
    const s = 0.7 + r() * 1.0;
    m.compose(new THREE.Vector3(x, gy(x, z), z), q, new THREE.Vector3(s, s * (0.8 + r() * 0.8), s));
    im.setMatrixAt(k, m);
    im.setColorAt(k, cols[Math.floor(r() * cols.length)]!);
    k++;
  }
  im.count = k;
  im.receiveShadow = true;
  return im;
}

/** 小さな花の群れ。 */
export function flowerClumps(clumps: [number, number, number, number][], gy: (x: number, z: number) => number, ok: (x: number, z: number) => boolean, palette: string[], seed = 404): THREE.Group {
  const g = new THREE.Group();
  const r = rng(seed);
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
  const total = clumps.reduce((a, c) => a + c[3], 0);
  const heads = new THREE.InstancedMesh(head, toon({ color: "#ffffff", rim: "#ffffff" }), total);
  const centers = new THREE.InstancedMesh(center, toon({ color: "#ffd860", rim: "#fff" }), total);
  const cols = palette.map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  let n = 0;
  for (const [cx, cz, rad, count] of clumps) {
    const dom = cols[Math.floor(r() * cols.length)]!;
    for (let i = 0; i < count; i++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * rad;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (!ok(x, z)) continue;
      const s = 0.8 + r() * 0.6;
      q.setFromEuler(new THREE.Euler((r() - 0.5) * 0.4, r() * 6, (r() - 0.5) * 0.4));
      m.compose(new THREE.Vector3(x, gy(x, z) + 0.14 * s, z), q, new THREE.Vector3(s, s, s));
      heads.setMatrixAt(n, m);
      centers.setMatrixAt(n, m);
      heads.setColorAt(n, r() < 0.6 ? dom : cols[Math.floor(r() * cols.length)]!);
      n++;
    }
  }
  heads.count = centers.count = n;
  g.add(heads, centers);
  return g;
}
