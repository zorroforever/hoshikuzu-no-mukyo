/**
 * キャラクターの読み込み口はここ1か所（loadHeroine / loadCat）。
 * 自前の形（Lathe・押し出し・頭にそわせた面）で組んだ仮モデルを返す。VRM に差し替えるときは README の手順（?vrm=URL）を参照。
 *
 * 案の切り替え：?cat=a|b|c と ?face=a|b|c（README 参照）。
 */
import * as THREE from "three";
import { toon, toonMesh } from "./toon";
import { paintFace, type FaceStyle } from "./faces";

export interface Character {
  root: THREE.Object3D;
  /** speed: 現在の移動速度（0 なら待機） */
  update(dt: number, t: number, speed: number): void;
  /** カメラが見る点（頭のあたり）のローカル位置 */
  focus: THREE.Vector3;
  /** 主人公：黒猫をのせる左肩の位置（ローカル座標）。 */
  catMount?: THREE.Object3D;
  /** 黒猫：肩にのっているか（しっぽの形が変わる）。 */
  setMounted?(on: boolean): void;
}

/** a|b|c は設定画の前に待っていた案（?cat= / ?face= で呼べる）。s が設定画どおり（既定）。 */
export type CatVariant = "a" | "b" | "c" | "s";
export type FaceVariant = FaceStyle;
export const DEFAULT_CAT: CatVariant = "s";
export const DEFAULT_FACE: FaceVariant = "s";

const LINE = "#6a4660"; // アウトラインのあたたかい濃色
const lathe = (pts: [number, number][], seg = 40): THREE.LatheGeometry =>
  new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);

/** 点列を Catmull-Rom でなめらかにしたプロファイル。 */
function smoothProfile(pts: [number, number][], n = 28): [number, number][] {
  const curve = new THREE.CatmullRomCurve3(pts.map(([r, y]) => new THREE.Vector3(r, y, 0)), false, "centripetal");
  return curve.getPoints(n).map((p) => [Math.max(0, p.x), p.y] as [number, number]);
}

function sphere(r: number, sx = 1, sy = 1, sz = 1, seg = 40): THREE.SphereGeometry {
  const g = new THREE.SphereGeometry(r, seg, Math.round(seg * 0.7));
  g.scale(sx, sy, sz);
  return g;
}

const SKIN = "#fff0e6";

// ------------------------------------------------------------------ 共通：頭にそわせる形

interface Ell {
  r: number;
  sx: number;
  sy: number;
  sz: number;
}
type PFn = (lon: number, lat: number, k?: number) => THREE.Vector3;

/** 楕円体の表面の点。lon は正面（+Z）から右（+X）へ、lat は赤道から上へ（ラジアン）。 */
function ellP(e: Ell, lon: number, lat: number, k = 1): THREE.Vector3 {
  return new THREE.Vector3(e.sx * e.r * k * Math.cos(lat) * Math.sin(lon), e.sy * e.r * k * Math.sin(lat), e.sz * e.r * k * Math.cos(lat) * Math.cos(lon));
}

/**
 * 頭の表面にそわせた面（レンズ・ほほの赤み用）。
 * 中心 (cLon, cLat)、半幅 hw、半高 hh（ラジアン）。n は角の丸さ（2 = 楕円、大きいほど四角）。tilt でレンズの外側を上げ下げ。
 */
function headPatch(P: PFn, cLon: number, cLat: number, hw: number, hh: number, n: number, k: number, tilt = 0, seg = 18): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const sgn = Math.sign(cLon) || 1;
  for (let j = 0; j <= seg; j++) {
    const v = -1 + (2 * j) / seg;
    for (let i = 0; i <= seg; i++) {
      const u = -1 + (2 * i) / seg;
      const m = Math.max(Math.abs(u), Math.abs(v));
      const l = Math.pow(Math.pow(Math.abs(u), n) + Math.pow(Math.abs(v), n), 1 / n);
      const s = l > 1e-6 ? m / l : 0;
      const uu = u * s;
      const vv = v * s;
      const p = P(cLon + uu * hw, cLat + vv * hh + tilt * uu * sgn, k);
      pos.push(p.x, p.y, p.z);
      uv.push(i / seg, j / seg);
    }
  }
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i;
      const b = a + 1;
      const c = a + seg + 1;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** 点列にそって、はばと厚みが変わる平たい管（髪の毛束）をつくる。先は丸くとじる。 */
