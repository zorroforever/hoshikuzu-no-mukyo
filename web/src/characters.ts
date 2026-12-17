/**
 * キャラクターの読み込み口はここ1か所（loadHeroine / loadCat）。
 * 自前の形（Lathe・押し出し・頭にそわせた面）で組んだ仮モデルを返す。VRM に差し替えるときは README の手順（?vrm=URL）を参照。
 *
 * 案の切り替え：?cat=a|b|c と ?face=a|b|c（README 参照）。
 */
import * as THREE from "three";
import { toonChar as toon, toonMesh, CHAR_GRADIENT } from "./toon";
import { paintFace, type FaceOpts, type FaceStyle } from "./faces";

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

function hairTexture(bandY: number, hair?: string, streakA = 0.18): THREE.CanvasTexture {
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
  g.strokeStyle = `rgba(90,50,56,${streakA})`;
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
  /** 新しい作りのヒロイン（claude / codex / gemini）。なければ旧い作り（Pi など）。 */
  design?: string;
  hair_mid?: string;
  hair_tip?: string;
  eye_color?: string;
  eye_color2?: string;
}

export function buildHeroineFor(face: FaceVariant, look: HeroineLook): Character {
  if (look.design === "claude" || look.design === "codex" || look.design === "gemini" || look.design === "pi") return buildAiGirl(look);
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
  const faceMat = new THREE.MeshToonMaterial({ map: faceOpen, gradientMap: CHAR_GRADIENT, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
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
  base.addColorStop(0, dark ? "#3a3a52" : "#2c2446");
  base.addColorStop(0.35, "#0c0a14");
  base.addColorStop(1, "#020204");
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
  const frameMat = toon({ color: "#16131f", rim: "#8a86b0", rimStrength: 0.35 });
  const glasses = new THREE.Group();
  const fw = L.frameW + 0.012;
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

  // 肩にのるときは、ゲームのカメラでも見えるよう中身を大きくする（root の拡縮は main.ts が持つ）
  const inner = new THREE.Group();
  for (const ch of [...root.children]) inner.add(ch);
  root.add(inner);
  const st = { next: 0 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.5, 0),
    setMounted(on) {
      mounted = on;
      inner.scale.setScalar(on ? 1.55 : 1);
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
 * 丸い襟と細いリボンの白いノースリーブのワンピース、白いローファー。5.5 頭身ほどのすらりとした体。
 * 頭まわり（顔・髪・帽子）は旧い頭のローカル座標（半径 0.3）で組み、HEAD_S 倍に縮めて載せる。
 * 体は実寸（足の裏 y=0、頭のてっぺん約 1.5）。
 */
const HEAD_S = 0.5;
/**
 * ちびキャラ（約 2.2 頭身）の共通の土台。頭は大きく、からだ（首から下）は旧い骨格を一様に縮めて
 * ずんぐりとやわらかく。手足は太め、首は短く（頭が肩にのる）。主人公・Claude が使い、2 回目で他のヒロインにも使う。
 */
const CHIBI = {
  bs: 0.6, // からだの縮み（y）
  bx: 0.74, // からだの横・奥ゆき（y より太く）
  headS: 0.86, // 頭の大きさ（旧 HEAD_S = 0.5）
  headY: 0.965, // 頭の中心の高さ（あごと襟の間に短い首がのぞくよう、0.88 から上げ、案1 の太さに合わせて 0.98 から少し戻した）
  limb: 1.32, // うで・あしの太さ
  rootS: 1.25, // 全体（ゲーム内の背丈をそろえる）
};
const HAIR_PLAYER = "#8a5440";

/** 主人公の前髪の案。開発用に URL の `?bangs=0|1|2` で切り替える（0 = 以前の一直線の前髪、1 = 中分けのシースルー、2 = 片側へ流す）。 */
function currentBangs(): 0 | 1 | 2 {
  let k: string | null = null;
  try {
    k = new URLSearchParams(globalThis.location?.search ?? "").get("bangs");
  } catch {
    k = null;
  }
  return k === "0" ? 0 : k === "2" ? 2 : 1;
}

/** 髪のキャップの前側の縁をぎざぎざに持ち上げる（縁が水平な一直線にならないように）。geo は SphereGeometry（thetaStart 0、thetaLength = len）。 */
function jaggedCapEdge(geo: THREE.SphereGeometry, len: number, seed: number): THREE.SphereGeometry {
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const r = Math.hypot(x, y, z);
    const th = Math.acos(Math.max(-1, Math.min(1, y / r)));
    const sinT = Math.sin(th);
    if (sinT < 1e-4) continue;
    const a = Math.atan2(x, z); // 0 = 正面
    const mask = 1 - Math.min(1, Math.max(0, (Math.abs(a) - 1.15) / 0.5));
    const saw = Math.abs(Math.sin(a * 5.3 + seed)) * 0.6 + Math.abs(Math.sin(a * 11.1 + seed * 2)) * 0.4;
    const d = mask * (0.07 + 0.05 * saw);
    const th2 = (th * (len - d)) / len;
    const k = Math.sin(th2) / sinT;
    p.setXYZ(i, x * k, r * Math.cos(th2), z * k);
  }
  geo.computeVertexNormals();
  return geo;
}

/** ヒロイン4人の顔。開発用に URL の `?hface=0|1` で切り替える（0 = 旧い顔、1 = 主人公と同じ作り（既定））。 */
function currentHFace(): 0 | 1 {
  let k: string | null = null;
  try {
    k = new URLSearchParams(globalThis.location?.search ?? "").get("hface");
  } catch {
    k = null;
  }
  return k === "0" ? 0 : 1;
}

/** ローファーのヒールの案。開発用に URL の `?heel=0|1|2` で切り替える（0 = 旧案、1 = 低め、2 = やや高め（既定））。 */
function currentHeel(): 0 | 1 | 2 {
  let k: string | null = null;
  try {
    k = new URLSearchParams(globalThis.location?.search ?? "").get("heel");
  } catch {
    k = null;
  }
  return k === "0" ? 0 : k === "1" ? 1 : 2;
}

/** 首の太さの案。開発用に URL の `?neck=0|1|2` で切り替える（0 = 細い旧案、1 = やや太い（既定）、2 = しっかり太い）。 */
function currentNeck(): 0 | 1 | 2 {
  let k: string | null = null;
  try {
    k = new URLSearchParams(globalThis.location?.search ?? "").get("neck");
  } catch {
    k = null;
  }
  return k === "0" ? 0 : k === "2" ? 2 : 1;
}

/** ちびキャラの首：短い筒。下（肩側）をやや広げて肩へつなぐ。リムライトを切り、上（あごの下）ほど暗くして、あごの影にする。 */
function makeNeck(line: string): THREE.Mesh {
  const v = currentNeck();
  const rTop = v === 0 ? 0.044 : v === 1 ? 0.06 : 0.075;
  const rBot = v === 0 ? 0.05 : rTop * 1.22;
  const geo = new THREE.CylinderGeometry(rTop, rBot, 0.15, 24, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const top = new THREE.Color("#d2a290");
  const mid = new THREE.Color("#f0d5c5");
  const cols: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const t = Math.min(1, Math.max(0, (pos.getY(i) + 0.075) / 0.15)); // 0 = 下、1 = 上
    const c = mid.clone().lerp(top, Math.pow(t, 1.6));
    cols.push(c.r, c.g, c.b);
  }
  geo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
  const mat = toon({ color: "#ffffff", rim: null });
  mat.vertexColors = true;
  const neck = toonMesh(geo, mat, 0.004, line);
  neck.position.set(0, 1.2, 0.0);
  return neck;
}

function buildPlayer(): Character {
  const root = new THREE.Group();
  root.name = "Heroine";
  root.scale.setScalar(CHIBI.rootS);
  const body = new THREE.Group();
  body.scale.set(CHIBI.bx, CHIBI.bs, CHIBI.bx);
  root.add(body);

  const skin = toon({ color: SKIN, rim: "#ffc6d8", rimStrength: 0.35 });
  const white = toon({ color: "#ffffff", rim: "#cfe0ff", rimStrength: 0.4, emissive: "#6a6666", side: THREE.DoubleSide });
  const lace = toon({ color: "#f6f2ff", rim: "#ffffff", rimStrength: 0.3, emissive: "#363440", side: THREE.DoubleSide });
  const darkRibbon = toon({ color: "#4a4660", rim: "#cfc8e8", rimStrength: 0.3 });
  const hairMat = toon({ color: "#ffffff", map: hairTexture(0.3, HAIR_PLAYER, 0.07), rim: "#ffd7c4", rimStrength: 0.5 });
  hairMat.side = THREE.DoubleSide;
  const capMat = toon({ color: "#ffffff", map: hairTexture(0.2, HAIR_PLAYER), rim: "#ffd7c4", rimStrength: 0.5 });

  // ---------------------------------------------------------------- 頭（ローカル：半径 0.3、HEAD_S 倍で載せる）
  const head = new THREE.Group();
  head.scale.setScalar(CHIBI.headS);
  head.position.set(0, CHIBI.headY, 0.005);
  root.add(head);
  const R = 0.3;
  const E: Ell = { r: R, sx: 1.04, sy: 0.95, sz: 0.98 };
  const FLAT = 0.3;
  const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const chin = (v: THREE.Vector3): THREE.Vector3 => {
    const k = Math.min(1, Math.max(0, -v.y / (R * 0.95)));
    // あごを丸く：下ほど細くする量を減らし、下半分のふくらみを下寄りに足して U 字に近い弧にする
    // （ふくらみの項は k=0 の目の高さで傾きを持たない形にする：折れ目が顔パッチとずれて上まぶたに線が出た）
    const f = (1 - 0.04 * Math.pow(k, 2.6)) * (1 + 0.09 * Math.sin(Math.PI * Math.pow(k, 1.4)));
    const s = v.y / R;
    // 横顔を平らに：目の高さ（赤道）がいちばん前へ出るので、前面の上下を少し前へ出して縦の輪郭をならす
    const fl = v.z > 0 ? 1 + FLAT * s * s * (1 - smooth(0.55, 0.85, Math.abs(s))) * (s > 0 ? 0.5 : 1) * Math.min(1, v.z / (R * 0.5)) : 1;
    v.x *= f;
    v.z *= f * fl;
    // 下端を少し平らに（点にならないように）
    if (k > 0.75) v.y *= 1 - 0.1 * Math.pow((k - 0.75) / 0.25, 2);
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
  const faceMat = new THREE.MeshToonMaterial({ map: faceOpen, gradientMap: CHAR_GRADIENT, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const facePatch = new THREE.Mesh(patchGeo, faceMat);
  facePatch.receiveShadow = true;
  head.add(facePatch);
  // 鼻筋：横顔で小さくとがって見える程度の、肌色のちいさなふくらみ（正面ではほとんど見えない）
  // 顔になじませる：リムライトを切り、肌よりほんの少し暗い色にして、白い粒に見えないようにする
  const noseMat = toon({ color: "#f8e4d8", rim: null });
  const nose = new THREE.Mesh(sphere(0.016, 0.6, 0.7, 1.35, 14), noseMat);
  nose.position.copy(hP(0, -0.39, 1.0)).add(new THREE.Vector3(0, 0, -0.008));
  nose.rotation.x = 0.35;
  head.add(nose);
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
  const bangs = currentBangs();
  const topGeo = new THREE.SphereGeometry(R * 1.09, 72, 20, 0, Math.PI * 2, 0, 1.35);
  if (bangs !== 0) jaggedCapEdge(topGeo, 1.35, bangs === 2 ? 1.7 : 0.4);
  const top = toonMesh(topGeo.scale(1.04, 0.98, 1.0), capMat, 0.009, LINE);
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
  // 前髪：キャップの縁を毛束の下に隠し、おでこの一直線をなくす。長さ・幅・向きをばらつかせ、すき間からおでこをのぞかせる
  if (bangs === 0) {
    const fringe: [number, number, number][] = [
      [-0.78, 0.14, 0.1], [-0.52, 0.3, 0.11], [-0.27, 0.38, 0.11], [-0.05, 0.3, 0.1],
      [0.1, 0.34, 0.1], [0.3, 0.4, 0.11], [0.55, 0.3, 0.11], [0.8, 0.16, 0.1],
    ];
    for (const [lon, endLat, W] of fringe) addStrand(strand(lon * 0.8, 1.05, lon * 1.06, endLat, 1.082, 1.105, 0.014), W, 0.05, 0.0);
  } else {
    // [始まりの経度, 終わりの経度, 毛先の緯度, 幅, 厚み, 殻の外への出（k）]
    type B = [number, number, number, number, number, number];
    let list: B[];
    if (bangs === 1) {
      // 中分けのシースルー：分け目から左右へ流れ、中ほどが長く外側は頬へ。細い毛束をまぜる
      const half: B[] = [
        [0.03, 0.1, 0.34, 0.07, 0.04, 1.1],
        [0.12, 0.24, 0.26, 0.1, 0.05, 1.105],
        [0.3, 0.4, 0.31, 0.045, 0.04, 1.1],
        [0.38, 0.55, 0.27, 0.1, 0.05, 1.105],
        [0.64, 0.84, 0.15, 0.1, 0.05, 1.105],
        [0.88, 1.08, 0.02, 0.09, 0.045, 1.11],
      ];
      list = [];
      for (const [l0, l1, e, W, t, k] of half) {
        list.push([-l0, -l1, e, W, t, k]);
        list.push([l0 * 1.02, l1 * 1.03, e - 0.03 * Math.sin(l0 * 9), W * 0.96, t, k]);
      }
      // 手前の層のうしろに、やや短い毛束をもう一層
      list.push([-0.13, -0.3, 0.38, 0.09, 0.04, 1.085], [0.13, 0.3, 0.36, 0.09, 0.04, 1.085], [-0.5, -0.7, 0.34, 0.09, 0.04, 1.085], [0.5, 0.72, 0.32, 0.09, 0.04, 1.085]);
    } else {
      // 片側（向かって左）で分けて、右へ流す：毛先が右下へ向かい、右ほど長い
      list = [
        [-0.95, -1.1, 0.04, 0.09, 0.045, 1.11],
        [-0.72, -0.62, 0.26, 0.09, 0.05, 1.105],
        [-0.55, -0.3, 0.36, 0.1, 0.05, 1.105],
        [-0.38, 0.0, 0.34, 0.11, 0.05, 1.105],
        [-0.2, 0.3, 0.3, 0.11, 0.05, 1.105],
        [-0.05, 0.5, 0.22, 0.06, 0.04, 1.1],
        [0.08, 0.62, 0.2, 0.11, 0.05, 1.105],
        [0.3, 0.84, 0.17, 0.1, 0.05, 1.105],
        [0.58, 1.0, 0.1, 0.1, 0.05, 1.105],
        [0.84, 1.14, -0.02, 0.09, 0.045, 1.11],
        [-0.2, 0.05, 0.4, 0.09, 0.04, 1.085],
        [0.25, 0.55, 0.36, 0.09, 0.04, 1.085],
      ];
    }
    for (const [l0, l1, e, W, t, k] of list) addStrand(strand(l0 * 0.9, 1.05, l1, e, k - 0.02, k, 0.014), W, t, bangs === 1 ? 0.16 : 0.0);
  }
  for (const s of [-1, 1]) addStrand(strand(s * 1.0, 1.0, s * 1.16, -0.18, 1.085, 1.11, 0.012), 0.085, 0.045, 0.0);
  // 顔まわりの髪（耳のうしろから肩の前へ）：頭の丸みにそってから、むねのあたりまで波うって垂れる
  const sideLock = (s: number, lon0: number, j: number, endY: number, W: number): void => {
    const pts = strand(s * lon0, 0.85, s * (lon0 + 0.12), -0.55, 1.09, 1.13, 0.014, 9);
    const base = pts[pts.length - 1];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push(new THREE.Vector3(s * (Math.abs(base.x) + 0.02 + 0.05 * Math.sin(t * 5.2 + j * 1.4)), base.y + (endY - base.y) * t, 0.13 + 0.1 * t + 0.02 * j));
    }
    addStrand(pts, W * 0.95, 0.05, 0.35, head, (p) => new THREE.Vector3(s * 0.3, 0.05, 1).add(new THREE.Vector3(0, 0, p.z * 0)));
  };
  for (const s of [-1, 1]) {
    sideLock(s, 1.28, 0, -0.62, 0.095);
    sideLock(s, 1.5, 1, -0.5, 0.1);
    
  }
  // 後ろ髪：腰までのウェーブ。頭のうしろから背中へ、太く重なる房の面（すきまなし）を2枚かさねる
  const backHair = new THREE.Group();
  head.add(backHair);
  const mantleTex = hairTexture(0.3, HAIR_PLAYER, 0.08);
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
  backHair.add(mantle(2.05, 0.12, -0.7, 0.34, 0.46, 0.34, 0.42, 3, 0.3, 0.07));
  backHair.add(mantle(1.45, 0.1, -0.58, 0.35, 0.44, 0.36, 0.45, 4, 1.7, 0.06));

  // ---------------------------------------------------------------- つばの広い白い帽子
  const hat = new THREE.Group();
  hat.position.set(0, 0.225, -0.02);
  hat.rotation.set(-0.26, 0, 0.0);
  hat.scale.setScalar(0.9);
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
  const neck = makeNeck(LINE);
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
    arm.scale.set(CHIBI.limb, 1, CHIBI.limb);
    body.add(arm);
    arms.push(arm);
  }

  // ---------------------------------------------------------------- 脚と白いローファー
  const legs: THREE.Group[] = [];
  const heelV = currentHeel();
  // heel=0 は旧案（7afcf39）の色。1/2 は黄みを抜いた白（暖色光でも黄ばまない）
  const shoeMat = heelV === 0
    ? toon({ color: "#fbf7ee", rim: "#ffffff", rimStrength: 0.3, emissive: "#55514a", side: THREE.DoubleSide })
    : toon({ color: "#ffffff", rim: "#ffffff", rimStrength: 0.3, emissive: "#4e5058", side: THREE.DoubleSide });
  const saddleMat = heelV === 0
    ? toon({ color: "#efe6d2", rim: "#ffffff", rimStrength: 0.25, emissive: "#3c382f" })
    : toon({ color: "#f1f0ee", rim: "#ffffff", rimStrength: 0.25, emissive: "#3a3b40" });
  const soleMat = toon({ color: "#d6d3de", rim: null, emissive: "#1e1d24" });
  // ヒールは底より少し濃い灰色にして、白い革との境をはっきりさせる
  const heelMat = toon({ color: "#9b97a6", rim: null, emissive: "#17161c" });
  const sockMat = toon({ color: "#ffffff", rim: null, emissive: "#4a4848" });
  const shineMat = new THREE.MeshBasicMaterial({ color: "#ffffff" });
  // ヒールの高さ（かかとが上がる量）。つま先の底は地面に接し、かかとの底も同じ高さの地面に接する
  const heelH = heelV === 1 ? 0.016 : heelV === 2 ? 0.028 : 0;
  const groundY = -0.521;
  for (const sx of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(sx * 0.062, 0.52, 0);
    const lg = toonMesh(lathe(smoothProfile([[0, -0.465], [0.028, -0.46], [0.031, -0.41], [0.038, -0.33], [0.04, -0.25], [0.037, -0.17], [0.047, -0.07], [0.05, -0.01], [0, 0.0]], 14), 20), skin, 0.005, LINE);
    leg.add(lg);
    // 白いローファー：革の甲、足首をつつむ履き口、サドル（甲の帯）と小さなひし形、底、ブロックヒール
    const sock = toonMesh(new THREE.CylinderGeometry(0.031, 0.033, 0.034, 18), sockMat, 0.002, LINE);
    sock.position.set(0, -0.447, 0);
    leg.add(sock);
    // 靴本体は母指球あたりを軸に、かかとだけ持ち上げる
    const foot = new THREE.Group();
    foot.position.set(0, groundY + 0.0035 + 0.0, 0.05);
    foot.rotation.x = heelH / 0.085;
    const fy = (y: number) => y - (groundY + 0.0035);
    const upper = toonMesh(sphere(0.04, 1.0, 0.62, 1.95, 20), shoeMat, 0.004, LINE);
    upper.position.set(0, fy(-0.487), 0.028 - 0.05);
    foot.add(upper);
    const collar = toonMesh(new THREE.CylinderGeometry(0.037, 0.041, 0.03, 18, 1, true), shoeMat, 0.003, LINE);
    collar.position.set(0, fy(-0.469), -0.001 - 0.05);
    foot.add(collar);
    const sole = toonMesh(sphere(0.042, 1, 0.2, 2.0, 18), soleMat, 0.004, LINE);
    sole.position.set(0, fy(-0.509), 0.028 - 0.05);
    foot.add(sole);
    const saddle = toonMesh(new THREE.TorusGeometry(0.035, 0.0095, 6, 16, Math.PI).rotateY(Math.PI / 2), saddleMat, 0.002, LINE);
    saddle.scale.set(1, 0.7, 1);
    saddle.position.set(0, fy(-0.494), 0.046 - 0.05);
    foot.add(saddle);
    const gem = toonMesh(new THREE.OctahedronGeometry(0.012, 0), saddleMat, 0.002, LINE);
    gem.scale.set(1, 1.2, 0.5);
    gem.position.set(0, fy(-0.458), 0.05 - 0.05);
    foot.add(gem);
    const shine = new THREE.Mesh(sphere(0.005, 1.3, 0.6, 1.0, 8), shineMat);
    shine.position.set(0, fy(-0.469), 0.092 - 0.05);
    shine.rotation.x = -0.5;
    foot.add(shine);
    if (heelV === 0) {
      // 旧案：薄い箱のかかと
      const heel = toonMesh(new THREE.BoxGeometry(0.066, 0.022, 0.044), soleMat, 0.003, LINE);
      heel.position.set(0, fy(-0.51), -0.02 - 0.05);
      foot.add(heel);
    }
    leg.add(foot);
    if (heelV !== 0) {
      // ブロックヒール：靴のかかとの真下（後端より内側）。地面から底までの太い四角い箱
      const hh = heelH + 0.012;
      const heel = toonMesh(new THREE.BoxGeometry(0.058, hh, 0.034), heelMat, 0.003, LINE);
      heel.position.set(0, groundY + hh / 2, -0.022);
      leg.add(heel);
    }
    leg.scale.set(CHIBI.limb, 1, CHIBI.limb);
    body.add(leg);
    legs.push(leg);
  }

  // 黒猫をのせる左肩（見る側から右：+X）
  const catMount = new THREE.Object3D();
  catMount.position.set(0.24, 0.64, 0.05);
  root.add(catMount);

  const state = { blink: 0, nextBlink: 2.5, gait: 0, wave: 0, nextWave: 4 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.8, 0),
    catMount,
    update(dt, t, speed) {
      const br = Math.sin(t * 1.8) * 0.5 + 0.5;
      dress.scale.set(skirtBase.x * (1 + br * 0.006), skirtBase.y * (1 + br * 0.008), skirtBase.z * (1 + br * 0.006));
      head.rotation.z = Math.sin(t * 0.9) * 0.015;
      head.position.y = CHIBI.headY + Math.sin(t * 1.8 + 0.4) * 0.003;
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

// ------------------------------------------------------------------ ネットの定番の AI 娘（Claude・Codex・Gemini）
// 主人公と同じ作り：約 5.5 頭身、頭は HEAD_S 倍、髪は重なる面（マントル）、やわらかい手足。
// 3 人は同じ骨格で、服・髪・かざり・しっぽを design ごとに足す。

type AiDesign = "claude" | "codex" | "gemini" | "pi";

/** 点列 [r, y]（y の降順でも昇順でもよい）から、y の範囲だけ切り出した旋盤の輪郭。r は線形補間。 */
function bandProfile(pts: [number, number][], y0: number, y1: number, grow = 0, n = 7): [number, number][] {
  const sorted = [...pts].sort((a, b) => b[1] - a[1]);
  const rAt = (y: number): number => {
    for (let i = 0; i < sorted.length - 1; i++) {
      const [r0, ya] = sorted[i];
      const [r1, yb] = sorted[i + 1];
      if (y <= ya && y >= yb) return r0 + ((r1 - r0) * (ya - y)) / Math.max(1e-6, ya - yb);
    }
    return y > sorted[0][1] ? sorted[0][0] : sorted[sorted.length - 1][0];
  };
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const y = y0 + ((y1 - y0) * i) / n;
    out.push([rAt(y) + grow, y]);
  }
  return out;
}

/** 頂点ごとに (x,y,z,角度) → (x,y,z) の変形をかける。 */
function deformGeo(g: THREE.BufferGeometry, fn: (x: number, y: number, z: number, a: number) => [number, number, number]): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const [nx, ny, nz] = fn(x, y, z, Math.atan2(z, x));
    p.setXYZ(i, nx, ny, nz);
  }
  g.computeVertexNormals();
  return g;
}

/** 四芒星（4 本の光の星）。XY 面、+Z 向き。 */
function starGeo(r: number, depth: number, inner = 0.26): THREE.BufferGeometry {
  const sh = new THREE.Shape();
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 4;
    const rr = i % 2 === 0 ? r : r * inner;
    const x = Math.cos(a) * rr;
    const y = Math.sin(a) * rr;
    if (i === 0) sh.moveTo(x, y);
    else sh.lineTo(x, y);
  }
  sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: depth * 0.35, bevelSize: r * 0.03, bevelSegments: 1 });
  g.translate(0, 0, -depth / 2);
  return g;
}