function blade(pts: THREE.Vector3[], outward: (p: THREE.Vector3) => THREE.Vector3, width: (t: number) => number, thick: (t: number) => number, ring = 10): THREE.BufferGeometry {
  const n = pts.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const p = pts[i];
    const T = pts[Math.min(n - 1, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize();
    const N0 = outward(p).normalize();
    const B = new THREE.Vector3().crossVectors(T, N0).normalize();
    const N = new THREE.Vector3().crossVectors(B, T).normalize();
    const w = width(t);
    const th = thick(t);
    for (let k = 0; k <= ring; k++) {
      const a = (k / ring) * Math.PI * 2;
      const q = p.clone().addScaledVector(B, Math.cos(a) * w).addScaledVector(N, Math.sin(a) * th);
      pos.push(q.x, q.y, q.z);
      uv.push(k / ring, 1 - t);
    }
  }
  const stride = ring + 1;
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < ring; k++) {
      const a = i * stride + k;
      const b = a + stride;
      const c = a + 1;
      const d = b + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  // 先のふた
  const last = pts[n - 1];
  const ci = pos.length / 3;
  pos.push(last.x, last.y, last.z);
  uv.push(0.5, 0);
  for (let k = 0; k < ring; k++) {
    const a = (n - 1) * stride + k;
    idx.push(a, ci, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // 先端などで面が潰れて法線が 0 になった頂点は、先の向きで補う（0 のままだとシェーダーで NaN になり、ブルームで白く光る）
  const nrm = g.getAttribute("normal") as THREE.BufferAttribute;
  const tip = pts[n - 1].clone().sub(pts[n - 2]).normalize();
  for (let v = 0; v < nrm.count; v++) {
    if (nrm.getX(v) ** 2 + nrm.getY(v) ** 2 + nrm.getZ(v) ** 2 < 1e-8) nrm.setXYZ(v, tip.x, tip.y, tip.z);
  }
  return g;
}

/** 毛束のはば：根もと近くが太く、先へ向かって細く（blunt で先をぱっつんに残す）。 */
const strandWidth = (W: number, blunt = 0) => (t: number): number => W * (blunt + (1 - blunt) * Math.pow(1 - Math.pow(t, 2.4), 0.55)) * (0.72 + 0.28 * Math.sin(Math.PI * Math.min(1, t * 1.15)));

function hairTexture(bandY: number, hair?: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 256;
  const g = c.getContext("2d")!;
  const base = g.createLinearGradient(0, 0, 0, 256);
  if (hair) {
    const h = new THREE.Color(hair);
    const hex = (c: THREE.Color): string => "#" + c.getHexString();
    base.addColorStop(0, hex(h.clone().multiplyScalar(0.7)));
    base.addColorStop(0.5, hex(h));
    base.addColorStop(1, hex(h.clone().lerp(new THREE.Color("#ffffff"), 0.22)));
  } else {
    base.addColorStop(0, "#88585a");
    base.addColorStop(0.5, "#aa766c");
    base.addColorStop(1, "#c98f7f");
  }
  g.fillStyle = base;
  g.fillRect(0, 0, 64, 256);
  // 天使の輪（ツヤの帯）
  const y = bandY * 256;
  const hl = g.createLinearGradient(0, y - 30, 0, y + 30);
  hl.addColorStop(0, "rgba(255,226,204,0)");
  hl.addColorStop(0.5, "rgba(236,176,140,0.55)");
  hl.addColorStop(1, "rgba(255,226,204,0)");
  g.fillStyle = hl;
  g.fillRect(0, y - 30, 64, 60);
  // 毛すじ
  g.strokeStyle = "rgba(90,50,56,0.18)";
  g.lineWidth = 2;
  for (let i = 0; i < 9; i++) {
    const x = 4 + i * 7.5;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + 3, 256);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

// ------------------------------------------------------------------ ヒロイン

/** ヒロイン 1 人ぶんの見た目（core/data/heroines.json の look）。省略した項目は主人公の見た目。 */
export interface HeroineLook {
  dress_color?: string;
  hair_color?: string;
  hat?: string;
  hat_color?: string;
  ribbon_color?: string;
  collar_color?: string;
  shoe_color?: string;
  accent_color?: string;
  pants_color?: string;
  outfit?: string;
  long_hair?: boolean;
  scale?: number;
  props?: string[];
}

export function buildHeroineFor(face: FaceVariant, look: HeroineLook): Character {
  return buildHeroine(face, look);
}

export async function loadHeroine(face: FaceVariant = DEFAULT_FACE): Promise<Character> {
  const vrm = new URLSearchParams(location.search).get("vrm");
  if (vrm) {
    const { loadVrmCharacter } = await import("./vrm");
    return loadVrmCharacter(vrm);
  }
  return face === "s" ? buildPlayer() : buildHeroine(face);
}

function buildHeroine(faceStyle: FaceVariant, look?: HeroineLook): Character {
  const L = look ?? {};
  const isPlayer = !look;
  const props = new Set(L.props ?? []);
  const tunic = L.outfit === "tunic";
  const longHair = L.long_hair ?? isPlayer;
  const root = new THREE.Group();
  root.name = "Heroine";
  if (L.scale) root.scale.setScalar(L.scale);
  const body = new THREE.Group();
  root.add(body);

  const skin = toon({ color: SKIN, rim: "#ffc6d8", rimStrength: 0.35 });
  const white = toon({ color: L.dress_color ?? "#ffffff", rim: "#cfe0ff", rimStrength: 0.4, emissive: "#3a3636" });
  const pink = toon({ color: L.ribbon_color ?? "#ffb5cf", rim: "#fff0f6" });
  const hairMat = toon({ color: "#ffffff", map: hairTexture(0.3, L.hair_color), rim: "#ffd7c4", rimStrength: 0.5 }); hairMat.side = THREE.DoubleSide;
  const capMat = toon({ color: "#ffffff", map: hairTexture(0.2, L.hair_color), rim: "#ffd7c4", rimStrength: 0.5 });
  const shoeMat = toon({ color: L.shoe_color ?? "#c98aa8", rim: "#ffe6f0" });

  // --- 頭：あごを細くし、ほほをふっくらさせた丸い輪郭
  const head = new THREE.Group();
  head.position.set(0, 0.97, 0);
  body.add(head);
  const R = 0.3;
  const E: Ell = { r: R, sx: 1.04, sy: 0.95, sz: 0.98 };
  const chin = (v: THREE.Vector3): THREE.Vector3 => {
    const k = Math.min(1, Math.max(0, -v.y / (R * 0.95)));
    const f = (1 - 0.2 * Math.pow(k, 1.45)) * (1 + 0.045 * Math.sin(Math.PI * k));
    v.x *= f;
    v.z *= f;
    return v;
  };
  const hP: PFn = (lon, lat, k = 1) => chin(ellP(E, lon, lat, k));
  const deformGeo = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    const p = g.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      chin(v);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  };
  const skull = toonMesh(deformGeo(sphere(R, E.sx, E.sy, E.sz, 56)), skin, 0.009, LINE);
  head.add(skull);
  // 顔パッチ：頭の前面だけを覆う球面片に顔を描く
  const faceOpen = paintFace(false, faceStyle);
  const faceShut = paintFace(true, faceStyle);
  const patchGeo = new THREE.SphereGeometry(R * 1.003, 48, 28, Math.PI / 2 - 0.86, 1.72, 1.0, 1.22);
  patchGeo.scale(E.sx, E.sy, E.sz);
  deformGeo(patchGeo);
  const faceMat = new THREE.MeshToonMaterial({ map: faceOpen, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const facePatch = new THREE.Mesh(patchGeo, faceMat);
  facePatch.receiveShadow = true;
  head.add(facePatch);
  // 耳
  for (const sx of [-1, 1]) {
    const ear = toonMesh(sphere(0.045, 0.6, 1, 0.9, 16), skin);
    ear.position.set(sx * R * 1.02, -0.02, 0);
    head.add(ear);
  }

  // --- 髪：頭のかたまり（キャップ）＋ 分けた毛束
  const out = (p: THREE.Vector3): THREE.Vector3 => p.clone().sub(new THREE.Vector3(0, -0.02, 0));
  const back = toonMesh(new THREE.SphereGeometry(R * 1.1, 48, 32, Math.PI / 2 + 0.9, Math.PI * 2 - 1.8, 0, 1.9).scale(1.04, 1.0, 1.04), capMat.clone(), 0.009, LINE);
  (back.material as THREE.Material).side = THREE.DoubleSide;
  back.position.set(0, 0.015, -0.01);
  head.add(back);
  const top = toonMesh(new THREE.SphereGeometry(R * 1.09, 48, 20, 0, Math.PI * 2, 0, 1.35).scale(1.04, 0.98, 1.0), capMat, 0.009, LINE);
  top.position.set(0, 0.01, 0);
  head.add(top);

  const strand = (lon0: number, lat0: number, lon1: number, lat1: number, k0: number, k1: number, bulge = 0.02, n = 12): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const e = t * t * (3 - 2 * t) * 0.35 + t * 0.65;
      pts.push(hP(lon0 + (lon1 - lon0) * e, lat0 + (lat1 - lat0) * t, k0 + (k1 - k0) * t + bulge * Math.sin(Math.PI * t)));
    }
    return pts;
  };
  const addStrand = (pts: THREE.Vector3[], W: number, thick: number, blunt = 0, parent: THREE.Object3D = head): THREE.Mesh => {
    const m = toonMesh(blade(pts, out, strandWidth(W, blunt), (t) => thick * (1 - 0.4 * t)), hairMat, 0.006, LINE);
    parent.add(m);
    return m;
  };
  // 前髪
  const bangs: { lon0: number; lon1: number; lat: number; W: number; blunt?: number }[] = [];
  if (faceStyle === "a") {
    // 中分けのふんわり前髪：中央をあけて左右へ流す
    for (const s of [-1, 1]) {
      const a = [[0.1, 0.34, 0.5, 0.05], [0.34, 0.6, 0.36, 0.055], [0.58, 0.86, 0.2, 0.055], [0.86, 1.1, -0.1, 0.05]];
      for (const [l0, l1, lat, W] of a) bangs.push({ lon0: s * l0, lon1: s * l1, lat: lat + (s > 0 ? -0.03 : 0), W });
    }
  } else if (faceStyle === "b") {
    // ぱっつん前髪：先をそろえて、はしをゆるく外へ
    for (let i = -4; i <= 4; i++) bangs.push({ lon0: i * 0.22, lon1: i * 0.25, lat: 0.4 - Math.abs(i) * 0.03, W: 0.055, blunt: 0.3 });
    bangs.push({ lon0: -1.0, lon1: -1.12, lat: -0.08, W: 0.045 }, { lon0: 1.0, lon1: 1.12, lat: -0.08, W: 0.045 });
  } else {
    // 斜め流し前髪：右から左へ
    for (let i = 0; i < 7; i++) bangs.push({ lon0: 0.6 - i * 0.2, lon1: 0.2 - i * 0.28, lat: 0.5 - i * 0.07, W: 0.052 });
    bangs.push({ lon0: 0.8, lon1: 1.1, lat: 0.0, W: 0.045 });
  }
  for (const b of bangs) addStrand(strand(b.lon0, 1.0, b.lon1, b.lat, 1.082, 1.1, 0.012), b.W, 0.016, b.blunt ?? 0);
  // 横髪：頭の丸みにそって、耳のうしろから肩へ細い毛束を重ねる（面でなく束にして、長さも変える）
  for (const s of [-1, 1]) {
    const side: [number, number, number, number, number, number, number][] = [
      // lon0, lat0, lon1, lat1, k0, k1, W
      [1.0, 0.85, 1.12, -0.35, 1.085, 1.1, 0.026],
      [1.12, 0.8, 1.3, -0.8, 1.09, 1.14, 0.034],
      [1.32, 0.8, 1.48, -1.25, 1.095, 1.19, 0.04],
      [1.52, 0.75, 1.72, -0.95, 1.1, 1.2, 0.04],
      [1.72, 0.7, 1.9, -1.35, 1.105, 1.22, 0.042],
      [1.95, 0.7, 2.1, -1.0, 1.11, 1.2, 0.04],
    ];
    for (const [l0, a0, l1, a1, k0, k1, W] of side) addStrand(strand(s * l0, a0, s * l1, a1, k0, k1, 0.016), W, 0.018);
  }
  // 後ろ髪：5 本の毛束を扇状に。頭の後ろからワンピースの肩へ
  const backHair = new THREE.Group();
  head.add(backHair);
  for (let i = -2; i <= 2; i++) {
    const lon = Math.PI + i * 0.42;
    const pts = strand(lon, 0.85, lon + i * 0.05, longHair ? -0.85 : -0.45, 1.09, 1.15, 0.015, 12);
    const l = pts[pts.length - 1];
    if (longHair) pts.push(new THREE.Vector3(l.x * 1.02, l.y - 0.12, l.z * 1.0), new THREE.Vector3(l.x * 1.05, l.y - (isPlayer ? 0.24 : 0.4), l.z * 1.0));
    else pts.push(new THREE.Vector3(l.x * 1.02, l.y - 0.07, l.z * 1.0));
    addStrand(pts, 0.068, 0.028, 0, backHair);
  }
  // アホ毛
  const ahoge = toonMesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.27, 0.02), new THREE.Vector3(0.03, 0.36, 0.03), new THREE.Vector3(0.1, 0.4, 0.03), new THREE.Vector3(0.12, 0.35, 0.03)]), 16, 0.012, 8),
    toon({ color: L.hair_color ?? "#9b6a63", rim: "#ffd7c4", rimStrength: 0.5 }),
    0.005,
    LINE,
  );
  if (isPlayer) head.add(ahoge);

  // --- 白い帽子：頭の丸みにすっぽりのせる（すこし深く、前へかたむける）
  const hat = new THREE.Group();
  hat.position.set(0, 0.25, -0.03);
  hat.rotation.set(-0.1, 0, 0.04);
  hat.scale.setScalar(1.04);
  const hatMat = toon({ color: "#fffdf8", side: THREE.DoubleSide, rim: "#ffe3f0", rimStrength: 0.5 });
  const hatGeo = lathe(
    smoothProfile([[0.0, 0.2], [0.14, 0.195], [0.215, 0.16], [0.225, 0.06], [0.23, 0.0], [0.34, -0.01], [0.46, -0.04], [0.52, -0.09], [0.5, -0.1], [0.34, -0.06], [0.23, -0.04]], 44),
    56,
  );
  const hatMesh = toonMesh(hatGeo, hatMat, 0.01, LINE);
  hat.add(hatMesh);
  const band = toonMesh(lathe(smoothProfile([[0.226, 0.02], [0.232, 0.045], [0.226, 0.075]], 8), 48), pink, 0.004, LINE);
  hat.add(band);
  for (const sx of [-1, 1]) {
    const loop = toonMesh(sphere(0.06, 1.3, 0.8, 0.5, 20), pink, 0.005, LINE);
    loop.position.set(sx * 0.065, 0.06, 0.235);
    loop.rotation.z = sx * -0.5;
    hat.add(loop);
  }
  const knot = toonMesh(sphere(0.032, 1, 1, 0.8, 16), pink, 0.004, LINE);
  knot.position.set(0, 0.058, 0.24);
  hat.add(knot);
  for (const sx of [-1, 1]) {
    const tail = toonMesh(lathe([[0, 0], [0.018, 0.02], [0.022, 0.1], [0.012, 0.16], [0, 0.17]], 12), pink, 0.004, LINE);
    tail.position.set(sx * 0.03, 0.05, 0.245);
    tail.rotation.set(0.1, 0, sx * 0.35 + Math.PI);
    hat.add(tail);
  }
  if (isPlayer) head.add(hat);
  else addHeadgear(head, L, props, pink);

  // --- 胴とワンピース
  const dressGeo = lathe(
    smoothProfile([[0.0, 0.2], [0.18, 0.205], [0.3, 0.22], [0.325, 0.235], [0.27, 0.34], [0.2, 0.44], [0.135, 0.52], [0.125, 0.6], [0.145, 0.66], [0.12, 0.7], [0, 0.71]], 48),
    64,
  );
  // すそをふんわり波打たせる
  const pos = dressGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = Math.max(0, 1 - (y - 0.2) / 0.22);
    const a = Math.atan2(z, x);
    const f = 1 + 0.045 * k * Math.sin(a * 10);
    pos.setXYZ(i, x * f, y + 0.012 * k * Math.sin(a * 10 + 1), z * f);
  }
  dressGeo.computeVertexNormals();
  const dress = toonMesh(dressGeo, white, 0.009, LINE);
  const dressBase = tunic ? new THREE.Vector3(0.78, 0.8, 0.78) : new THREE.Vector3(1, 1, 1);
  dress.scale.copy(dressBase);
  body.add(dress);
  // ペチコートのレース
  if (!tunic) {
    const fr = props.has("skirt_frill") ? 1.18 : 1;
    const lace = toonMesh(lathe(smoothProfile([[0.29, 0.19], [0.33, 0.2], [0.345, 0.225], [0.3, 0.235]], 10), 64), toon({ color: props.has("skirt_frill") ? "#ffffff" : "#ffeaf3", rim: "#ffffff" }), 0.006, LINE);
    lace.scale.set(fr, 1, fr);
    body.add(lace);
  }
  // 襟とリボン
  const collar = toonMesh(lathe(smoothProfile([[0.105, 0.69], [0.15, 0.7], [0.17, 0.665], [0.14, 0.64]], 10), 40), toon({ color: L.collar_color ?? "#cfe2ff", rim: "#ffffff" }), 0.006, LINE);
  body.add(collar);
  const belt = toonMesh(lathe(smoothProfile([[0.128, 0.5], [0.148, 0.52], [0.148, 0.55], [0.128, 0.57]], 8), 40), pink, 0.005, LINE);
  body.add(belt);
  for (const sx of [-1, 1]) {
    const bow = toonMesh(sphere(0.07, 1.2, 0.7, 0.45, 20), pink, 0.006, LINE);
    bow.position.set(sx * 0.085, 0.545, -0.125);
    bow.rotation.z = sx * 0.4;
    body.add(bow);
    const tl = toonMesh(lathe([[0, 0], [0.02, 0.02], [0.025, 0.14], [0.01, 0.21], [0, 0.22]], 12), pink, 0.005, LINE);
    tl.position.set(sx * 0.05, 0.53, -0.14);
    tl.rotation.set(0.12, 0, sx * 0.25);
    tl.scale.z = 0.4;
    tl.rotation.x = Math.PI;
    body.add(tl);
  }
  const bowKnot = toonMesh(sphere(0.035, 1, 1, 0.8, 14), pink, 0.004, LINE);
  bowKnot.position.set(0, 0.545, -0.13);
  body.add(bowKnot);

  // --- 腕（肩を支点にふる）
  const arms: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(sx * 0.155, 0.655, 0);
    const sleeve = toonMesh(sphere(0.075, 1, 0.95, 1, 24), white, 0.007, LINE);
    sleeve.position.y = -0.01;
    arm.add(sleeve);
    const limb = toonMesh(lathe(smoothProfile([[0, 0.0], [0.04, -0.02], [0.034, -0.12], [0.03, -0.22], [0.0, -0.245]], 12), 20), skin, 0.006, LINE);
    limb.position.y = -0.04;
    arm.add(limb);
    const hand = toonMesh(sphere(0.042, 1, 1.05, 1, 20), skin, 0.006, LINE);
    hand.position.set(0, -0.285, 0.0);
    arm.add(hand);
    arm.rotation.z = sx * -0.16;
    body.add(arm);
    arms.push(arm);
  }

  // --- 脚
  const legs: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(sx * 0.072, 0.22, 0);
    const lg = toonMesh(lathe(smoothProfile([[0, 0.0], [0.036, -0.01], [0.032, -0.1], [0.036, -0.16], [0, -0.17]], 10), 20), skin, 0.006, LINE);
    leg.add(lg);
    if (tunic) {
      const pants = toonMesh(lathe(smoothProfile([[0.052, 0.04], [0.054, -0.02], [0.046, -0.12], [0.0, -0.12]], 8), 20), toon({ color: L.pants_color ?? "#3c8f66", rim: "#fff" }), 0.005, LINE);
      leg.add(pants);
    }
    const sock = toonMesh(lathe(smoothProfile([[0.038, -0.1], [0.042, -0.14], [0.036, -0.17], [0.0, -0.17]], 8), 20), white, 0.005, LINE);
    sock.position.y = 0.0;
    leg.add(sock);
    const shoe = toonMesh(sphere(0.055, 0.95, 0.62, 1.4, 20), shoeMat, 0.006, LINE);
    shoe.position.set(0, -0.19, 0.03);
    leg.add(shoe);
    const strap = toonMesh(sphere(0.02, 1.4, 0.7, 1, 10), pink, 0.003, LINE);
    strap.position.set(0, -0.178, 0.065);
    leg.add(strap);
    body.add(leg);
    legs.push(leg);
  }
  // 足が地面に着くよう全体を持ち上げる
  body.position.y = 0.0;
  addBodyProps(body, head, arms, L, props, pink);


  const state = { blink: 0, nextBlink: 2.5, gait: 0 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.8, 0),
    update(dt, t, speed) {
      // 呼吸
      const br = Math.sin(t * 1.8) * 0.5 + 0.5;
      dress.scale.set(dressBase.x * (1 + br * 0.008), dressBase.y * (1 + br * 0.012), dressBase.z * (1 + br * 0.008));
      head.rotation.z = Math.sin(t * 0.9) * 0.015;
      head.position.y = 0.97 + Math.sin(t * 1.8 + 0.4) * 0.004;
      if (isPlayer) hat.rotation.x = -0.1 + Math.sin(t * 1.8 + 1.0) * 0.012;
      backHair.rotation.x = Math.sin(t * 1.2) * 0.02;
      // まばたき
      state.nextBlink -= dt;
      if (state.nextBlink <= 0 && state.blink <= 0) {
        state.blink = 0.13;
        state.nextBlink = 2.2 + Math.random() * 3.0;
      }
      if (state.blink > 0) {
        state.blink -= dt;
        faceMat.map = faceShut;
      } else {
        faceMat.map = faceOpen;
      }
      // 歩き
      const w = Math.min(1, speed / 2.5);
      state.gait += dt * (4 + speed * 2.4) * (w > 0.02 ? 1 : 0);
      const sw = Math.sin(state.gait) * 0.55 * w;
      legs[0].rotation.x = sw;
      legs[1].rotation.x = -sw;
      arms[0].rotation.x = -sw * 0.8;
      arms[1].rotation.x = sw * 0.8;
      body.position.y = Math.abs(Math.sin(state.gait)) * 0.03 * w;
      dress.rotation.z = Math.sin(state.gait) * 0.03 * w;
    },
  };
}

// ------------------------------------------------------------------ ヒロインの持ち物・かざり

function addHeadgear(head: THREE.Group, L: HeroineLook, props: Set<string>, ribbon: THREE.Material): void {
  const hatC = L.hat_color ?? L.ribbon_color ?? "#ffffff";
  if (L.hat === "headband") {
    const bandM = toon({ color: hatC, rim: "#ffffff" });
    const band = toonMesh(new THREE.TorusGeometry(0.31, 0.022, 10, 48, Math.PI * 1.25).rotateX(Math.PI / 2).rotateY(-Math.PI * 0.625 + Math.PI), bandM, 0.004, LINE);
    band.position.set(0, 0.13, 0.0);
    band.rotation.x = -0.25;
    head.add(band);
    const knot = toonMesh(sphere(0.045, 1.2, 0.8, 0.8, 14), bandM, 0.004, LINE);
    knot.position.set(0.18, 0.2, 0.2);
    head.add(knot);
  }
  if (props.has("big_ribbon")) {
    const m = toon({ color: L.ribbon_color ?? "#d9573b", rim: "#fff0e8" });
    for (const sx of [-1, 1]) {
      const w = toonMesh(sphere(0.09, 1.5, 0.9, 0.5, 20), m, 0.006, LINE);
      w.position.set(sx * 0.13, 0.31, -0.06);
      w.rotation.z = sx * -0.35;
      head.add(w);
    }
    const k = toonMesh(sphere(0.045, 1, 1, 0.8, 14), m, 0.005, LINE);
    k.position.set(0, 0.32, -0.06);
    head.add(k);
  }
  if (props.has("twin_tails")) {
    const hairM = toon({ color: L.hair_color ?? "#9a8cf2", rim: "#e6e0ff", rimStrength: 0.5 });
    for (const sx of [-1, 1]) {
      const tail = toonMesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(sx * 0.27, 0.12, -0.04), new THREE.Vector3(sx * 0.38, 0.0, -0.06), new THREE.Vector3(sx * 0.4, -0.2, -0.04), new THREE.Vector3(sx * 0.36, -0.42, 0.0)]), 20, 0.05, 10),
        hairM, 0.006, LINE,
      );
      head.add(tail);
      const tip = toonMesh(sphere(0.05, 1, 1.3, 1, 12), hairM, 0.004, LINE);
      tip.position.set(sx * 0.36, -0.44, 0.0);
      head.add(tip);
      const tie = toonMesh(sphere(0.05, 1, 1, 1, 12), ribbon, 0.004, LINE);
      tie.position.set(sx * 0.28, 0.1, -0.04);
      head.add(tie);
    }
  }
  if (props.has("star_pins")) {
    const sm = toon({ color: L.ribbon_color ?? "#ffd95a", emissive: "#ffcf5a", emissiveIntensity: 0.4, rim: "#fff" });
    for (const sx of [-1, 1]) {
      const st = toonMesh(new THREE.OctahedronGeometry(0.05, 0).scale(1, 1, 0.4), sm, 0.004, LINE);
      st.position.set(sx * 0.2, 0.2, 0.2);
      st.rotation.z = sx * 0.4;
      head.add(st);
    }
  }
  if (props.has("pom_poms")) {
    const pm = toon({ color: L.accent_color ?? "#ffffff", rim: "#fff" });
    for (const sx of [-1, 1]) {
      const pp = toonMesh(sphere(0.07, 1, 1, 1, 14), pm, 0.005, LINE);
      pp.position.set(sx * 0.25, 0.22, 0.04);
      head.add(pp);
    }
  }
  if (props.has("glasses")) {
    const gm = toon({ color: "#f2f2f2", rim: "#ffffff" });
    for (const sx of [-1, 1]) {
      const rim = toonMesh(new THREE.TorusGeometry(0.062, 0.009, 8, 24), gm, 0.003, LINE);
      rim.position.set(sx * 0.108, -0.01, 0.285);
      head.add(rim);
    }
    const br = toonMesh(new THREE.CylinderGeometry(0.006, 0.006, 0.07, 6).rotateZ(Math.PI / 2), gm, 0.002, LINE);
    br.position.set(0, 0.0, 0.29);
    head.add(br);
  }
}