/** 髪の色のグラデーション（根もと → 毛先）。 */
function hairGradTexture(bandY: number, stops: string[], streak = "rgba(90,50,56,0.18)", shine = "rgba(236,176,140,0.55)"): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 256;
  const g = c.getContext("2d")!;
  const base = g.createLinearGradient(0, 0, 0, 256);
  stops.forEach((s, i) => base.addColorStop(stops.length === 1 ? 0 : i / (stops.length - 1), s));
  g.fillStyle = base;
  g.fillRect(0, 0, 64, 256);
  const y = bandY * 256;
  const hl = g.createLinearGradient(0, y - 30, 0, y + 30);
  hl.addColorStop(0, "rgba(255,255,255,0)");
  hl.addColorStop(0.5, shine);
  hl.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = hl;
  g.fillRect(0, y - 30, 64, 60);
  g.strokeStyle = streak;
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

interface MantleOpts {
  half: number;
  yTop: number;
  yEnd: number;
  rx0: number;
  rx1: number;
  rz0: number;
  rz1: number;
  locks: number;
  phase: number;
  hem: number;
  wave: number;
}
/** 後ろ髪：頭のうしろから背中へ垂れる、すきまのない重なる房の面。 */
function hairMantle(mat: THREE.Material, o: MantleOpts): THREE.Mesh {
  const nu = 72;
  const nv = 26;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= nu; i++) {
    const sU = i / nu;
    const th = Math.PI + (sU - 0.5) * 2 * o.half;
    const yE = o.yEnd + o.hem * Math.sin(sU * Math.PI * 2 * o.locks + o.phase) - o.hem * 0.6 * Math.sin(sU * Math.PI * 2 * o.locks * 2.3 + o.phase * 2);
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      const k = Math.pow(v, 0.75);
      const wav = o.wave * (0.035 * Math.sin(th * o.locks * 1.5 + v * 6 + o.phase) * Math.min(1, v * 2.5) + 0.02 * Math.sin(th * o.locks * 3 - v * 9) * v);
      const rx = o.rx0 + (o.rx1 - o.rx0) * k + wav;
      const rz = o.rz0 + (o.rz1 - o.rz0) * k + wav;
      const y = o.yTop + (yE - o.yTop) * v;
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
  return toonMesh(g, mat, 0.008, LINE);
}