function addBodyProps(body: THREE.Group, head: THREE.Group, arms: THREE.Group[], L: HeroineLook, props: Set<string>, ribbon: THREE.Material): void {
  void head;
  if (props.has("star_pendant")) {
    const st = toonMesh(new THREE.OctahedronGeometry(0.04, 0).scale(1, 1, 0.45), toon({ color: "#ffd95a", emissive: "#ffcf5a", emissiveIntensity: 0.5, rim: "#fff" }), 0.003, LINE);
    st.position.set(0, 0.6, -0.14);
    body.add(st);
  }
  if (props.has("pi_badge")) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    g.fillStyle = "#4fbf7f";
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fff";
    g.font = "bold 40px serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("π", 32, 34);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const badge = new THREE.Mesh(new THREE.CircleGeometry(0.04, 20), new THREE.MeshBasicMaterial({ map: tex }));
    badge.position.set(0.07, 0.58, -0.142);
    badge.rotation.y = Math.PI;
    body.add(badge);
  }
  if (props.has("backpack")) {
    const bp = toonMesh(roundedBoxGeo2(0.2, 0.24, 0.1, 0.04), toon({ color: L.accent_color ?? "#d9573b", rim: "#fff" }), 0.005, LINE);
    bp.position.set(0, 0.5, 0.15);
    body.add(bp);
    const flap = toonMesh(roundedBoxGeo2(0.2, 0.08, 0.11, 0.03), toon({ color: L.shoe_color ?? "#d9573b", rim: "#fff" }), 0.004, LINE);
    flap.position.set(0, 0.58, 0.152);
    body.add(flap);
  }
  if (props.has("parasol")) {
    const grip = new THREE.Group();
    const pole = toonMesh(new THREE.CylinderGeometry(0.008, 0.008, 0.6, 8), toon({ color: "#fffaf2", rim: "#fff" }), 0.003, LINE);
    pole.position.y = 0.05;
    grip.add(pole);
    const canopy = toonMesh(new THREE.ConeGeometry(0.06, 0.34, 14), toon({ color: L.ribbon_color ?? "#d9573b", rim: "#ffe8e0", side: THREE.DoubleSide }), 0.005, LINE);
    canopy.position.y = 0.2;
    grip.add(canopy);
    grip.position.set(0, -0.285, 0.04);
    grip.rotation.x = 0.1;
    grip.rotation.z = 0;
    arms[1].add(grip);
  }
  if (props.has("notebook")) {
    const nb = toonMesh(new THREE.BoxGeometry(0.11, 0.015, 0.15), toon({ color: "#f2e8d0", rim: "#fff" }), 0.003, LINE);
    nb.position.set(0, -0.3, 0.07);
    nb.rotation.x = -0.5;
    arms[0].add(nb);
    const cover = toonMesh(new THREE.BoxGeometry(0.112, 0.008, 0.152), toon({ color: L.ribbon_color ?? "#9fb8c8", rim: "#fff" }), 0.002, LINE);
    cover.position.set(0, -0.007, 0);
    nb.add(cover);
  }
  if (props.has("pencil")) {
    const pc = toonMesh(new THREE.CylinderGeometry(0.008, 0.008, 0.16, 6), toon({ color: "#ffd95a", rim: "#fff" }), 0.002, LINE);
    pc.position.set(0, -0.28, 0.04);
    pc.rotation.z = 0.9;
    arms[1].add(pc);
  }
  void ribbon;
}

function roundedBoxGeo2(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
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
  const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 3, curveSegments: 5 });
  g.translate(0, 0, -(d - 2 * r) / 2);
  return g;
}

// ------------------------------------------------------------------ 黒猫

export async function loadCat(variant: CatVariant = DEFAULT_CAT): Promise<Character> {
  return buildCat(variant);
}

interface CatStyle {
  headR: number;
  hsx: number;
  hsy: number;
  hsz: number;
  headY: number;
  bodyW: number;
  bodyH: number;
  earS: number;
  earOut: number;
  lens: { n: number; hw: number; hh: number; c: number; tilt: number; frame: string; frameW: number };
  tufts: boolean;
  mittens: boolean;
  charm: "bell" | "star" | "bow";
  tail: "curl" | "short" | "long";
  /** 肩にのったとき、しっぽを背中へたらす（s のみ） */
  drape?: boolean;
  furTop?: string;
  furBot?: string;
}

const CAT_STYLES: Record<CatVariant, CatStyle> = {
  // a：まんまるの頭に小さな体。丸いしっぽ。金縁の四角いサングラス
  a: { headR: 0.27, hsx: 1.22, hsy: 0.96, hsz: 1.0, headY: 0.47, bodyW: 1, bodyH: 1, earS: 1, earOut: 0.38, lens: { n: 3, hw: 0.3, hh: 0.19, c: 0.44, tilt: 0, frame: "#f0c860", frameW: 0.032 }, tufts: false, mittens: false, charm: "bell", tail: "curl" },
  // b：おもち型の頭にほっぺのもふもふ。白いミトンの手。ピンクの丸サングラス
  b: { headR: 0.27, hsx: 1.34, hsy: 0.88, hsz: 1.0, headY: 0.44, bodyW: 1.05, bodyH: 0.92, earS: 1.15, earOut: 0.52, lens: { n: 2, hw: 0.27, hh: 0.25, c: 0.46, tilt: 0, frame: "#ff9ec6", frameW: 0.034 }, tufts: true, mittens: true, charm: "bow", tail: "short" },
  // c：すっきり少しクール。大きく立った耳、キャットアイのサングラス、星の飾りと長いしっぽ
  // s：設定画の黒猫。まるい黒いサングラス、長くくるんとしたしっぽ。肩にのる
  s: { headR: 0.28, hsx: 1.2, hsy: 0.95, hsz: 1.0, headY: 0.46, bodyW: 0.95, bodyH: 1, earS: 1.45, earOut: 0.34, lens: { n: 2, hw: 0.26, hh: 0.3, c: 0.43, tilt: 0, frame: "#9a98bc", frameW: 0.04 }, tufts: false, mittens: false, charm: "bell", tail: "curl", drape: true, furTop: "#3a384e", furBot: "#121120" },
  c: { headR: 0.26, hsx: 1.12, hsy: 1.0, hsz: 1.0, headY: 0.5, bodyW: 0.92, bodyH: 1.2, earS: 1.25, earOut: 0.28, lens: { n: 2.6, hw: 0.31, hh: 0.19, c: 0.45, tilt: 0.07, frame: "#dcd6ee", frameW: 0.03 }, tufts: false, mittens: false, charm: "star", tail: "long" },
};