/** 関節の鎖でできたしっぽ。root の +Y 向きにのび、joints[i].rotation で曲げる。 */
function buildChainTail(o: { n: number; len: number; r0: number; r1: number; mat: (i: number) => THREE.Material; kind: "scale" | "fluff" }): { root: THREE.Group; joints: THREE.Group[] } {
  const root = new THREE.Group();
  const joints: THREE.Group[] = [];
  const seg = o.len / o.n;
  let parent: THREE.Object3D = root;
  for (let i = 0; i < o.n; i++) {
    const t0 = i / o.n;
    const t1 = (i + 1) / o.n;
    const ra = o.r0 + (o.r1 - o.r0) * Math.pow(t0, 0.8);
    const rb = o.r0 + (o.r1 - o.r0) * Math.pow(t1, 0.8);
    const j = new THREE.Group();
    j.position.y = i === 0 ? 0 : seg;
    let geo: THREE.BufferGeometry;
    if (o.kind === "scale") {
      // 重なるうろこの板：根もとが太く、少しだけ段になる
      geo = lathe([[0.0, 0.0], [ra * 0.78, 0.0], [ra * 1.04, seg * 0.22], [ra * 0.97, seg * 0.7], [rb * 0.92, seg * 1.02], [0.0, seg * 1.04]], 14);
    } else {
      const rm = (ra + rb) / 2;
      geo = sphere(rm * 1.1, 1, (seg * 0.66) / (rm * 1.1), 1, 14);
      geo.translate(0, seg * 0.5, 0);
    }
    j.add(toonMesh(geo, o.mat(i), 0.005, LINE));
    parent.add(j);
    joints.push(j);
    parent = j;
  }
  return { root, joints };
}

function buildAiGirl(look: HeroineLook): Character {
  const design = (look.design ?? "claude") as AiDesign;
  const isC = design === "claude";
  const isX = design === "codex";
  const isG = design === "gemini";
  const isP = design === "pi";
  const col = (v: string | undefined, d: string): string => v ?? d;

  const root = new THREE.Group();
  root.name = "Heroine";
  const chibi = true; // 4人とも主人公と同じちびの体
  root.scale.setScalar((look.scale ?? 1) * (chibi ? CHIBI.rootS : 1));
  const body = new THREE.Group();
  if (chibi) body.scale.set(CHIBI.bx, CHIBI.bs, CHIBI.bx);
  root.add(body);

  // ---- 色（heroines.json の look で上書きできる）
  const hairRoot = col(look.hair_color, isC ? "#b4561f" : isX ? "#dfe3ee" : isP ? "#c5ccdb" : "#4d86f0");
  const hairMid = col(look.hair_mid, isC ? "#c9692f" : isX ? "#eef0f8" : isP ? "#dde2ee" : "#8a5ce0");
  const hairTip = col(look.hair_tip, isC ? "#e08a45" : isX ? "#cfc6ee" : isP ? "#b9c0d2" : "#ff8fc8");
  const dressC = col(look.dress_color, isC ? "#f4ecdc" : isX ? "#ffffff" : isP ? "#1e1e26" : "#7b5ce6");
  const accent = col(look.accent_color, isC ? "#e07a3a" : isX ? "#b9a6ee" : isP ? "#f08a24" : "#ffe27a");
  const ribbonC = col(look.ribbon_color, isC ? "#26232e" : isX ? "#b9a6ee" : "#4a7fe8");
  const shoeC = col(look.shoe_color, isC ? "#4a2e26" : isX ? "#f2f0fa" : isP ? "#f6f6f6" : "#6a58d8");
  const eyeA = col(look.eye_color, isC ? "#b8631c" : isX ? "#8c78c8" : isP ? "#ee8a22" : "#e0508f");
  const eyeB = col(look.eye_color2, isG ? "#e0a010" : eyeA);

  const skin = toon({ color: SKIN, rim: "#ffc6d8", rimStrength: 0.35 });
  const mk = (c: string, emissive = "#4a4646", rim = "#e8ecff"): THREE.MeshToonMaterial => toon({ color: c, rim, rimStrength: 0.4, emissive, side: THREE.DoubleSide });
  const dressMat = mk(dressC, isG ? "#2a2250" : isP ? "#3c3c48" : isX ? "#9a98ac" : isC ? "#7a7360" : "#5e584c");
  const whiteMat = mk("#ffffff", "#6a6666");
  const laceMat = toon({ color: "#f6f2ff", rim: "#ffffff", rimStrength: 0.3, emissive: "#363440", side: THREE.DoubleSide });
  const accentMat = mk(accent, isG ? "#a07a10" : "#331a0c", "#fff0d8");
  const ribbonMat = mk(ribbonC, isC ? "#16131c" : "#1a1a40", "#cfc8e8");

  // ---------------------------------------------------------------- 頭（ローカル：半径 0.3、HEAD_S 倍で載せる）
  const head = new THREE.Group();
  head.scale.setScalar(chibi ? CHIBI.headS : HEAD_S);
  head.position.set(0, chibi ? CHIBI.headY : 1.385, 0.005);
  (chibi ? root : body).add(head);
  const R = 0.3;
  const E: Ell = { r: R, sx: 1.04, sy: 0.95, sz: 0.98 };
  const newFace = currentHFace() === 1;
  const FLAT = 0.3;
  const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const chin = (v: THREE.Vector3): THREE.Vector3 => {
    const k = Math.min(1, Math.max(0, -v.y / (R * 0.95)));
    if (!newFace) {
      const f0 = (1 - 0.2 * Math.pow(k, 1.45)) * (1 + 0.045 * Math.sin(Math.PI * k));
      v.x *= f0;
      v.z *= f0;
      return v;
    }
    // 主人公と同じ：丸いあご、平らな横顔、下端を少し平らに（k=0 で傾きを持たない）
    const f = (1 - 0.04 * Math.pow(k, 2.6)) * (1 + 0.09 * Math.sin(Math.PI * Math.pow(k, 1.4)));
    const s = v.y / R;
    const fl = v.z > 0 ? 1 + FLAT * s * s * (1 - smooth(0.55, 0.85, Math.abs(s))) * (s > 0 ? 0.5 : 1) * Math.min(1, v.z / (R * 0.5)) : 1;
    v.x *= f;
    v.z *= f * fl;
    if (k > 0.75) v.y *= 1 - 0.1 * Math.pow((k - 0.75) / 0.25, 2);
    return v;
  };
  const hP: PFn = (lon, lat, k = 1) => chin(ellP(E, lon, lat, k));
  const chinGeo = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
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
  head.add(toonMesh(chinGeo(sphere(R, E.sx, E.sy, E.sz, 56)), skin, 0.009, LINE));
  const oldOpts: FaceOpts = isC
    ? { irisL: [eyeA, "#f6c070"], low: "#ffe6bc", pupil: "#3a1c08", mouth: "calm", brow: "#8a4a2a", eyeH: 168, eyeW: 140, tilt: 0.03, blush: 0.55 }
    : isX
      ? { irisL: [eyeA, "#e6dcff"], low: "#f4eeff", pupil: "#3a2f5c", mouth: "calm", brow: "#9a98b4", eyeH: 160, eyeW: 140, tilt: -0.09, blush: 0.45 }
      : isP
        ? { irisL: [eyeA, "#ffd28a"], low: "#fff0cc", pupil: "#3a1c08", mouth: "smile", brow: "#8a8d9c", eyeH: 160, eyeW: 138, tilt: -0.03, blush: 0.4 }
        : { irisL: [eyeA, "#ffc2dc"], irisR: [eyeB, "#fff0a0"], low: "#fff4d8", pupil: "#3a1040", slit: true, mouth: "cat", brow: "#7a60c0", eyeH: 190, eyeW: 154, tilt: 0.05, blush: 0.85 };
  // 新しい顔：主人公の案D（横長 w172/h124、間隔 288）に目の形をそろえ、色・瞳・口・ほお紅・眉の色は各自のまま。傾きは性格の範囲で主人公（0.12）へ寄せる
  const faceOpts: FaceOpts = newFace
    ? { ...oldOpts, soft: true, eyeW: isG ? 182 : 172, eyeH: isG ? 136 : 124, gap: isG ? 296 : 288, tilt: isC ? 0.1 : isX ? 0.0 : isP ? 0.06 : 0.04 }
    : oldOpts;
  const faceOpen = paintFace(false, "s", faceOpts);
  const faceShut = paintFace(true, "s", faceOpts);
  const patchGeo = new THREE.SphereGeometry(R * 1.003, 48, 28, Math.PI / 2 - 0.86, 1.72, 1.0, 1.22);
  patchGeo.scale(E.sx, E.sy, E.sz);
  chinGeo(patchGeo);
  const faceMat = new THREE.MeshToonMaterial({ map: faceOpen, gradientMap: CHAR_GRADIENT, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const facePatch = new THREE.Mesh(patchGeo, faceMat);
  facePatch.receiveShadow = true;
  head.add(facePatch);
  if (newFace) {
    // 主人公と同じ小さな鼻筋（リムライトなし）
    const noseMat = toon({ color: "#f8e4d8", rim: null });
    const nose = new THREE.Mesh(sphere(0.016, 0.6, 0.7, 1.35, 14), noseMat);
    nose.position.copy(hP(0, -0.39, 1.0)).add(new THREE.Vector3(0, 0, -0.008));
    nose.rotation.x = 0.35;
    head.add(nose);
  }
  for (const sx of [-1, 1]) {
    const ear = toonMesh(sphere(0.045, 0.6, 1, 0.9, 16), skin);
    ear.position.set(sx * R * 1.02, -0.02, 0);
    head.add(ear);
  }

  // ---- 髪
  const shineC = isX || isP ? "rgba(255,255,255,0.7)" : isG ? "rgba(255,230,255,0.5)" : "rgba(255,200,150,0.55)";
  const streakC = isX || isP ? "rgba(120,120,160,0.16)" : isG ? "rgba(60,40,120,0.2)" : "rgba(110,40,20,0.07)";
  const rimH = isX || isP ? "#e8e4ff" : isG ? "#ffd0f0" : "#ffd7b4";
  const mkHair = (stops: string[], band: number, dbl = true): THREE.MeshToonMaterial => {
    const m = toon({ color: "#ffffff", map: hairGradTexture(band, stops, streakC, shineC), rim: rimH, rimStrength: 0.5 });
    if (dbl) m.side = THREE.DoubleSide;
    return m;
  };
  const hairMat = mkHair([hairRoot, hairMid], 0.3);
  const capMat = mkHair([hairRoot, hairRoot, hairMid], 0.2, false);
  const out = (p: THREE.Vector3): THREE.Vector3 => p.clone().sub(new THREE.Vector3(0, -0.02, 0));
  const back = toonMesh(new THREE.SphereGeometry(R * 1.1, 48, 32, Math.PI / 2 + 0.9, Math.PI * 2 - 1.8, 0, 1.9).scale(1.04, 1.0, 1.04), capMat.clone(), 0.009, LINE);
  (back.material as THREE.Material).side = THREE.DoubleSide;
  back.position.set(0, 0.015, -0.01);
  head.add(back);
  const topGeo = new THREE.SphereGeometry(R * 1.09, newFace ? 72 : 48, 20, 0, Math.PI * 2, 0, 1.35);
  // 新しい顔：キャップの前端をぎざぎざに持ち上げて、おでこの一直線をなくす（主人公と同じ処理）
  if (newFace) jaggedCapEdge(topGeo, 1.35, 0.4);
  const top = toonMesh(topGeo.scale(1.04, 0.98, 1.0), capMat, 0.009, LINE);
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
  let strandOverride: THREE.Material | null = null;
  const addStrand = (pts: THREE.Vector3[], W: number, thick: number, blunt = 0, parent: THREE.Object3D = head, outward: (p: THREE.Vector3) => THREE.Vector3 = out): THREE.Mesh => {
    const m = toonMesh(blade(pts, outward, strandWidth(W, blunt), (t) => thick * (1 - 0.4 * t)), strandOverride ?? hairMat, 0.006, LINE);
    parent.add(m);
    return m;
  };
  // 前髪
  if (isC) {
    // 姫カットふうに、ひたいをそろえたぱっつん前髪
    // ふんわり：先のとがった厚みのある毛束をかさねる
    if (!newFace) {
      for (const [lon, endLat, W] of [[-0.8, 0.16, 0.1], [-0.55, 0.3, 0.11], [-0.3, 0.36, 0.11], [-0.08, 0.3, 0.1], [0.12, 0.34, 0.1], [0.34, 0.38, 0.11], [0.58, 0.3, 0.11], [0.82, 0.16, 0.1]]) addStrand(strand(lon * 0.8, 1.05, lon * 1.06, endLat, 1.082, 1.105, 0.014), W, 0.05, 0);
    } else {
      // 主人公と同じ中分けのシースルー：毛先は少しそろえつつ、長さを毛束ごとにずらして一直線を避ける
      const half: [number, number, number, number, number, number][] = [
        [0.03, 0.1, 0.34, 0.07, 0.04, 1.1],
        [0.12, 0.24, 0.26, 0.1, 0.05, 1.105],
        [0.3, 0.4, 0.31, 0.045, 0.04, 1.1],
        [0.38, 0.55, 0.27, 0.1, 0.05, 1.105],
        [0.64, 0.84, 0.15, 0.1, 0.05, 1.105],
        [0.88, 1.08, 0.02, 0.09, 0.045, 1.11],
      ];
      const list: [number, number, number, number, number, number][] = [];
      for (const [l0, l1, e, W, t, k] of half) {
        list.push([-l0, -l1, e, W, t, k]);
        list.push([l0 * 1.02, l1 * 1.03, e - 0.03 * Math.sin(l0 * 9), W * 0.96, t, k]);
      }
      list.push([-0.13, -0.3, 0.38, 0.09, 0.04, 1.085], [0.13, 0.3, 0.36, 0.09, 0.04, 1.085], [-0.5, -0.7, 0.34, 0.09, 0.04, 1.085], [0.5, 0.72, 0.32, 0.09, 0.04, 1.085]);
      for (const [l0, l1, e, W, t, k] of list) addStrand(strand(l0 * 0.9, 1.05, l1, e, k - 0.02, k, 0.014), W, t, 0.1);
    }
    for (const s of [-1, 1]) addStrand(strand(s * 1.0, 1.0, s * 1.16, -0.18, 1.085, 1.11, 0.012), 0.085, 0.045, 0);
  } else {
    // 中央をすこし分けて左右へ流す前髪（Codex は右へ多め、Gemini はふんわり長め）
    for (const s of [-1, 1]) {
      const a = isG
        ? [[0.06, 0.34, 0.46, 0.08], [0.3, 0.58, 0.34, 0.09], [0.56, 0.9, 0.18, 0.09], [0.9, 1.16, -0.1, 0.08]]
        : [[0.06, 0.32, 0.5, 0.075], [0.3, 0.56, 0.38, 0.085], [0.56, 0.86, 0.22, 0.085], [0.86, 1.1, -0.05, 0.075]];
      for (const [l0, l1, lat, W] of a) addStrand(strand(s * l0 + (isX ? 0.1 : 0), 1.0, s * l1 + (isX ? 0.1 : 0), lat + (s > 0 ? -0.03 : 0), 1.082, 1.1, 0.012), W, 0.016, 0);
    }
  }
  // 顔まわりの髪（耳のうしろから肩の前へ）
  const sideLock = (s: number, lon0: number, j: number, endY: number, W: number): void => {
    const pts = strand(s * lon0, 0.85, s * (lon0 + 0.12), -0.55, 1.09, 1.13, 0.014, 9);
    const base = pts[pts.length - 1];
    const steps = 8;
    const sw = isP ? 0.012 : isC ? 0.02 : 0.05;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push(new THREE.Vector3(s * (Math.abs(base.x) + 0.02 + sw * Math.sin(t * 5.2 + j * 1.4)), base.y + (endY - base.y) * t, 0.13 + 0.1 * t + 0.02 * j));
    }
    addStrand(pts, W * (isC ? 0.9 : 1), isC ? 0.05 : 0.02, isC ? 0.4 : 0.25, head, () => new THREE.Vector3(s * 0.3, 0.05, 1));
  };
  const orangeHair = isP ? mkHair(["#f08a24", "#f6a850"], 0.3) : null;
  for (const s of [-1, 1]) {
    if (isP) {
      // ボブの顔まわり：こめかみから頬の横へまっすぐ落ちる毛束
      addStrand(strand(s * 1.05, 0.75, s * 1.12, -0.5, 1.09, 1.12, 0.014, 10), 0.1, 0.02, 0.3);
      if (s > 0) {
        strandOverride = orangeHair;
        addStrand(strand(0.98, 0.7, 1.02, -0.52, 1.125, 1.145, 0.012, 10), 0.05, 0.02, 0.3);
        strandOverride = null;
      }
      continue;
    }
    sideLock(s, 1.28, 0, isC ? -0.66 : -0.7, 0.085);
    sideLock(s, 1.5, 1, isC ? -0.52 : -0.56, 0.095);
    sideLock(s, 1.7, 2, isC ? -0.76 : isG ? -0.7 : -0.76, 0.08);
  }
  // 後ろ髪
  const backHair = new THREE.Group();
  head.add(backHair);
  const mantleMat = (() => {
    const tex = hairGradTexture(0.3, isG ? [hairRoot, hairRoot, hairMid, hairTip] : isC ? [hairRoot, hairMid, hairTip] : [hairRoot, hairMid, hairMid, hairTip], streakC, shineC);
    tex.repeat.set(3, 1);
    const m = toon({ color: "#ffffff", map: tex, rim: rimH, rimStrength: 0.5 });
    m.side = THREE.DoubleSide;
    return m;
  })();
  const len = isP ? -0.44 : isC ? -0.7 : isX ? -0.74 : -0.7;
  backHair.add(hairMantle(mantleMat, { half: 2.05, yTop: 0.12, yEnd: len, rx0: 0.34, rx1: isP ? 0.4 : 0.5, rz0: 0.34, rz1: isP ? 0.38 : 0.44, locks: 3, phase: 0.3, hem: isP ? 0.02 : isC ? 0.025 : 0.07, wave: isP ? 0.3 : isC ? 0.25 : isX ? 0.6 : 1.1 }));
  backHair.add(hairMantle(mantleMat, { half: 1.45, yTop: 0.1, yEnd: len + 0.14, rx0: 0.35, rx1: isP ? 0.41 : 0.47, rz0: 0.36, rz1: isP ? 0.4 : 0.48, locks: 4, phase: 1.7, hem: isP ? 0.02 : isC ? 0.02 : 0.06, wave: isP ? 0.3 : isC ? 0.25 : isX ? 0.6 : 1.1 }));

  // ---- 頭のかざり
  const earMats: THREE.Material[] = [];
  const ears: THREE.Group[] = [];
  if (isG) {
    const outer = toon({ color: "#6a62e0", rim: "#d8c8ff", rimStrength: 0.45, emissive: "#1c1650" });
    const inner = toon({ color: "#ff9ec8", rim: "#ffe0f0", rimStrength: 0.3, emissive: "#552040" });
    earMats.push(outer, inner);
    for (const s of [-1, 1]) {
      const ear = new THREE.Group();
      ear.position.set(s * 0.17, 0.27, 0.0);
      ear.rotation.set(0, 0, -s * 0.3);
      const o = toonMesh(new THREE.ConeGeometry(0.1, 0.24, 4).scale(1, 1, 0.55), outer, 0.008, LINE);
      o.position.y = 0.1;
      o.rotation.y = Math.PI / 4;
      ear.add(o);
      const i = new THREE.Mesh(new THREE.ConeGeometry(0.066, 0.17, 4).scale(1, 1, 0.5), inner);
      i.position.set(0, 0.085, 0.03);
      i.rotation.y = Math.PI / 4;
      ear.add(i);
      head.add(ear);
      ears.push(ear);
    }
    // 髪の四芒星のかざり（左右）
    const starMat = mk("#ffe27a", "#b08a18", "#fff6c8");
    for (const [s, lat, r] of [[1, 0.2, 0.075], [1, -0.04, 0.045]] as [number, number, number][]) {
      const st = toonMesh(starGeo(r, 0.03), starMat, 0.004, LINE);
      const p = hP(s * 1.0, lat, 1.13);
      st.position.copy(p);
      st.rotation.y = s * 1.0;
      st.rotation.z = 0.25;
      head.add(st);
    }
  }
  if (isX) {
    // 節のある一対の角：頭のてっぺんの脇から、外へ・うしろへ反って伸びる
    const hornMat = toon({ color: "#f4f0fb", rim: "#e0d6ff", rimStrength: 0.5, emissive: "#58546a" });
    const tipMat = toon({ color: "#c9b6f4", rim: "#ffffff", rimStrength: 0.4, emissive: "#3a2f66" });
    for (const s of [-1, 1]) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.15, 0.24, 0.05),
        new THREE.Vector3(s * 0.2, 0.34, 0.03),
        new THREE.Vector3(s * 0.27, 0.43, -0.03),
        new THREE.Vector3(s * 0.31, 0.5, -0.12),
        new THREE.Vector3(s * 0.31, 0.54, -0.22),
      ]);
      const pts = curve.getPoints(6);
      const n = pts.length - 1;
      for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const d = b.clone().sub(a);
        const l = d.length();
        const rb = 0.052 * (1 - (i / n) * 0.78);
        const rt = 0.052 * (1 - ((i + 1) / n) * 0.78) * 0.86;
        const seg = toonMesh(new THREE.CylinderGeometry(rt, rb, l * 1.12, 10), i >= n - 2 ? tipMat : hornMat, 0.005, LINE);
        seg.position.copy(a.clone().add(b).multiplyScalar(0.5));
        seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
        head.add(seg);
      }
    }
  }
  if (isP) {
    // π の形のオレンジのヘアピン（左のこめかみの上）
    const piMat = mk("#f08a24", "#8a3c08", "#ffd8a8");
    const pin = new THREE.Group();
    const bar = toonMesh(roundedBoxGeo2(0.2, 0.04, 0.035, 0.012), piMat, 0.004, LINE);
    bar.position.set(0, 0.075, 0);
    pin.add(bar);
    const legL = toonMesh(roundedBoxGeo2(0.04, 0.13, 0.035, 0.012), piMat, 0.004, LINE);
    legL.position.set(-0.05, 0.0, 0);
    pin.add(legL);
    const legR = toonMesh(roundedBoxGeo2(0.04, 0.13, 0.035, 0.012), piMat, 0.004, LINE);
    legR.position.set(0.05, 0.0, 0);
    pin.add(legR);
    const kick = toonMesh(roundedBoxGeo2(0.05, 0.034, 0.035, 0.01), piMat, 0.004, LINE);
    kick.position.set(0.072, -0.058, 0);
    pin.add(kick);
    pin.position.copy(hP(-0.85, 0.3, 1.2));
    pin.rotation.set(0, -0.7, 0.12);
    head.add(pin);
  }
  if (isC) {
    // Claude のロゴのような放射状の花（サンバースト）。右の耳の上
    const burstMat = mk("#d97757", "#40200f", "#ffd0b4");
    const burst = new THREE.Group();
    const spikes = 12;
    for (let i = 0; i < spikes; i++) {
      const lenS = i % 2 === 0 ? 0.13 : 0.092;
      const sp = toonMesh(sphere(0.02, 1, lenS / 0.02 / 2, 0.55, 10), burstMat, 0.003, LINE);
      sp.position.set(0, lenS / 2, 0);
      const pivot = new THREE.Group();
      pivot.add(sp);
      pivot.rotation.z = (i / spikes) * Math.PI * 2;
      burst.add(pivot);
    }
    const centre = toonMesh(sphere(0.03, 1, 1, 0.8, 14), mk("#f6d28a", "#7a5a18", "#fff0c8"), 0.004, LINE);
    burst.add(centre);
    const p = hP(1.0, 0.22, 1.14);
    burst.position.copy(p);
    burst.rotation.set(0, 1.0, -0.2);
    head.add(burst);
  }

  // ---------------------------------------------------------------- 首・胴・服
  const neck = makeNeck(LINE);
  body.add(neck);

  // 身ごろ → 腰 → スカートのなめらかな輪郭（上から下へ）。スカートのすそ丈だけ design ごとに変える
  const hemY = isP ? 0.8 : isC ? 0.4 : isX ? 0.47 : 0.7;
  const hemR = isP ? 0.155 : isC ? 0.33 : isX ? 0.27 : 0.2;
  const skirtMid: [number, number][] = isP ? [[0.112, 0.9], [0.138, 0.9 - 0.02], [0.15, 0.84]] : isG ? [[0.09, 0.9], [0.125, 0.84], [0.16, 0.76], [hemR, hemY]] : [[0.1, 0.9], [0.15, 0.82], [0.215, 0.7], [0.27, 0.6], [hemR, hemY]];
  const dressPts: [number, number][] = isP ? [[0.0, 1.17], [0.07, 1.165], [0.118, 1.13], [0.124, 1.07], [0.126, 1.0], [0.13, 0.95], ...skirtMid] : [[0.0, 1.17], [0.07, 1.165], [0.105, 1.13], [0.108, 1.07], [0.098, 1.0], [0.085, 0.95], [0.082, 0.93], ...skirtMid];
  const dressGeo = deformGeo(lathe(smoothProfile(dressPts, 60), 72), (x, y, z, a) => {
    const flat = 0.74 + 0.26 * THREE.MathUtils.smoothstep(0.96 - y, 0, 0.14);
    const k = THREE.MathUtils.smoothstep(hemY + 0.3 - y, 0, 0.3);
    const wv = isP ? 0 : 1;
    const f = 1 + 0.03 * wv * k * Math.sin(a * 9);
    return [x * f, y + 0.008 * wv * k * Math.sin(a * 9 + 1), z * f * flat];
  });
  // Gemini：白いブラウスは腰まで、そこから下は青いスカートだけ
  const dress = toonMesh(dressGeo, isG ? whiteMat : dressMat, 0.008, LINE);
  body.add(dress);
  const flatAt = (y: number): number => 0.74 + 0.26 * THREE.MathUtils.smoothstep(0.96 - y, 0, 0.14);
  const tierGeo = (pts: [number, number][], seg: number, hemAmp: number, n: number, phase = 0): THREE.BufferGeometry =>
    deformGeo(lathe(smoothProfile(pts, 40), seg), (x, y, z, a) => {
      const fl = flatAt(y);
      const k = THREE.MathUtils.smoothstep(pts[pts.length - 1][1] + 0.12 - y, 0, 0.12);
      return [x * (1 + 0.02 * k * Math.sin(a * n + phase)), y + hemAmp * k * Math.sin(a * n + phase), z * (1 + 0.02 * k * Math.sin(a * n + phase)) * fl];
    });
  const bodiceBlack = mk(isC ? "#26232e" : isX ? "#ffffff" : "#7b5ce6", isC ? "#16131c" : isX ? "#6a6666" : "#241a60", "#cfc8e8");
  const trimMat = isC ? accentMat : isX ? mk("#c9b6f4", "#2a2058", "#ffffff") : mk("#ffffff", "#6a6666");

  if (isC) {
    // 黒い胴着（ボディス）：オレンジの縁取り。上と下のふちに細い帯
    const bp: [number, number][] = [[0.07, 1.145], [0.11, 1.125], [0.115, 1.08], [0.108, 1.02], [0.094, 0.96], [0.09, 0.925], [0.105, 0.895]];
    const flatDress = (g: THREE.BufferGeometry): THREE.BufferGeometry => deformGeo(g, (x, y, z) => [x, y, z * flatAt(y)]);
    body.add(toonMesh(flatDress(lathe(bandProfile(bp, 0.9, 1.12, 0.004, 9), 56)), bodiceBlack, 0.006, LINE));
    body.add(toonMesh(flatDress(lathe(bandProfile(bp, 1.118, 1.146, 0.008, 3), 56)), trimMat, 0.004, LINE));
    body.add(toonMesh(flatDress(lathe(bandProfile(bp, 0.89, 0.915, 0.008, 3), 56)), trimMat, 0.004, LINE));
    // 前のひもとボタン
    for (let i = 0; i < 4; i++) {
      const bt = toonMesh(sphere(0.009, 1, 1, 0.8, 8), mk("#f6d28a", "#7a5a18", "#fff0c8"), 0.002, LINE);
      bt.position.set(0, 1.09 - i * 0.05, 0.1 + 0.004);
      body.add(bt);
    }
    // 重ねたスカート：すそがつんと波うつオーバースカート＋オレンジの縁
    const over: [number, number][] = [[0.1, 0.93], [0.16, 0.86], [0.235, 0.74], [0.295, 0.64], [0.31, 0.58]];
    body.add(toonMesh(tierGeo(over, 72, 0.018, 8), mk("#fbf4e6", "#5e584c", "#fff3e0"), 0.007, LINE));
    body.add(toonMesh(tierGeo([[0.296, 0.625], [0.312, 0.58], [0.316, 0.565]], 72, 0.018, 8), trimMat, 0.004, LINE));
    // すその下のレース
    body.add(toonMesh(tierGeo([[0.325, 0.43], [0.345, 0.4], [0.35, 0.385]], 80, 0.012, 14), laceMat, 0.005, LINE));
  } else if (isX) {
    // 白い上品なドレス：薄紫の帯と銀のふち、うすい紫のペチコート
    body.add(toonMesh(tierGeo([[0.285, 0.5], [0.3, 0.45], [0.315, 0.42]], 80, 0.012, 12), mk("#cfc2f4", "#2a2058", "#ffffff"), 0.005, LINE));
    body.add(toonMesh(tierGeo([[0.285, 0.51], [0.292, 0.485]], 80, 0.012, 12), mk("#c8ccdc", "#3a3a48", "#ffffff"), 0.004, LINE));
    const sash = toonMesh(lathe(bandProfile(dressPts, 0.9, 0.975, 0.006, 4), 56), trimMat, 0.005, LINE);
    sash.scale.z = 0.86;
    body.add(sash);
    const silver = mk("#d9dde8", "#3a3a48", "#ffffff");
    const col2 = toonMesh(lathe(smoothProfile([[0.058, 1.2], [0.072, 1.17], [0.078, 1.14]], 8), 40), whiteMat, 0.005, LINE);
    col2.scale.z = 0.9;
    body.add(col2);
    const colTrim = toonMesh(lathe([[0.056, 1.2], [0.058, 1.208]], 4), silver, 0.004, LINE);
    colTrim.scale.z = 0.9;
    body.add(colTrim);
    // 結び目の紋章（銀のトーラスノット）
    const knot = toonMesh(new THREE.TorusKnotGeometry(0.03, 0.0085, 72, 8, 2, 3), silver, 0.003, LINE);
    knot.position.set(0, 1.07, 0.112);
    knot.scale.set(1, 1, 0.5);
    body.add(knot);
    const knot2 = toonMesh(new THREE.TorusKnotGeometry(0.02, 0.006, 56, 6, 2, 3), accentMat, 0.003, LINE);
    knot2.position.set(0, 0.935, 0.088);
    knot2.scale.set(1, 1, 0.5);
    body.add(knot2);
  } else if (isG) {
    // Gemini：紫のジャンパーのみごろ → 青いフレアのミニスカート → 白いペチコートのフリル
    const bp: [number, number][] = [[0.08, 1.1], [0.112, 1.09], [0.114, 1.06], [0.106, 1.0], [0.092, 0.95], [0.09, 0.925], [0.105, 0.895]];
    const flatDress = (g: THREE.BufferGeometry): THREE.BufferGeometry => deformGeo(g, (x, y, z) => [x, y, z * flatAt(y)]);
    body.add(toonMesh(flatDress(lathe(bandProfile(bp, 0.9, 1.085, 0.005, 8), 56)), bodiceBlack, 0.006, LINE));
    body.add(toonMesh(flatDress(lathe(bandProfile(bp, 1.083, 1.103, 0.009, 3), 56)), trimMat, 0.004, LINE));
    const skirtBlue = mk("#4a7fe8", "#142060", "#cfe0ff");
    body.add(toonMesh(tierGeo([[0.1, 0.93], [0.15, 0.85], [0.215, 0.76], [0.255, 0.68]], 72, 0.02, 9, 0.4), skirtBlue, 0.007, LINE));
    body.add(toonMesh(tierGeo([[0.25, 0.7], [0.262, 0.672], [0.262, 0.655]], 72, 0.02, 9, 0.4), mk("#7b5ce6", "#241a60", "#cfc8e8"), 0.004, LINE));
    body.add(toonMesh(tierGeo([[0.245, 0.69], [0.285, 0.66], [0.295, 0.62]], 80, 0.014, 16), laceMat, 0.005, LINE));
  } else {
    // π娘：黒いオーバーサイズのジャケット（オレンジのライン）＋白いタートルネック＋黒いプリーツスカート＋ベルトのチャーム
    const orange = mk("#f08a24", "#8a3c08", "#ffd8a8");
    const flatDress = (g: THREE.BufferGeometry): THREE.BufferGeometry => deformGeo(g, (x, y, z) => [x, y, z * flatAt(y)]);
    // ジャケットのすそと、ひだのスカート
    body.add(toonMesh(flatDress(lathe(bandProfile(dressPts, 0.8, 0.832, 0.005, 3), 56)), orange, 0.004, LINE));
    const skirtGeo = deformGeo(lathe(smoothProfile([[0.12, 0.84], [0.17, 0.76], [0.2, 0.64], [0.21, 0.57]], 30), 96), (x, y, z, a) => {
      const k = THREE.MathUtils.smoothstep(0.84 - y, 0, 0.2);
      const f = 1 + 0.07 * k * Math.sin(a * 24);
      return [x * f, y, z * f * flatAt(y)];
    });
    body.add(toonMesh(skirtGeo, mk("#26262f", "#34343e", "#c8c8e0"), 0.006, LINE));
    body.add(toonMesh(deformGeo(lathe([[0.2, 0.585], [0.211, 0.57]], 4).scale(1, 1, 1), (x, y, z) => [x, y, z * flatAt(y)]), orange, 0.004, LINE));
    // 中の白いシャツ（前の三角）とオレンジのジッパーライン
    const shirt = toonMesh(roundedBoxGeo2(0.075, 0.2, 0.02, 0.008), whiteMat, 0.004, LINE);
    shirt.position.set(0, 1.04, 0.084);
    body.add(shirt);
    for (const sx of [-1, 1]) {
      const line = toonMesh(new THREE.BoxGeometry(0.012, 0.3, 0.012), orange, 0.002, LINE);
      line.position.set(sx * 0.052, 0.99, 0.092);
      line.rotation.z = sx * -0.03;
      body.add(line);
    }
    // 白いタートルネック
    const turtle = toonMesh(new THREE.CylinderGeometry(0.044, 0.05, 0.075, 20, 1, true), whiteMat, 0.004, LINE);
    turtle.position.set(0, 1.2, 0);
    body.add(turtle);
    const jColl = toonMesh(lathe(smoothProfile([[0.06, 1.17], [0.12, 1.165], [0.14, 1.14], [0.146, 1.12]], 10), 48), dressMat, 0.005, LINE);
    jColl.scale.z = 0.8;
    body.add(jColl);
    // ベルト＋チャーム（本・鉛筆・メモ・>_）
    const belt = toonMesh(flatDress(lathe(bandProfile(dressPts, 0.885, 0.915, 0.007, 3), 56)), mk("#2a2a30", "#2a2a30", "#9a9ab0"), 0.004, LINE);
    body.add(belt);
    const buckle = toonMesh(roundedBoxGeo2(0.034, 0.03, 0.012, 0.005), orange, 0.003, LINE);
    buckle.position.set(0, 0.9, 0.131 * 0.97);
    body.add(buckle);
    const charms = new THREE.Group();
    charms.position.set(0.118, 0.9, 0.09);
    charms.rotation.y = 0.9;
    const chain = (x: number, l: number): void => {
      const c = toonMesh(new THREE.CylinderGeometry(0.0025, 0.0025, l, 5), mk("#d8d8e0", "#3a3a40", "#fff"), 0.001, LINE);
      c.position.set(x, -l / 2, 0);
      charms.add(c);
    };
    chain(-0.036, 0.03);
    chain(-0.012, 0.045);
    chain(0.012, 0.03);
    chain(0.036, 0.05);
    const cBook = toonMesh(roundedBoxGeo2(0.026, 0.032, 0.01, 0.003), mk("#8c4a2a", "#2a140a", "#ffd0b0"), 0.002, LINE);
    cBook.position.set(-0.036, -0.045, 0);
    charms.add(cBook);
    const cPen = toonMesh(new THREE.CylinderGeometry(0.006, 0.006, 0.05, 6), mk("#f6d04a", "#6a5010", "#fff0a0"), 0.002, LINE);
    cPen.position.set(-0.012, -0.07, 0);
    cPen.rotation.z = 0.12;
    charms.add(cPen);
    const cTip = toonMesh(new THREE.ConeGeometry(0.006, 0.014, 6), mk("#f2a0b0", "#6a3040", "#fff"), 0.001, LINE);
    cTip.position.set(-0.0045, -0.102, 0);
    cTip.rotation.z = 0.12 + Math.PI;
    charms.add(cTip);
    const cMemo = toonMesh(roundedBoxGeo2(0.028, 0.034, 0.008, 0.002), mk("#fffbe0", "#6a6650", "#fff"), 0.002, LINE);
    cMemo.position.set(0.012, -0.047, 0);
    charms.add(cMemo);
    const cTerm = toonMesh(roundedBoxGeo2(0.03, 0.028, 0.01, 0.004), mk("#22222a", "#222228", "#9a9ab0"), 0.002, LINE);
    cTerm.position.set(0.036, -0.064, 0);
    charms.add(cTerm);
    const cTermMark = toonMesh(new THREE.BoxGeometry(0.014, 0.004, 0.002), orange, 0.0005, LINE);
    cTermMark.position.set(0.036, -0.064, 0.006);
    charms.add(cTermMark);
    body.add(charms);
  }
  // 丸い襟（Claude・Gemini）とリボン
  if (!isX && !isP) {
    const collar = toonMesh(lathe(smoothProfile([[0.055, 1.19], [0.11, 1.182], [0.138, 1.155], [0.142, 1.13]], 10), 48), isC ? dressMat : whiteMat, 0.005, LINE);
    collar.scale.z = 0.88;
    body.add(collar);
    const cfGeo = deformGeo(lathe(smoothProfile([[0.135, 1.158], [0.152, 1.145], [0.156, 1.12], [0.14, 1.108]], 10), 64), (x, y, z, a) => {
      const k = THREE.MathUtils.smoothstep(1.158 - y, 0.0, 0.05);
      const f = 1 + 0.012 * k * Math.sin(a * 26);
      return [x * f, y + 0.006 * k * Math.sin(a * 26), z * f];
    });
    const cf = toonMesh(cfGeo, laceMat, 0.005, LINE);
    cf.scale.z = 0.88;
    body.add(cf);
  }
  // ちょうちょ結びのリボン（Claude は黒、Codex は薄紫、Gemini は青）
  const tie = (y: number, z: number, mat: THREE.Material, s = 1): void => {
    const knotB = toonMesh(sphere(0.014 * s, 1, 1, 0.8, 10), mat, 0.003, LINE);
    knotB.position.set(0, y, z);
    body.add(knotB);
    for (const sx of [-1, 1]) {
      const lp = toonMesh(sphere(0.026 * s, 1.3, 0.7, 0.35, 12), mat, 0.003, LINE);
      lp.position.set(sx * 0.027 * s, y + 0.004, z - 0.002);
      lp.rotation.z = sx * -0.35;
      body.add(lp);
      const tl = toonMesh(lathe([[0, 0], [0.006 * s, 0.01], [0.008 * s, 0.085 * s], [0.004 * s, 0.13 * s], [0, 0.135 * s]], 8), mat, 0.003, LINE);
      tl.scale.z = 0.3;
      tl.position.set(sx * 0.01, y - 0.01, z - 0.004);
      tl.rotation.set(0.1, 0, Math.PI + sx * 0.12);
      body.add(tl);
    }
  };
  if (isC) tie(1.112, 0.108, ribbonMat);
  if (isG) {
    tie(1.108, 0.108, mk("#4a7fe8", "#142060", "#cfe0ff"), 1.1);
    // 星のチョーカー
    const choker = toonMesh(new THREE.TorusGeometry(0.037, 0.006, 6, 24).rotateX(Math.PI / 2), mk("#4a7fe8", "#142060", "#cfe0ff"), 0.002, LINE);
    choker.position.set(0, 1.188, 0);
    body.add(choker);
    const pend = toonMesh(starGeo(0.03, 0.012), mk("#ffe27a", "#b08a18", "#fff6c8"), 0.003, LINE);
    pend.position.set(0, 1.168, 0.04);
    body.add(pend);
  }

  // ---------------------------------------------------------------- 腕（肩 → ひじ → 手首。待機はひじをすこし曲げる）
  const arms: THREE.Group[] = [];
  const elbows: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(sx * 0.112, 1.125, 0);
    arm.add(toonMesh(sphere(0.048, 1, 1, 1, 16), skin, 0.004, LINE));
    arm.add(toonMesh(lathe(smoothProfile([[0, -0.2], [0.027, -0.195], [0.031, -0.15], [0.039, -0.08], [0.045, -0.02], [0.047, -0.005], [0, 0.0]], 10), 20), skin, 0.005, LINE));
    const elbow = new THREE.Group();
    elbow.position.y = -0.2;
    elbow.add(toonMesh(sphere(0.029, 1, 1, 1, 12), skin, 0.003, LINE));
    elbow.add(toonMesh(lathe(smoothProfile([[0, -0.2], [0.022, -0.195], [0.024, -0.14], [0.028, -0.06], [0.03, -0.01], [0, 0.0]], 10), 18), skin, 0.005, LINE));
    const hand = toonMesh(sphere(0.026, 0.85, 1.1, 0.45, 18), skin, 0.004, LINE);
    hand.position.set(0, -0.225, 0);
    elbow.add(hand);
    arm.add(elbow);
    // そで
    if (isC || isG) {
      const puff = toonMesh(sphere(0.06, 1, 0.9, 1, 18), isC ? dressMat : whiteMat, 0.005, LINE);
      puff.position.y = -0.012;
      arm.add(puff);
      const cuff = toonMesh(new THREE.TorusGeometry(0.047, 0.007, 6, 18).rotateX(Math.PI / 2), isC ? trimMat : mk("#4a7fe8", "#142060", "#cfe0ff"), 0.002, LINE);
      cuff.position.y = -0.055;
      arm.add(cuff);
    }
    if (isP) {
      // オーバーサイズのジャケットのそで：オレンジのライン、そでぐちのリブ
      arm.add(toonMesh(sphere(0.07, 1, 0.95, 1, 16), dressMat, 0.005, LINE));
      const sleeve = toonMesh(lathe(smoothProfile([[0.066, -0.285], [0.07, -0.22], [0.064, -0.1], [0.06, -0.03], [0.056, 0.0]], 12), 28), dressMat, 0.006, LINE);
      arm.add(sleeve);
      const cuffO = toonMesh(new THREE.TorusGeometry(0.066, 0.0065, 6, 22).rotateX(Math.PI / 2), mk("#f08a24", "#8a3c08", "#ffd8a8"), 0.002, LINE);
      cuffO.position.y = -0.283;
      arm.add(cuffO);
      const cuffO2 = toonMesh(new THREE.TorusGeometry(0.0675, 0.0045, 6, 22).rotateX(Math.PI / 2), mk("#f08a24", "#8a3c08", "#ffd8a8"), 0.002, LINE);
      cuffO2.position.y = -0.262;
      arm.add(cuffO2);
      if (sx > 0) {
        // 腕の「>_」ワッペン
        const cv = document.createElement("canvas");
        cv.width = 128;
        cv.height = 128;
        const g = cv.getContext("2d")!;
        g.fillStyle = "#1a1a20";
        g.fillRect(0, 0, 128, 128);
        g.strokeStyle = "#f08a24";
        g.lineWidth = 10;
        g.strokeRect(5, 5, 118, 118);
        g.lineCap = "round";
        g.lineJoin = "round";
        g.lineWidth = 14;
        g.beginPath();
        g.moveTo(32, 36);
        g.lineTo(66, 64);
        g.lineTo(32, 92);
        g.stroke();
        g.beginPath();
        g.moveTo(76, 94);
        g.lineTo(104, 94);
        g.stroke();
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.075, 0.075), new THREE.MeshBasicMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2 }));
        patch.position.set(0.0, -0.12, 0.071);
        patch.rotation.set(0, 0, 0);
        patch.userData.patch = true;
        const pg = new THREE.Group();
        pg.position.set(0, 0, 0);
        pg.rotation.y = 0.0;
        pg.add(patch);
        arm.add(pg);
        void pg;
      }
    }
    if (isX) {
      // 別そで（ベルスリーブ）：白に薄紫の裏地、銀のふち
      const bell = toonMesh(lathe(smoothProfile([[0.052, -0.3], [0.075, -0.24], [0.062, -0.12], [0.056, -0.03], [0.054, 0.0]], 12), 28), whiteMat, 0.006, LINE);
      arm.add(bell);
      const lining = toonMesh(lathe(smoothProfile([[0.078, -0.3], [0.08, -0.285]], 4), 28), mk("#c9b6f4", "#2a2058", "#ffffff"), 0.004, LINE);
      arm.add(lining);
      const rim = toonMesh(new THREE.TorusGeometry(0.052, 0.004, 5, 20).rotateX(Math.PI / 2), mk("#d9dde8", "#3a3a48", "#ffffff"), 0.002, LINE);
      rim.position.y = -0.04;
      arm.add(rim);
    }
    arm.rotation.z = sx * 0.34;
    if (chibi) arm.scale.set(CHIBI.limb, 1, CHIBI.limb);
    elbow.rotation.x = isX || isP ? 0 : -0.16;
    body.add(arm);
    arms.push(arm);
    elbows.push(elbow);
  }

  // Claude：両手で本をかかえる（腕は固定の姿勢）
  let book: THREE.Group | null = null;
  if (isC) {
    for (const [i, sx] of [-1, 1].entries()) {
      arms[i].rotation.set(-0.42, 0, sx * 0.07);
      elbows[i].rotation.set(-1.2, -sx * 0.5, 0);
    }
    book = new THREE.Group();
    book.position.set(0, 0.925, 0.2);
    book.rotation.x = -0.4;
    const cover = toonMesh(roundedBoxGeo2(0.17, 0.225, 0.04, 0.006), mk("#8c4a2a", "#2a140a", "#ffd0b0"), 0.004, LINE);
    book.add(cover);
    const pages = toonMesh(new THREE.BoxGeometry(0.152, 0.2, 0.034), mk("#fbf4e6", "#6a6050", "#ffffff"), 0.002, LINE);
    pages.position.set(0.008, 0, 0.0);
    book.add(pages);
    const front = toonMesh(roundedBoxGeo2(0.168, 0.222, 0.008, 0.003), mk("#a2552e", "#2a140a", "#ffd0b0"), 0.003, LINE);
    front.position.z = 0.022;
    book.add(front);
    const emblem = toonMesh(starGeo(0.036, 0.006, 0.45), mk("#f6d28a", "#7a5a18", "#fff0c8"), 0.002, LINE);
    emblem.position.set(0, 0.02, 0.03);
    book.add(emblem);
    const mark = toonMesh(new THREE.BoxGeometry(0.014, 0.07, 0.004), accentMat, 0.002, LINE);
    mark.position.set(0.04, -0.14, 0.018);
    book.add(mark);
    body.add(book);
  }

  // π娘：左うでの小わきにノートパソコン
  if (isP) {
    arms[0].rotation.set(-0.34, 0, -0.12);
    elbows[0].rotation.set(-1.15, 0.45, 0);
    const lap = new THREE.Group();
    lap.position.set(-0.075, 0.94, 0.2);
    lap.rotation.set(-0.35, 0.1, 0.0);
    const lid = toonMesh(roundedBoxGeo2(0.23, 0.16, 0.022, 0.008), mk("#9aa0ae", "#4a4e5a", "#ffffff"), 0.004, LINE);
    lap.add(lid);
    const lmark = toonMesh(new THREE.TorusGeometry(0.02, 0.005, 6, 18), mk("#f08a24", "#8a3c08", "#ffd8a8"), 0.001, LINE);
    lmark.position.z = 0.013;
    lap.add(lmark);
    body.add(lap);
  }

  // ---------------------------------------------------------------- 脚・くつ
  const legs: THREE.Group[] = [];
  const tightMat = mk("#1c1c22", "#2c2c34", "#9a9ab8");
  const sockMat = isC ? mk("#f4ecdc", "#5e584c", "#fff3e0") : isX ? mk("#ffffff", "#6a6666") : mk("#ffffff", "#6a6666");
  // 主人公のローファーと同じ作り。革の色は shoeC、サドルは少し明るく、底とヒールは少し濃く
  const GROUND_Y = -0.521;
  const heelH = currentHeel() === 1 ? 0.016 : 0.028;
  const shoeCol = new THREE.Color(shoeC);
  const tone = (l: number, sat = 1): string => {
    const h = { h: 0, s: 0, l: 0 };
    shoeCol.getHSL(h);
    return "#" + new THREE.Color().setHSL(h.h, h.s * sat, THREE.MathUtils.clamp(l, 0, 1)).getHexString();
  };
  const shoeL = shoeCol.getHSL({ h: 0, s: 0, l: 0 }).l;
  const loafer = toon({ color: shoeC, rim: "#ffffff", rimStrength: 0.3, emissive: tone(shoeL * 0.3), side: THREE.DoubleSide });
  const saddleM = toon({ color: tone(shoeL > 0.7 ? shoeL * 0.96 : shoeL + 0.12), rim: "#ffffff", rimStrength: 0.25, emissive: tone(shoeL * 0.28) });
  const soleM = toon({ color: tone(shoeL > 0.7 ? shoeL * 0.85 : shoeL * 0.8, 0.6), rim: null, emissive: tone(shoeL * 0.1) });
  const heelM = toon({ color: tone(shoeL > 0.7 ? shoeL * 0.62 : shoeL * 0.7, 0.7), rim: null, emissive: tone(shoeL * 0.1) });
  for (const sx of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(sx * 0.062, 0.52, 0);
    leg.add(toonMesh(lathe(smoothProfile([[0, -0.465], [0.028, -0.46], [0.031, -0.41], [0.038, -0.33], [0.04, -0.25], [0.037, -0.17], [0.047, -0.07], [0.05, -0.01], [0, 0.0]], 14), 20), isP ? tightMat : skin, 0.005, LINE));
    if (isC) {
      leg.add(toonMesh(lathe(smoothProfile([[0.0, -0.455], [0.034, -0.45], [0.036, -0.41], [0.043, -0.33], [0.046, -0.25], [0.0, -0.25]], 8), 20), sockMat, 0.004, LINE));
    } else if (isX) {
      leg.add(toonMesh(lathe(smoothProfile([[0.0, -0.455], [0.034, -0.45], [0.036, -0.41], [0.043, -0.33], [0.043, -0.25], [0.04, -0.17], [0.05, -0.07], [0.053, -0.045], [0.0, -0.045]], 12), 20), sockMat, 0.004, LINE));
      const band = toonMesh(new THREE.TorusGeometry(0.052, 0.006, 6, 20).rotateX(Math.PI / 2), mk("#c9b6f4", "#2a2058", "#ffffff"), 0.002, LINE);
      band.position.y = -0.05;
      leg.add(band);
    } else if (isG) {
      leg.add(toonMesh(lathe(smoothProfile([[0.0, -0.455], [0.034, -0.45], [0.036, -0.4], [0.0, -0.4]], 5), 20), sockMat, 0.004, LINE));
      const cuff = toonMesh(new THREE.TorusGeometry(0.037, 0.006, 6, 18).rotateX(Math.PI / 2), mk("#4a7fe8", "#142060", "#cfe0ff"), 0.002, LINE);
      cuff.position.y = -0.4;
      leg.add(cuff);
    }
    // くつ：主人公と同じ作りのローファー（革の甲・履き口・サドルとひし形・底・ブロックヒール）。色は各キャラの shoeC
    if (isP) {
      // タイツの上に、白いくるぶしソックス
      const anklet = toonMesh(new THREE.CylinderGeometry(0.031, 0.033, 0.034, 18), sockMat, 0.002, LINE);
      anklet.position.set(0, -0.447, 0);
      leg.add(anklet);
    }
    const foot = new THREE.Group();
    foot.position.set(0, GROUND_Y + 0.0035, 0.05);
    foot.rotation.x = heelH / 0.085;
    const fy = (y: number): number => y - (GROUND_Y + 0.0035);
    const upper = toonMesh(sphere(0.04, 1.0, 0.62, 1.95, 20), loafer, 0.004, LINE);
    upper.position.set(0, fy(-0.487), 0.028 - 0.05);
    foot.add(upper);
    const collarS = toonMesh(new THREE.CylinderGeometry(0.037, 0.041, 0.03, 18, 1, true), loafer, 0.003, LINE);
    collarS.position.set(0, fy(-0.469), -0.001 - 0.05);
    foot.add(collarS);
    const sole = toonMesh(sphere(0.042, 1, 0.2, 2.0, 18), soleM, 0.004, LINE);
    sole.position.set(0, fy(-0.509), 0.028 - 0.05);
    foot.add(sole);
    const saddle = toonMesh(new THREE.TorusGeometry(0.035, 0.0095, 6, 16, Math.PI).rotateY(Math.PI / 2), saddleM, 0.002, LINE);
    saddle.scale.set(1, 0.7, 1);
    saddle.position.set(0, fy(-0.494), 0.046 - 0.05);
    foot.add(saddle);
    const gem = toonMesh(new THREE.OctahedronGeometry(0.012, 0), saddleM, 0.002, LINE);
    gem.scale.set(1, 1.2, 0.5);
    gem.position.set(0, fy(-0.458), 0.05 - 0.05);
    foot.add(gem);
    const shine = new THREE.Mesh(sphere(0.005, 1.3, 0.6, 1.0, 8), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
    shine.position.set(0, fy(-0.469), 0.092 - 0.05);
    shine.rotation.x = -0.5;
    foot.add(shine);
    leg.add(foot);
    // ブロックヒール：靴のかかとの真下。つま先の底とヒールの底は、どちらも地面に接する
    const hh = heelH + 0.012;
    const heelB = toonMesh(new THREE.BoxGeometry(0.058, hh, 0.034), heelM, 0.003, LINE);
    heelB.position.set(0, GROUND_Y + hh / 2, -0.022);
    leg.add(heelB);
    if (chibi) leg.scale.set(CHIBI.limb, 1, CHIBI.limb);
    body.add(leg);
    legs.push(leg);
  }

  // ---------------------------------------------------------------- 背中・おしり：Codex の翼としっぽ、Gemini のしっぽ
  const wings: THREE.Group[] = [];
  let tail: { root: THREE.Group; joints: THREE.Group[] } | null = null;
  let tailBase: number[] = [];
  if (isX) {
    const wingMat = toon({ color: "#c4b0f2", rim: "#ffffff", rimStrength: 0.5, emissive: "#40306e", side: THREE.DoubleSide });
    const boneMat = mk("#e6e8f2", "#3a3a48", "#ffffff");
    for (const s of [-1, 1]) {
      const w = new THREE.Group();
      const sh = new THREE.Shape();
      sh.moveTo(0, 0);
      sh.lineTo(0.04, 0.1);
      sh.quadraticCurveTo(0.1, 0.25, 0.27, 0.3);
      sh.quadraticCurveTo(0.2, 0.22, 0.2, 0.15);
      sh.quadraticCurveTo(0.24, 0.15, 0.3, 0.11);
      sh.quadraticCurveTo(0.2, 0.08, 0.19, 0.02);
      sh.quadraticCurveTo(0.21, 0.02, 0.24, -0.06);
      sh.quadraticCurveTo(0.1, -0.02, 0.05, -0.06);
      sh.quadraticCurveTo(0.03, -0.03, 0, 0);
      const wg = new THREE.ExtrudeGeometry(sh, { depth: 0.006, bevelEnabled: false, curveSegments: 10 });
      w.add(toonMesh(wg, wingMat, 0.004, LINE));
      const bone = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0.004), new THREE.Vector3(0.04, 0.1, 0.004), new THREE.Vector3(0.12, 0.23, 0.004), new THREE.Vector3(0.27, 0.3, 0.004)]), 14, 0.008, 6);
      w.add(toonMesh(bone, boneMat, 0.003, LINE));
      w.position.set(s * 0.035, 1.09, -0.095);
      w.rotation.set(0.05, s * 0.55, s * -0.25);
      w.scale.x = s;
      body.add(w);
      wings.push(w);
    }
  }
  if (isX) {
    const scaleW = toon({ color: "#ffffff", rim: "#e8e4ff", rimStrength: 0.5, emissive: "#6a6676" });
    const scaleL = toon({ color: "#cdbcf4", rim: "#ffffff", rimStrength: 0.5, emissive: "#3a2f66" });
    tail = buildChainTail({ n: 9, len: 1.25, r0: 0.062, r1: 0.014, kind: "scale", mat: (i) => (i >= 7 ? scaleL : scaleW) });
    tail.root.position.set(0, 0.72, -0.3);
    tail.root.rotation.x = -2.0;
    tailBase = [-0.08, -0.1, -0.12, -0.14, -0.14, -0.12, -0.1, -0.06, 0.0];
    body.add(tail.root);
  }
  if (isG) {
    const fur = (i: number): THREE.Material => toon({ color: i < 3 ? "#5b86f0" : i < 6 ? "#8a5ce0" : "#ff8fc8", rim: "#ffe0f6", rimStrength: 0.5, emissive: i < 3 ? "#142060" : i < 6 ? "#241a60" : "#60203a" });
    tail = buildChainTail({ n: 8, len: 1.0, r0: 0.04, r1: 0.05, kind: "fluff", mat: fur });
    tail.root.position.set(0, 0.7, -0.3);
    tail.root.rotation.x = -1.8;
    tailBase = [0.12, 0.14, 0.18, 0.2, 0.2, 0.18, 0.14, 0.1];
    body.add(tail.root);
    // しっぽのさきの四芒星
    const tipStar = toonMesh(starGeo(0.045, 0.014), mk("#ffe27a", "#b08a18", "#fff6c8"), 0.003, LINE);
    tipStar.position.set(0, 0.26, 0.0);
    tail.joints[tail.joints.length - 1].add(tipStar);
  }
  if (tail) tail.joints.forEach((j, i) => (j.rotation.x = tailBase[i] ?? 0));

  // ---------------------------------------------------------------- 動き
  const state = { blink: 0, nextBlink: 2.5 + Math.random(), gait: 0 };
  const dressBase = dress.scale.clone();
  return {
    root,
    focus: new THREE.Vector3(0, chibi ? 0.8 : 1.0, 0),
    update(dt, t, speed) {
      const br = Math.sin(t * 1.8) * 0.5 + 0.5;
      dress.scale.set(dressBase.x * (1 + br * 0.006), dressBase.y * (1 + br * 0.008), dressBase.z * (1 + br * 0.006));
      head.rotation.z = Math.sin(t * 0.9) * 0.015 + (isG ? 0.05 : 0);
      head.position.y = (chibi ? CHIBI.headY : 1.385) + Math.sin(t * 1.8 + 0.4) * 0.003;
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
      if (isC) {
        // 本をかかえたまま、からだだけ小さくゆれる
        if (book) book.position.y = 0.925 + Math.abs(Math.sin(state.gait)) * 0.004 * w;
      } else if (isP) {
        arms[1].rotation.x = sw * 0.8;
      } else {
        arms[0].rotation.x = -sw * 0.8;
        arms[1].rotation.x = sw * 0.8;
      }
      body.position.y = Math.abs(Math.sin(state.gait)) * 0.025 * w;
      dress.rotation.z = Math.sin(state.gait) * 0.02 * w;
      // 翼・しっぽ・猫耳
      wings.forEach((wg, i) => {
        const s = i === 0 ? -1 : 1;
        wg.rotation.y = s * (0.55 + Math.sin(t * 1.6 + i) * 0.04 + Math.sin(state.gait * 2) * 0.03 * w);
      });
      if (tail) {
        const amp = (isG ? 0.1 : 0.05) * (1 + w * 1.2);
        const sp = isG ? 2.2 : 1.5;
        tail.joints.forEach((j, i) => {
          j.rotation.x = (tailBase[i] ?? 0) + Math.sin(t * sp - i * 0.45) * amp * 0.5;
          j.rotation.z = Math.sin(t * sp * 0.9 - i * 0.6) * amp * (0.5 + i * 0.12);
        });
      }
      ears.forEach((e, i) => {
        const s = i === 0 ? -1 : 1;
        e.rotation.z = -s * 0.3 + (Math.sin(t * 0.8 + i * 2) > 0.96 ? s * 0.12 : 0);
      });
      void earMats;
    },
  };
}