/** 上（紺）から下（ほぼ黒）へ、ゆるく階調がつく毛並みの頂点色。 */
const FUR_TOP = new THREE.Color("#4e4d8c");
const FUR_BOT = new THREE.Color("#1d1b36");
let furTop = FUR_TOP;
let furBot = FUR_BOT;
function tintFur(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const p = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const t = Math.pow(THREE.MathUtils.clamp((p.getY(i) - bb.min.y) / Math.max(1e-4, bb.max.y - bb.min.y), 0, 1), 0.85);
    c.copy(furBot).lerp(furTop, t);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return geo;
}

function lensTexture(dark = false): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 192;
  const g = c.getContext("2d")!;
  // 黒から深い紫へ。上に空の映りこみをほんのり
  const base = g.createLinearGradient(0, 0, 0, 192);
  base.addColorStop(0, dark ? "#6a6a96" : "#5a44a0");
  base.addColorStop(0.4, dark ? "#1c1c2c" : "#2a1a55");
  base.addColorStop(1, dark ? "#030306" : "#08040f");
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 192);
  // 斜めの小さな白いハイライト（1本）
  g.save();
  g.translate(60, 52);
  g.rotate(-0.6);
  g.fillStyle = "rgba(255,255,255,0.85)";
  g.beginPath();
  g.ellipse(0, 0, 8, 26, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,0.6)";
  g.beginPath();
  g.arc(24, 30, 4, 0, Math.PI * 2);
  g.fill();
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildCat(variant: CatVariant): Character {
  const S = CAT_STYLES[variant];
  furTop = S.furTop ? new THREE.Color(S.furTop) : FUR_TOP;
  furBot = S.furBot ? new THREE.Color(S.furBot) : FUR_BOT;
  const root = new THREE.Group();
  root.name = "BlackCat";
  const fur = toon({ color: "#ffffff", vertexColors: true, rim: "#d6caff", rimStrength: 0.8, rimPower: 2.2 });
  const white = toon({ color: "#f6f1fb", rim: "#ffffff" });
  const pinkMat = toon({ color: "#ffb0c8", rim: "#ffe6ee" });
  const LN = "#171326";
  const furMesh = (geo: THREE.BufferGeometry, outline = 0.009): THREE.Mesh => toonMesh(tintFur(geo), fur, outline, LN);

  // --- 体：小さなたまご形
  const bodyGeo = lathe(smoothProfile([[0, 0.0], [0.13, 0.01], [0.2, 0.07], [0.215, 0.16], [0.17, 0.27], [0.11, 0.34], [0, 0.37]], 30), 48);
  bodyGeo.scale(S.bodyW, S.bodyH, S.bodyW);
  const bodyM = furMesh(bodyGeo, 0.01);
  root.add(bodyM);
  const chest = toonMesh(sphere(0.075, 1, 1.2, 0.5, 20), white, 0.004, LN);
  chest.position.set(0, 0.17 * S.bodyH, 0.17 * S.bodyW);
  root.add(chest);
  // 前足（みじかくまるい）
  for (const sx of [-1, 1]) {
    const mit = S.mittens;
    const paw = toonMesh(sphere(0.062, 0.95, 1.0, 1.15, 20), mit ? white : fur, 0.007, LN);
    if (!mit) tintFur(paw.geometry);
    paw.position.set(sx * 0.09 * S.bodyW, 0.065, 0.17 * S.bodyW);
    root.add(paw);
    for (const k of [-1, 1]) {
      const line = toonMesh(sphere(0.004, 1, 4, 1, 6), toon({ color: mit ? "#c7bcd8" : "#12102a", rim: null }));
      line.position.set(sx * 0.09 * S.bodyW + k * 0.015, 0.045, 0.228 * S.bodyW);
      root.add(line);
    }
  }
  // 後ろ足（横にちょこんと見える丸い足）
  for (const sx of [-1, 1]) {
    const th = furMesh(sphere(0.085, 0.85, 0.8, 1.2, 24), 0.008);
    th.position.set(sx * 0.17 * S.bodyW, 0.065, 0.02);
    root.add(th);
  }

  // --- 頭：大きく丸く
  const E: Ell = { r: S.headR, sx: S.hsx, sy: S.hsy, sz: S.hsz };
  const P: PFn = (lon, lat, k = 1) => ellP(E, lon, lat, k);
  const head = new THREE.Group();
  head.position.set(0, S.headY, 0.02);
  root.add(head);
  const skull = furMesh(sphere(S.headR, S.hsx, S.hsy, S.hsz, 56), 0.011);
  head.add(skull);
  // 頬のふくらみ
  for (const sx of [-1, 1]) {
    const ch = furMesh(sphere(0.1, 1, 0.78, 0.8, 24), 0.0);
    ch.position.copy(P(sx * 1.02, -0.34, 0.9));
    head.add(ch);
  }
  // もふもふの頬毛（b）
  if (S.tufts) {
    const tuft = lathe(smoothProfile([[0, 0], [0.035, 0.02], [0.03, 0.07], [0, 0.12]], 8), 12);
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const m = furMesh(tuft.clone(), 0.005);
        m.position.copy(P(sx * (1.3 + i * 0.06), -0.2 - i * 0.2, 0.98));
        m.rotation.set(0, 0, sx * (-1.9 - i * 0.35));
        head.add(m);
      }
    }
  }
  // 耳：大きめ。内側はピンク
  const earGeo = lathe(smoothProfile([[0.0, 0.0], [0.105, 0.0], [0.09, 0.075], [0.05, 0.145], [0.0, 0.19]], 14), 24);
  const earIn = lathe(smoothProfile([[0.0, 0.0], [0.07, 0.0], [0.058, 0.055], [0.03, 0.105], [0.0, 0.135]], 10), 20);
  const ears: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const e = new THREE.Group();
    e.position.copy(P(sx * 0.82, 0.86, 0.96));
    e.rotation.set(-0.1, 0, -sx * S.earOut);
    e.scale.setScalar(S.earS);
    const o = furMesh(earGeo.clone(), 0.009);
    o.scale.z = 0.5;
    e.add(o);
    const inner = toonMesh(earIn, pinkMat);
    inner.scale.z = 0.4;
    inner.position.set(0, 0.012, 0.03);
    e.add(inner);
    head.add(e);
    ears.push(e);
  }

  const darkMuzzle = toon({ color: "#2a2838", rim: "#8a88a8", rimStrength: 0.3 });
  // --- 顔：小さな白いマズル、小さなピンクの鼻、ω の口
  for (const sx of [-1, 1]) {
    const mz = toonMesh(sphere(variant === "s" ? 0.034 : 0.052, 1.1, 0.85, 0.8, 24), variant === "s" ? darkMuzzle : white, 0.004, LN);
    mz.position.copy(P(sx * 0.1, -0.33, 1.0));
    head.add(mz);
  }
  const nose = toonMesh(sphere(0.02, 1.2, 0.8, 0.8, 14), pinkMat);
  nose.position.copy(P(0, -0.2, 1.045));
  head.add(nose);
  const mouthMat = toon({ color: "#5a2f55", rim: null });
  const mouthTube = (pts: THREE.Vector3[]): void => {
    head.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.0036, 6), mouthMat));
  };
  const mk = 1.13;
  mouthTube([P(0, -0.235, mk), P(0, -0.27, mk)]);
  for (const sx of [-1, 1]) mouthTube([P(0, -0.27, mk), P(sx * 0.06, -0.33, mk), P(sx * 0.13, -0.3, mk), P(sx * 0.17, -0.26, mk)]);
  // ほほの赤み
  const bc = document.createElement("canvas");
  bc.width = bc.height = 64;
  const bg = bc.getContext("2d")!;
  const rg = bg.createRadialGradient(32, 32, 2, 32, 32, 30);
  rg.addColorStop(0, "rgba(255,120,160,0.8)");
  rg.addColorStop(1, "rgba(255,120,160,0)");
  bg.fillStyle = rg;
  bg.fillRect(0, 0, 64, 64);
  const blushTex = new THREE.CanvasTexture(bc);
  blushTex.colorSpace = THREE.SRGBColorSpace;
  for (const sx of [-1, 1]) {
    const bl = new THREE.Mesh(headPatch(P, sx * 0.72, -0.3, 0.2, 0.1, 2, 1.012), new THREE.MeshBasicMaterial({ map: blushTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    head.add(bl);
  }
  // ひげ（短く、ほっぺの横から）
  const whiskerMat = new THREE.MeshBasicMaterial({ color: "#e3d8ff" });
  for (const sx of [-1, 1]) {
    for (const k of [-1, 0, 1]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0012, 0.15, 5), whiskerMat);
      const base = P(sx * 0.98, -0.28 + k * 0.07, 1.02);
      w.position.copy(base).add(new THREE.Vector3(sx * 0.06, 0, 0.02));
      w.rotation.set(0.1, sx * 0.3, Math.PI / 2 + k * 0.2 * sx);
      head.add(w);
    }
  }

  // --- サングラス：頭の丸みにそった細いフレームと、黒から紫のレンズ
  const L = S.lens;
  const lensTex = lensTexture(variant === "s");
  const lensMat = new THREE.MeshBasicMaterial({ map: lensTex });
  const frameMat = toon({ color: L.frame, rim: "#ffffff", rimStrength: 0.3 });
  const glasses = new THREE.Group();
  const fw = L.frameW;
  for (const sx of [-1, 1]) {
    const frame = toonMesh(headPatch(P, sx * L.c, 0.03, L.hw + fw, L.hh + fw * 1.2, L.n, 1.03, L.tilt), frameMat, 0.003, LN);
    (frame.material as THREE.Material).side = THREE.DoubleSide;
    glasses.add(frame);
    const lens = new THREE.Mesh(headPatch(P, sx * L.c, 0.03, L.hw, L.hh, L.n, 1.045, L.tilt), lensMat);
    glasses.add(lens);
  }
  // ブリッジ（鼻にのる橋）
  const bridge = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([P(-(L.c - L.hw - fw * 0.5), 0.1, 1.05), P(0, 0.15, 1.07), P(L.c - L.hw - fw * 0.5, 0.1, 1.05)]), 12, 0.006, 8),
    frameMat,
  );
  glasses.add(bridge);
  // つる（テンプル）：レンズの外側から耳のほうへ、頭にそって
  for (const sx of [-1, 1]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pts.push(P(sx * (L.c + L.hw + fw + t * (1.45 - (L.c + L.hw + fw))), 0.08 + t * 0.12, 1.035));
    }
    glasses.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.0065, 8), frameMat));
  }
  head.add(glasses);

  // --- 首輪と飾り
  const collar = toonMesh(new THREE.TorusGeometry(0.168 * S.bodyW, 0.017, 10, 40).rotateX(Math.PI / 2), pinkMat, 0.004, LN);
  collar.position.set(0, 0.24 * S.bodyH, 0.0);
  root.add(collar);
  const charmPos = new THREE.Vector3(0, 0.215 * S.bodyH, 0.17 * S.bodyW);
  if (S.charm === "bell") {
    const bell = toonMesh(sphere(0.03, 1, 1, 1, 16), toon({ color: "#ffd36e", rim: "#fff6cf", emissive: "#ffcf5a", emissiveIntensity: 0.25 }), 0.004, LN);
    bell.position.copy(charmPos);
    root.add(bell);
  } else if (S.charm === "bow") {
    for (const sx of [-1, 1]) {
      const lp = toonMesh(sphere(0.04, 1.3, 0.8, 0.5, 16), pinkMat, 0.004, LN);
      lp.position.copy(charmPos).add(new THREE.Vector3(sx * 0.04, 0, 0));
      lp.rotation.z = sx * -0.4;
      root.add(lp);
    }
    const kn = toonMesh(sphere(0.02, 1, 1, 0.8, 12), pinkMat, 0.003, LN);
    kn.position.copy(charmPos);
    root.add(kn);
  } else {
    const star = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5 + Math.PI / 2;
      const r = i % 2 === 0 ? 0.045 : 0.02;
      if (i === 0) star.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    const sm = toonMesh(new THREE.ExtrudeGeometry(star, { depth: 0.012, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 }), toon({ color: "#ffe27a", rim: "#fff6cf", emissive: "#ffcf5a", emissiveIntensity: 0.3 }), 0.004, LN);
    sm.position.copy(charmPos).add(new THREE.Vector3(0, -0.01, 0.01));
    root.add(sm);
  }

  // --- しっぽ：丸く、ゆっくり。毎フレーム曲線を作り直す（細い管なので軽い）
  const tailGroup = new THREE.Group();
  root.add(tailGroup);
  let tail: THREE.Mesh | null = null;
  let tip: THREE.Mesh | null = null;
  const tailRad = S.tail === "long" ? 0.036 : 0.048;
  let mounted = false;
  const tailPts = (t: number): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    const n = mounted && S.drape ? 16 : 12;
    const sway = Math.sin(t * 0.9);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      if (mounted && S.drape) {
        // 肩から背中へ、すらりとたれて、先がくるんと上へ巻く
        const a = u * Math.PI * 1.0;
        const curl = Math.max(0, u - 0.72) / 0.28;
        pts.push(new THREE.Vector3(0.08 + 0.2 * Math.sin(u * 2.4) + Math.sin(curl * Math.PI * 0.9) * 0.16 + sway * 0.03 * u, 0.12 + 0.2 * Math.sin(a * 0.9) - u * 1.1 + curl * curl * 0.5, -0.2 - 0.2 * Math.sin(u * 2.2) - curl * 0.04));
      } else if (S.tail === "long") {
        // すらりと長く、先がくるんと
        const a = u * Math.PI * 1.05;
        pts.push(new THREE.Vector3(0.1 + Math.sin(a) * 0.17 + sway * 0.04 * u, 0.06 + u * 0.46 + Math.sin(u * 7 + t * 1.2) * 0.012 * u, -0.17 - Math.sin(a * 0.5) * 0.1 - u * 0.04 + sway * 0.05 * u));
      } else {
        // 体のよこでくるりと丸まる輪
        const r = S.tail === "curl" ? 0.15 : 0.1;
        const a = -Math.PI * 0.5 + u * Math.PI * (S.tail === "curl" ? 1.5 : 1.2);
        pts.push(new THREE.Vector3(0.12 + Math.cos(a) * r * 0.9 + sway * 0.03 * u, 0.09 + r + Math.sin(a) * r, -0.17 - Math.cos(a) * r * 0.4 + sway * 0.05 * u));
      }
    }
    return pts;
  };
  const rebuildTail = (t: number): void => {
    if (tail) {
      tail.geometry.dispose();
      tailGroup.remove(tail);
    }
    const pts = tailPts(t);
    const curve = new THREE.CatmullRomCurve3(pts);
    const seg = 30;
    const ring = 12;
    const geo = new THREE.TubeGeometry(curve, seg, tailRad, ring - 1);
    const p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const sg = Math.floor(i / ring);
      const u = sg / seg;
      const c = curve.getPointAt(Math.min(1, u));
      const k = 1 - 0.28 * u; // 先は丸いまま、すこしだけ細く
      p.setXYZ(i, c.x + (p.getX(i) - c.x) * k, c.y + (p.getY(i) - c.y) * k, c.z + (p.getZ(i) - c.z) * k);
    }
    geo.computeVertexNormals();
    tail = furMesh(geo, 0.009);
    tailGroup.add(tail);
    // 先の丸いキャップ
    const end = pts[pts.length - 1];
    if (!tip) {
      tip = furMesh(sphere(tailRad * 0.72, 1, 1, 1, 16), 0.008);
      tailGroup.add(tip);
    }
    tip.position.copy(end);
  };
  rebuildTail(0);

  const st = { next: 0 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.5, 0),
    setMounted(on) {
      mounted = on;
      st.next = 0;
    },
    update(dt, t, _speed) {
      st.next -= dt;
      if (st.next <= 0) {
        rebuildTail(t);
        st.next = 1 / 24;
      }
      head.rotation.z = Math.sin(t * 0.7) * 0.05;
      head.rotation.y = Math.sin(t * 0.45) * 0.12;
      const b = Math.sin(t * 1.6);
      bodyM.scale.set(1 + b * 0.008, 1 + b * 0.014, 1 + b * 0.008);
      // 耳のぴくっ
      const tw = Math.max(0, Math.sin(t * 0.9 + 2.0) - 0.93) * 14;
      ears[0].rotation.z = S.earOut - tw * 0.18;
      ears[1].rotation.z = -S.earOut;
    },
  };
}

// ------------------------------------------------------------------ 主人公（設定画どおり）

/**
 * 設定画（docs/design/ref/heroine-cat-sheet.jpg）の主人公：つばの広い白い帽子、腰までのウェーブした栗色の髪、
 * 丸い襟と細いリボンの白いノースリーブのワンピース、白いストラップサンダル。5.5 頭身ほどのすらりとした体。
 * 頭まわり（顔・髪・帽子）は旧い頭のローカル座標（半径 0.3）で組み、HEAD_S 倍に縮めて載せる。
 * 体は実寸（足の裏 y=0、頭のてっぺん約 1.5）。
 */
const HEAD_S = 0.5;
const HAIR_PLAYER = "#8a5440";

function buildPlayer(): Character {
  const root = new THREE.Group();
  root.name = "Heroine";
  const body = new THREE.Group();
  root.add(body);

  const skin = toon({ color: SKIN, rim: "#ffc6d8", rimStrength: 0.35 });
  const white = toon({ color: "#ffffff", rim: "#cfe0ff", rimStrength: 0.4, emissive: "#6a6666", side: THREE.DoubleSide });
  const lace = toon({ color: "#f6f2ff", rim: "#ffffff", rimStrength: 0.3, emissive: "#363440", side: THREE.DoubleSide });
  const darkRibbon = toon({ color: "#4a4660", rim: "#cfc8e8", rimStrength: 0.3 });
  const hairMat = toon({ color: "#ffffff", map: hairTexture(0.3, HAIR_PLAYER), rim: "#ffd7c4", rimStrength: 0.5 });
  hairMat.side = THREE.DoubleSide;
  const capMat = toon({ color: "#ffffff", map: hairTexture(0.2, HAIR_PLAYER), rim: "#ffd7c4", rimStrength: 0.5 });

  // ---------------------------------------------------------------- 頭（ローカル：半径 0.3、HEAD_S 倍で載せる）
  const head = new THREE.Group();
  head.scale.setScalar(HEAD_S);
  head.position.set(0, 1.385, 0.005);
  body.add(head);
  const R = 0.3;
  const E: Ell = { r: R, sx: 1.04, sy: 0.95, sz: 0.98 };
  const chin = (v: THREE.Vector3): THREE.Vector3 => {
    const k = Math.min(1, Math.max(0, -v.y / (R * 0.95)));
    const f = (1 - 0.2 * Math.pow(k, 1.45)) * (1 + 0.045 * Math.sin(Math.PI * k));
    v.x *= f;
    v.z *= f;
    return v;
  };
  const hP: PFn = (lon, lat, k = 1) => chin(ellP(E, lon, lat, k));
  const deformGeo = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    const p = g.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      chin(v);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  };
  head.add(toonMesh(deformGeo(sphere(R, E.sx, E.sy, E.sz, 56)), skin, 0.009, LINE));
  const faceOpen = paintFace(false, "s");
  const faceShut = paintFace(true, "s");
  const patchGeo = new THREE.SphereGeometry(R * 1.003, 48, 28, Math.PI / 2 - 0.86, 1.72, 1.0, 1.22);
  patchGeo.scale(E.sx, E.sy, E.sz);
  deformGeo(patchGeo);
  const faceMat = new THREE.MeshToonMaterial({ map: faceOpen, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const facePatch = new THREE.Mesh(patchGeo, faceMat);
  facePatch.receiveShadow = true;
  head.add(facePatch);
  for (const sx of [-1, 1]) {
    const ear = toonMesh(sphere(0.045, 0.6, 1, 0.9, 16), skin);
    ear.position.set(sx * R * 1.02, -0.02, 0);
    head.add(ear);
  }

  // --- 髪のかたまり
  const out = (p: THREE.Vector3): THREE.Vector3 => p.clone().sub(new THREE.Vector3(0, -0.02, 0));
  const back = toonMesh(new THREE.SphereGeometry(R * 1.1, 48, 32, Math.PI / 2 + 0.9, Math.PI * 2 - 1.8, 0, 1.9).scale(1.04, 1.0, 1.04), capMat.clone(), 0.009, LINE);
  (back.material as THREE.Material).side = THREE.DoubleSide;
  back.position.set(0, 0.015, -0.01);
  head.add(back);
  const top = toonMesh(new THREE.SphereGeometry(R * 1.09, 48, 20, 0, Math.PI * 2, 0, 1.35).scale(1.04, 0.98, 1.0), capMat, 0.009, LINE);
  top.position.set(0, 0.01, 0);
  head.add(top);

  const strand = (lon0: number, lat0: number, lon1: number, lat1: number, k0: number, k1: number, bulge = 0.02, n = 12): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const e = t * t * (3 - 2 * t) * 0.35 + t * 0.65;
      pts.push(hP(lon0 + (lon1 - lon0) * e, lat0 + (lat1 - lat0) * t, k0 + (k1 - k0) * t + bulge * Math.sin(Math.PI * t)));
    }
    return pts;
  };
  const addStrand = (pts: THREE.Vector3[], W: number, thick: number, blunt = 0, parent: THREE.Object3D = head, outward: (p: THREE.Vector3) => THREE.Vector3 = out): THREE.Mesh => {
    const m = toonMesh(blade(pts, outward, strandWidth(W, blunt), (t) => thick * (1 - 0.4 * t)), hairMat, 0.006, LINE);
    parent.add(m);
    return m;
  };
  // 前髪：中央よりすこし分けて、左右へやわらかく流す（おでこはほぼ隠れる）
  for (const s of [-1, 1]) {
    const a = [[0.06, 0.32, 0.5, 0.075], [0.3, 0.56, 0.38, 0.085], [0.56, 0.86, 0.22, 0.085], [0.86, 1.1, -0.05, 0.075]];
    for (const [l0, l1, lat, W] of a) addStrand(strand(s * l0, 1.0, s * l1, lat + (s > 0 ? -0.03 : 0), 1.082, 1.1, 0.012), W, 0.016, 0);
  }
  // 顔まわりの髪（耳のうしろから肩の前へ）：頭の丸みにそってから、むねのあたりまで波うって垂れる
  const sideLock = (s: number, lon0: number, j: number, endY: number, W: number): void => {
    const pts = strand(s * lon0, 0.85, s * (lon0 + 0.12), -0.55, 1.09, 1.13, 0.014, 9);
    const base = pts[pts.length - 1];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push(new THREE.Vector3(s * (Math.abs(base.x) + 0.02 + 0.05 * Math.sin(t * 5.2 + j * 1.4)), base.y + (endY - base.y) * t, 0.13 + 0.1 * t + 0.02 * j));
    }
    addStrand(pts, W, 0.02, 0.25, head, (p) => new THREE.Vector3(s * 0.3, 0.05, 1).add(new THREE.Vector3(0, 0, p.z * 0)));
  };
  for (const s of [-1, 1]) {
    sideLock(s, 1.28, 0, -1.0, 0.085);
    sideLock(s, 1.5, 1, -0.78, 0.095);
    sideLock(s, 1.7, 2, -1.1, 0.08);
  }
  // 後ろ髪：腰までのウェーブ。頭のうしろから背中へ、太く重なる房の面（すきまなし）を2枚かさねる
  const backHair = new THREE.Group();
  head.add(backHair);
  const mantleTex = hairTexture(0.3, HAIR_PLAYER);
  mantleTex.wrapS = THREE.RepeatWrapping;
  mantleTex.repeat.set(3, 1);
  const mantleMat = toon({ color: "#ffffff", map: mantleTex, rim: "#ffd7c4", rimStrength: 0.5 });
  mantleMat.side = THREE.DoubleSide;
  const mantle = (half: number, yTop: number, yEnd: number, rx0: number, rx1: number, rz0: number, rz1: number, locks: number, phase: number, hem: number): THREE.Mesh => {
    const nu = 72;
    const nv = 26;
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= nu; i++) {
      const sU = i / nu;
      const th = Math.PI + (sU - 0.5) * 2 * half;
      // 房ごとに長さがちがう（すその波うち）
      const yE = yEnd + hem * Math.sin(sU * Math.PI * 2 * locks + phase) - hem * 0.6 * Math.sin(sU * Math.PI * 2 * locks * 2.3 + phase * 2);
      for (let j = 0; j <= nv; j++) {
        const v = j / nv;
        const k = Math.pow(v, 0.75);
        const wav = 0.035 * Math.sin(th * locks * 1.5 + v * 6 + phase) * Math.min(1, v * 2.5) + 0.02 * Math.sin(th * locks * 3 - v * 9) * v;
        const rx = rx0 + (rx1 - rx0) * k + wav;
        const rz = rz0 + (rz1 - rz0) * k + wav;
        const y = yTop + (yE - yTop) * v;
        pos.push(rx * Math.sin(th), y, -0.01 + rz * Math.cos(th));
        uv.push(sU, 1 - v);
      }
    }
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = i * (nv + 1) + j;
        const b = a + nv + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return toonMesh(g, mantleMat, 0.008, LINE);
  };
  backHair.add(mantle(2.05, 0.12, -1.02, 0.34, 0.5, 0.34, 0.44, 3, 0.3, 0.07));
  backHair.add(mantle(1.45, 0.1, -0.86, 0.35, 0.47, 0.36, 0.48, 4, 1.7, 0.06));

  // ---------------------------------------------------------------- つばの広い白い帽子
  const hat = new THREE.Group();
  hat.position.set(0, 0.215, -0.015);
  hat.rotation.set(-0.2, 0, 0.0);
  const hatMat = toon({ color: "#ffffff", side: THREE.DoubleSide, rim: "#e8ecff", rimStrength: 0.4, emissive: "#34323a" });
  const hatGeo = lathe(
    smoothProfile([[0.0, 0.245], [0.15, 0.24], [0.28, 0.205], [0.345, 0.11], [0.352, 0.02], [0.42, 0.0], [0.5, -0.03], [0.58, -0.08], [0.575, -0.092], [0.5, -0.055], [0.36, -0.03]], 50),
    64,
  );
  hat.add(toonMesh(hatGeo, hatMat, 0.01, LINE));
  const band = toonMesh(lathe(smoothProfile([[0.348, 0.0], [0.362, 0.012], [0.362, 0.07], [0.35, 0.085]], 8), 56), lace, 0.005, LINE);
  hat.add(band);
  // 右（見る側：+X）のわきの白いリボン
  const bow = new THREE.Group();
  const phi = 1.15;
  bow.position.set(Math.sin(phi) * 0.372, 0.045, Math.cos(phi) * 0.372);
  bow.rotation.y = phi;
  for (const sx of [-1, 1]) {
    const loop = toonMesh(sphere(0.085, 1.1, 0.72, 0.34, 20), lace, 0.006, LINE);
    loop.position.set(sx * 0.085, 0.005, 0.0);
    loop.rotation.z = sx * 0.32;
    bow.add(loop);
    const tailR = toonMesh(lathe([[0, 0], [0.02, 0.015], [0.03, 0.1], [0.018, 0.17], [0, 0.18]], 10), lace, 0.005, LINE);
    tailR.scale.z = 0.35;
    tailR.position.set(sx * 0.03, -0.005, 0.0);
    tailR.rotation.z = Math.PI + sx * -0.22;
    bow.add(tailR);
  }
  const knot = toonMesh(sphere(0.04, 1, 1, 0.7, 14), lace, 0.005, LINE);
  knot.position.z = 0.012;
  bow.add(knot);
  hat.add(bow);
  head.add(hat);

  // ---------------------------------------------------------------- 首・胴・ワンピース
  const neck = toonMesh(new THREE.CylinderGeometry(0.032, 0.036, 0.1, 16), skin, 0.004, LINE);
  neck.position.set(0, 1.2, 0.0);
  body.add(neck);

  // ワンピース：ノースリーブの身ごろ → ゆるくしぼった腰 → ひざ丈のふんわり広がるスカート
  const dressGeo = lathe(
    smoothProfile([[0.0, 1.17], [0.07, 1.165], [0.105, 1.13], [0.108, 1.07], [0.098, 1.0], [0.085, 0.95], [0.082, 0.93], [0.1, 0.9], [0.15, 0.82], [0.215, 0.7], [0.27, 0.6], [0.3, 0.52]], 54),
    72,
  );
  const dp = dressGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < dp.count; i++) {
    const x = dp.getX(i);
    const y = dp.getY(i);
    const z = dp.getZ(i);
    const a = Math.atan2(z, x);
    // 身ごろは前後にうすく。腰から下は円へ
    const flat = 0.74 + 0.26 * THREE.MathUtils.smoothstep(0.96 - y, 0, 0.14);
    // すそのゆるいひだ
    const k = THREE.MathUtils.smoothstep(0.82 - y, 0, 0.3);
    const f = 1 + 0.035 * k * Math.sin(a * 9);
    dp.setXYZ(i, x * f, y + 0.008 * k * Math.sin(a * 9 + 1), z * f * flat);
  }
  dressGeo.computeVertexNormals();
  const dress = toonMesh(dressGeo, white, 0.008, LINE);
  const skirtBase = new THREE.Vector3(1, 1, 1);
  body.add(dress);
  // 腰のギャザー
  const waist = toonMesh(lathe(smoothProfile([[0.084, 0.965], [0.098, 0.95], [0.1, 0.915], [0.088, 0.9]], 8), 48), white, 0.005, LINE);
  waist.scale.z = 0.86;
  body.add(waist);
  // すそのフリル（波うつ）
  const frillGeo = lathe(smoothProfile([[0.285, 0.575], [0.312, 0.535], [0.328, 0.5], [0.318, 0.482]], 10), 90);
  const fp = frillGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < fp.count; i++) {
    const x = fp.getX(i);
    const y = fp.getY(i);
    const z = fp.getZ(i);
    const a = Math.atan2(z, x);
    const k = THREE.MathUtils.smoothstep(0.575 - y, 0.0, 0.09);
    fp.setXYZ(i, x * (1 + 0.012 * k * Math.sin(a * 24)), y + 0.014 * k * Math.sin(a * 24 + 0.8), z * (1 + 0.012 * k * Math.sin(a * 24)));
  }
  frillGeo.computeVertexNormals();
  const frill = toonMesh(frillGeo, lace, 0.006, LINE);
  body.add(frill);
  // 丸いフリルの襟
  const collarGeo = lathe(smoothProfile([[0.055, 1.19], [0.11, 1.182], [0.138, 1.155], [0.142, 1.13]], 10), 48);
  const collar = toonMesh(collarGeo, white, 0.005, LINE);
  collar.scale.z = 0.88;
  body.add(collar);
  const cfGeo = lathe(smoothProfile([[0.135, 1.158], [0.152, 1.145], [0.156, 1.12], [0.14, 1.108]], 10), 64);
  const cfp = cfGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < cfp.count; i++) {
    const x = cfp.getX(i);
    const y = cfp.getY(i);
    const z = cfp.getZ(i);
    const a = Math.atan2(z, x);
    const k = THREE.MathUtils.smoothstep(1.158 - y, 0.0, 0.05);
    cfp.setXYZ(i, x * (1 + 0.012 * k * Math.sin(a * 26)), y + 0.006 * k * Math.sin(a * 26), z * (1 + 0.012 * k * Math.sin(a * 26)));
  }
  cfGeo.computeVertexNormals();
  const collarFrill = toonMesh(cfGeo, lace, 0.005, LINE);
  collarFrill.scale.z = 0.88;
  body.add(collarFrill);
  // 細い濃い色のリボン（襟の前でちょうちょ結び）
  const tieY = 1.112;
  const tieZ = 0.108;
  const tieKnot = toonMesh(sphere(0.014, 1, 1, 0.8, 10), darkRibbon, 0.003, LINE);
  tieKnot.position.set(0, tieY, tieZ);
  body.add(tieKnot);
  for (const sx of [-1, 1]) {
    const lp = toonMesh(sphere(0.026, 1.3, 0.7, 0.35, 12), darkRibbon, 0.003, LINE);
    lp.position.set(sx * 0.027, tieY + 0.004, tieZ - 0.002);
    lp.rotation.z = sx * -0.35;
    body.add(lp);
    const tl = toonMesh(lathe([[0, 0], [0.006, 0.01], [0.008, 0.085], [0.004, 0.13], [0, 0.135]], 8), darkRibbon, 0.003, LINE);
    tl.scale.z = 0.3;
    tl.position.set(sx * 0.01, tieY - 0.01, tieZ - 0.004);
    tl.rotation.set(0.1, 0, Math.PI + sx * 0.12);
    body.add(tl);
  }

  // ---------------------------------------------------------------- 腕（ノースリーブ：肩を支点にふる）
  const arms: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(sx * 0.112, 1.125, 0);
    const shoulder = toonMesh(sphere(0.048, 1, 1, 1, 16), skin, 0.004, LINE);
    arm.add(shoulder);
    const limb = toonMesh(lathe(smoothProfile([[0, -0.395], [0.025, -0.385], [0.027, -0.32], [0.034, -0.2], [0.043, -0.1], [0.047, -0.01], [0, 0.0]], 12), 20), skin, 0.005, LINE);
    arm.add(limb);
    const hand = toonMesh(sphere(0.026, 0.85, 1.1, 0.45, 18), skin, 0.004, LINE);
    hand.position.set(0, -0.425, 0);
    arm.add(hand);
    arm.rotation.z = sx * 0.34;
    body.add(arm);
    arms.push(arm);
  }

  // ---------------------------------------------------------------- 脚と白いストラップサンダル
  const legs: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(sx * 0.062, 0.52, 0);
    const lg = toonMesh(lathe(smoothProfile([[0, -0.465], [0.028, -0.46], [0.031, -0.41], [0.038, -0.33], [0.04, -0.25], [0.037, -0.17], [0.047, -0.07], [0.05, -0.01], [0, 0.0]], 14), 20), skin, 0.005, LINE);
    leg.add(lg);
    const foot = toonMesh(sphere(0.036, 0.95, 0.6, 2.0, 18), skin, 0.004, LINE);
    foot.position.set(0, -0.485, 0.03);
    leg.add(foot);
    const sole = toonMesh(sphere(0.036, 1, 0.3, 2.2, 18), white, 0.004, LINE);
    sole.position.set(0, -0.507, 0.03);
    leg.add(sole);
    const ankle = toonMesh(new THREE.TorusGeometry(0.026, 0.005, 6, 18).rotateX(Math.PI / 2), white, 0.002, LINE);
    ankle.position.set(0, -0.448, 0);
    leg.add(ankle);
    const strap = toonMesh(new THREE.TorusGeometry(0.03, 0.005, 6, 16, Math.PI).rotateY(Math.PI / 2), white, 0.002, LINE);
    strap.position.set(0, -0.495, 0.045);
    leg.add(strap);
    body.add(leg);
    legs.push(leg);
  }

  // 黒猫をのせる左肩（見る側から右：+X）
  const catMount = new THREE.Object3D();
  catMount.position.set(0.14, 1.165, -0.015);
  body.add(catMount);

  const state = { blink: 0, nextBlink: 2.5, gait: 0, wave: 0, nextWave: 4 };
  return {
    root,
    focus: new THREE.Vector3(0, 1.0, 0),
    catMount,
    update(dt, t, speed) {
      const br = Math.sin(t * 1.8) * 0.5 + 0.5;
      dress.scale.set(skirtBase.x * (1 + br * 0.006), skirtBase.y * (1 + br * 0.008), skirtBase.z * (1 + br * 0.006));
      head.rotation.z = Math.sin(t * 0.9) * 0.015;
      head.position.y = 1.385 + Math.sin(t * 1.8 + 0.4) * 0.003;
      backHair.rotation.x = Math.sin(t * 1.2) * 0.02;
      state.nextBlink -= dt;
      if (state.nextBlink <= 0 && state.blink <= 0) {
        state.blink = 0.13;
        state.nextBlink = 2.2 + Math.random() * 3.0;
      }
      if (state.blink > 0) {
        state.blink -= dt;
        faceMat.map = faceShut;
      } else {
        faceMat.map = faceOpen;
      }
      const w = Math.min(1, speed / 2.5);
      state.gait += dt * (4 + speed * 2.4) * (w > 0.02 ? 1 : 0);
      const sw = Math.sin(state.gait) * 0.5 * w;
      legs[0].rotation.x = sw;
      legs[1].rotation.x = -sw;
      arms[0].rotation.x = -sw * 0.8;
      arms[1].rotation.x = sw * 0.8;
      // 待機中にときどき右手（見る側の左：-X）をふる
      state.nextWave -= dt;
      if (state.nextWave <= 0 && state.wave <= 0 && w < 0.05) {
        state.wave = 2.4;
        state.nextWave = 7 + Math.random() * 6;
      }
      let wv = 0;
      if (state.wave > 0) {
        state.wave -= dt;
        const e = Math.sin(Math.PI * Math.min(1, Math.max(0, 1 - state.wave / 2.4)));
        wv = Math.min(1, e * 2.2);
        if (w > 0.05) state.wave = 0;
        arms[0].rotation.z = -(0.34 + (2.25 - 0.34) * wv + Math.sin(t * 11) * 0.16 * wv);
        arms[0].rotation.x *= 1 - wv;
      } else {
        arms[0].rotation.z = -0.34;
      }
      body.position.y = Math.abs(Math.sin(state.gait)) * 0.025 * w;
      frill.rotation.z = dress.rotation.z = Math.sin(state.gait) * 0.025 * w;
    },
  };
}
