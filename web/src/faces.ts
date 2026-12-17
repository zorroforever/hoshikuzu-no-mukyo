/** アニメ調の顔テクスチャ（Canvas で描く）。頭の前面パッチ（SphereGeometry の一部）に貼る。 */
import * as THREE from "three";

export const FACE_W = 1024;
export const FACE_H = 720;

/** 顔の案：a = 大きなうるうる瞳 / b = まんまる瞳とにっこり口 / c = たれ目のやさしい顔 */
/** s = 設定画（docs/design/ref/heroine-cat-sheet.jpg）の主人公：大きな茶色の瞳とひらいた笑顔 */
export type FaceStyle = "a" | "b" | "c" | "s";

interface EyeSpec {
  w: number; // 半幅
  h: number; // 半高
  tilt: number; // 外側を下げる角度（rad）。たれ目
  iris: [string, string];
  sparkle: boolean;
  lash: number;
  pupil?: string;
  /** 虹彩の下側の色（既定はうすいピンク） */
  low?: string;
  /** 猫のような縦長の瞳孔 */
  slit?: boolean;
}

/** ヒロインごとの顔の上書き（目の色・口など）。 */
export interface FaceOpts {
  irisL?: [string, string];
  irisR?: [string, string];
  low?: string;
  pupil?: string;
  slit?: boolean;
  mouth?: "calm" | "smile" | "cat";
  brow?: string;
  eyeH?: number;
  eyeW?: number;
  tilt?: number;
  blush?: number;
  /** 主人公と同じやわらかい眉を使う（brow の色で描く） */
  soft?: boolean;
  /** 両目の中心の間隔の上書き（主人公は 288） */
  gap?: number;
}

const INK = "#4a2f3d";

/**
 * 主人公（顔 "s"）の目の縦横比の案。aspect = まぶたの外形の高さ ÷ 幅（≒ 1.94h ÷ 2w）。
 * 両目の内側の間は目の幅の約 0.78 倍になるよう gap = 1.78w。開発用に URL の `?eye=A|B|C` で切り替えられる。
 */
export const EYE_VARIANTS = {
  A: { w: 150, h: 155, tilt: 0.05, gap: 267 }, // 約 1.00：まんまる
  B: { w: 156, h: 145, tilt: 0.07, gap: 278 }, // 約 0.90：やや横長
  C: { w: 160, h: 132, tilt: 0.12, gap: 285 }, // 約 0.80：横長・たれ目ぎみ
  D: { w: 172, h: 124, tilt: 0.12, gap: 288 }, // 約 0.70：C よりさらに横長
  E: { w: 182, h: 116, tilt: 0.12, gap: 292 }, // 約 0.62：いちばん横長
} as const;
export type EyeVariant = keyof typeof EYE_VARIANTS;
const DEFAULT_EYE: EyeVariant = "D";
function currentEye(): (typeof EYE_VARIANTS)[EyeVariant] {
  let k: string | null = null;
  try {
    k = new URLSearchParams(globalThis.location?.search ?? "").get("eye");
  } catch {
    k = null;
  }
  const key = (k && k.toUpperCase() in EYE_VARIANTS ? k.toUpperCase() : DEFAULT_EYE) as EyeVariant;
  return EYE_VARIANTS[key];
}

/** 主人公の眉の有無。開発用に URL の `?brow=0|1` で切り替える（既定は 1 = あり）。 */
function currentBrow(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get("brow") !== "0";
  } catch {
    return true;
  }
}

/** やさしい眉：ゆるい弧で、内側は少し太く、先は細く消える。 */
function softBrow(g: CanvasRenderingContext2D, x0: number, y0: number, len: number, thick: number, side: -1 | 1, tilt: number, color = "#6a4030"): void {
  g.save();
  g.translate(x0, y0);
  g.rotate(side * tilt);
  g.fillStyle = color;
  const N = 20;
  const top: [number, number][] = [];
  const bot: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N; // 0 = 眉頭（顔の中心側） → 1 = 眉尻
    const x = side * (t - 0.5) * len * -1; // 眉頭が中心側
    const arc = -Math.sin(Math.PI * t) * 16;
    const th = thick * Math.pow(Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.85)), 0.7) * (1 - 0.35 * t);
    top.push([x, arc - th / 2]);
    bot.push([x, arc + th / 2]);
  }
  g.beginPath();
  top.forEach(([x, y]) => g.lineTo(x, y));
  for (let i = bot.length - 1; i >= 0; i--) g.lineTo(bot[i][0], bot[i][1]);
  g.closePath();
  g.fill();
  g.restore();
}

function eye(g: CanvasRenderingContext2D, cx: number, cy: number, side: -1 | 1, closed: boolean, s: EyeSpec): void {
  const { w, h } = s;
  g.save();
  g.translate(cx, cy);
  g.rotate(side * s.tilt);
  if (closed) {
    // 閉じた目：やわらかいアーチ＋まつげ
    g.strokeStyle = INK;
    g.lineWidth = 12;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(-w * 0.85, 6);
    g.quadraticCurveTo(0, 56, w * 0.85, 6);
    g.stroke();
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(side * w * 0.85, 6);
    g.lineTo(side * (w * 0.85 + 26), -10);
    g.stroke();
    g.restore();
    return;
  }
  // 目のかたち：上まぶたはやわらかく高い曲線、下はゆるく浅く。完全な楕円にはしない
  const TOPH = h * 1.04;
  const BOTH = h * 0.9;
  const lidPath = (): void => {
    g.beginPath();
    g.ellipse(0, 6, w, TOPH, 0, Math.PI, Math.PI * 2);
    g.ellipse(0, 6, w, BOTH, 0, 0, Math.PI);
    g.closePath();
  };
  g.save();
  lidPath();
  g.clip();
  // 白目：目頭・目尻の横にだけ見える
  g.fillStyle = "#fffdfb";
  g.fillRect(-w * 1.1, -h * 1.2, w * 2.2, h * 2.4);
  // 黒目（虹彩）：上下のまぶたにぴったり接する（上下に白を見せない）。上が濃く下が明るい
  const ix = side * -2;
  const irisW = w * 0.92;
  const irisH = h * 1.08;
  const grad = g.createLinearGradient(0, -h, 0, h);
  grad.addColorStop(0, s.iris[0]);
  grad.addColorStop(0.55, s.iris[1]);
  grad.addColorStop(1, s.low ?? "#ffd9ea");
  g.fillStyle = grad;
  g.beginPath();
  g.ellipse(ix, 2, irisW, irisH, 0, 0, Math.PI * 2);
  g.fill();
  // 虹彩のふち：ほんのり濃く
  g.strokeStyle = "rgba(60,25,15,0.35)";
  g.lineWidth = 7;
  g.beginPath();
  g.ellipse(ix, 2, irisW - 3, irisH - 3, 0, 0, Math.PI * 2);
  g.stroke();
  // 瞳孔：小さめで虹彩になじませる
  const pg = g.createRadialGradient(ix, 4, 2, ix, 4, w * 0.3);
  pg.addColorStop(0, s.pupil ?? "#34193c");
  pg.addColorStop(0.7, s.pupil ?? "#34193c");
  pg.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = pg;
  g.beginPath();
  if (s.slit) g.ellipse(ix, 0, w * 0.17, h * 0.8, 0, 0, Math.PI * 2);
  else g.ellipse(ix, 4, w * 0.3, h * 0.34, 0, 0, Math.PI * 2);
  g.fill();
  // 虹彩の下側のきらめきリング
  const ring = g.createRadialGradient(ix, h * 0.6, 2, ix, h * 0.6, w * 0.7);
  ring.addColorStop(0, "rgba(255,240,255,0.5)");
  ring.addColorStop(1, "rgba(255,240,255,0)");
  g.fillStyle = ring;
  g.fillRect(-w, 0, w * 2, h);
  // 上まぶたの影（黒目の上をすこし隠すように）
  const lid = g.createLinearGradient(0, -h, 0, -h * 0.25);
  lid.addColorStop(0, "rgba(60,25,30,0.55)");
  lid.addColorStop(1, "rgba(60,25,30,0)");
  g.fillStyle = lid;
  g.fillRect(-w, -h * 1.2, w * 2, h);
  // ハイライト：上に大きく 1 つ、下に小さく 1 つ。両目とも同じ側（左上・右下）
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.ellipse(-w * 0.28, -h * 0.4, w * 0.25, h * 0.2, 0, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(w * 0.26, h * 0.42, w * 0.1, h * 0.085, 0, 0, Math.PI * 2);
  g.fill();
  if (s.sparkle) {
    g.beginPath();
    const sx = w * 0.3;
    const sy = -h * 0.12;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? w * 0.14 : w * 0.045;
      g.lineTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r);
    }
    g.closePath();
    g.fill();
  }
  g.restore();
  // 上まつ毛：真ん中が太く端が細い線。目尻側を少しはねあげる
  g.fillStyle = INK;
  const N = 28;
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N; // 0 = 目頭 → 1 = 目尻
    const x = -side * w * Math.cos(Math.PI * t);
    const y = 6 - TOPH * Math.sin(Math.PI * t);
    const th2 = 4 + 20 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.85)) ** 1.1;
    const nx = (x / w) * 0.6;
    const ny = -Math.sin(Math.PI * t) - 0.3;
    const nl = Math.hypot(nx, ny) || 1;
    outer.push([x + (nx / nl) * th2 * 0.75, y + (ny / nl) * th2]);
    inner.push([x - (nx / nl) * th2 * 0.1, y - (ny / nl) * th2 * 0.1]);
  }
  g.beginPath();
  outer.forEach(([x, y]) => g.lineTo(x, y));
  const [ex, ey2] = outer[outer.length - 1];
  g.lineTo(ex + side * 26, ey2 - 20);
  g.lineTo(ex + side * 2, ey2 + 14);
  for (let i = inner.length - 1; i >= 0; i--) g.lineTo(inner[i][0], inner[i][1]);
  g.closePath();
  g.fill();
  // 下まぶた：目尻寄りに短く淡い線だけ
  g.strokeStyle = "rgba(160,110,120,0.45)";
  g.lineCap = "round";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(side * w * 0.1, 6 + BOTH);
  g.bezierCurveTo(side * w * 0.45, 6 + BOTH * 0.97, side * w * 0.8, 6 + BOTH * 0.7, side * w * 0.95, 6 + BOTH * 0.3);
  g.stroke();
  g.restore();
}

export function paintFace(closed: boolean, style: FaceStyle = "a", opts?: FaceOpts): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = FACE_W;
  c.height = FACE_H;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, FACE_W, FACE_H);
  const cx = FACE_W / 2;
  const EV = currentEye();
  const specs: Record<FaceStyle, { ey: number; gap: number; eye: EyeSpec; brow: number; blush: number }> = {
    a: { ey: 440, gap: 205, eye: { w: 120, h: 158, tilt: 0, iris: ["#5b3f9a", "#c680cf"], sparkle: false, lash: 1 }, brow: 0, blush: 0.55 },
    b: { ey: 448, gap: 208, eye: { w: 136, h: 142, tilt: 0, iris: ["#4a58b0", "#86b4ee"], sparkle: true, lash: 0 }, brow: 0.05, blush: 0.65 },
    c: { ey: 440, gap: 215, eye: { w: 130, h: 122, tilt: 0.2, iris: ["#7a4a8c", "#e49bb8"], sparkle: false, lash: 2 }, brow: -0.12, blush: 0.75 },
    s: { ey: 440, gap: EV.gap, eye: { w: EV.w, h: EV.h, tilt: EV.tilt, iris: ["#6a3f28", "#c98a58"], sparkle: true, lash: 2, pupil: "#2a1710" }, brow: 0.08, blush: 0.8 },
  };
  const sp0 = specs[style];
  const sp = { ...sp0, eye: { ...sp0.eye }, blush: opts?.blush ?? sp0.blush };
  if (opts) {
    if (opts.eyeH) sp.eye.h = opts.eyeH;
    if (opts.eyeW) sp.eye.w = opts.eyeW;
    if (opts.tilt !== undefined) sp.eye.tilt = opts.tilt;
    if (opts.low) sp.eye.low = opts.low;
    if (opts.pupil) sp.eye.pupil = opts.pupil;
    if (opts.slit) sp.eye.slit = true;
    if (opts.gap) sp.gap = opts.gap;
  }
  const ey = sp.ey;
  // ほほの赤み
  for (const sx of [-1, 1]) {
    const bx = cx + sx * (sp.gap + 70);
    const by = ey + 150;
    const rg = g.createRadialGradient(bx, by, 4, bx, by, 100);
    rg.addColorStop(0, `rgba(255,115,150,${sp.blush})`);
    rg.addColorStop(1, "rgba(255,115,150,0)");
    g.fillStyle = rg;
    g.beginPath();
    g.ellipse(bx, by, 110, 66, 0, 0, Math.PI * 2);
    g.fill();
  }
  // 眉（やわらかく細い）。主人公は濃い茶のやさしい眉（?brow=0 で消せる）
  if (opts?.soft) {
    for (const sx of [-1, 1] as const) {
      const bx = cx + sx * sp.gap;
      softBrow(g, bx + sx * 6, ey - sp.eye.h - 52, sp.eye.w * 1.4, 21, sx, 0.08, opts.brow);
    }
  } else if (style === "s" && !opts?.brow) {
    if (currentBrow()) {
      for (const sx of [-1, 1] as const) {
        const bx = cx + sx * sp.gap;
        softBrow(g, bx + sx * 6, ey - sp.eye.h - 52, sp.eye.w * 1.4, 21, sx, 0.08);
      }
    }
  } else {
    g.strokeStyle = opts?.brow ?? "#a9786a";
    g.lineWidth = 8;
    g.lineCap = "round";
    for (const sx of [-1, 1]) {
      const bx = cx + sx * (sp.gap + 6);
      const by = ey - sp.eye.h - 46;
      g.beginPath();
      g.moveTo(bx - 62, by + 8 + sx * sp.brow * -62);
      g.quadraticCurveTo(bx, by - 18, bx + 62, by + 8 + sx * sp.brow * 62);
      g.stroke();
    }
  }
  eye(g, cx - sp.gap, ey, -1, closed, { ...sp.eye, iris: opts?.irisL ?? sp.eye.iris });
  eye(g, cx + sp.gap, ey, 1, closed, { ...sp.eye, iris: opts?.irisR ?? opts?.irisL ?? sp.eye.iris });
  // 鼻
  g.fillStyle = "rgba(205,125,120,0.65)";
  g.beginPath();
  g.ellipse(cx, ey + 150, 8, 5, 0, 0, Math.PI * 2);
  g.fill();
  // 口
  g.strokeStyle = "#b5546a";
  g.lineWidth = 8;
  g.lineCap = "round";
  const my = ey + 200;
  if (opts?.mouth === "calm") {
    // おだやかな小さな笑み
    g.beginPath();
    g.moveTo(cx - 30, my - 2);
    g.quadraticCurveTo(cx, my + 22, cx + 30, my - 2);
    g.stroke();
  } else if (opts?.mouth === "smile") {
    // 口角のあがったにっこり（閉じた口）
    g.beginPath();
    g.moveTo(cx - 40, my - 8);
    g.quadraticCurveTo(cx, my + 34, cx + 40, my - 8);
    g.stroke();
  } else if (opts?.mouth === "cat") {
    // 猫の「ω」口：ちいさな牙つき
    g.beginPath();
    g.moveTo(cx - 44, my - 6);
    g.quadraticCurveTo(cx - 24, my + 28, cx, my + 2);
    g.quadraticCurveTo(cx + 24, my + 28, cx + 44, my - 6);
    g.stroke();
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#b5546a";
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(cx + 16, my + 12);
    g.lineTo(cx + 28, my + 12);
    g.lineTo(cx + 23, my + 30);
    g.closePath();
    g.fill();
    g.stroke();
  } else if (style === "a") {
    g.beginPath();
    g.moveTo(cx - 30, my - 4);
    g.quadraticCurveTo(cx - 12, my + 22, cx, my + 2);
    g.quadraticCurveTo(cx + 12, my + 22, cx + 30, my - 4);
    g.stroke();
  } else if (style === "b") {
    // ひらいたにっこり口
    g.fillStyle = "#c5586c";
    g.beginPath();
    g.moveTo(cx - 34, my - 6);
    g.quadraticCurveTo(cx, my + 4, cx + 34, my - 6);
    g.quadraticCurveTo(cx + 22, my + 44, cx, my + 44);
    g.quadraticCurveTo(cx - 22, my + 44, cx - 34, my - 6);
    g.fill();
    g.fillStyle = "#ff9fb0";
    g.beginPath();
    g.ellipse(cx, my + 34, 15, 8, 0, 0, Math.PI * 2);
    g.fill();
  } else if (style === "s") {
    // 設定画のひらいた笑顔：横に広い半円の口に、白い歯とピンクの舌
    const mw = 52;
    g.beginPath();
    g.moveTo(cx - mw, my - 8);
    g.quadraticCurveTo(cx, my + 8, cx + mw, my - 8);
    g.quadraticCurveTo(cx + mw * 0.7, my + 62, cx, my + 62);
    g.quadraticCurveTo(cx - mw * 0.7, my + 62, cx - mw, my - 8);
    g.closePath();
    g.save();
    g.clip();
    g.fillStyle = "#b8434f";
    g.fillRect(cx - mw, my - 12, mw * 2, 80);
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.moveTo(cx - mw, my - 12);
    g.lineTo(cx + mw, my - 12);
    g.lineTo(cx + mw, my + 6);
    g.quadraticCurveTo(cx, my + 20, cx - mw, my + 6);
    g.fill();
    g.fillStyle = "#ff8fa6";
    g.beginPath();
    g.ellipse(cx, my + 56, 30, 18, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
    g.beginPath();
    g.moveTo(cx - mw, my - 8);
    g.quadraticCurveTo(cx, my + 8, cx + mw, my - 8);
    g.quadraticCurveTo(cx + mw * 0.7, my + 62, cx, my + 62);
    g.quadraticCurveTo(cx - mw * 0.7, my + 62, cx - mw, my - 8);
    g.stroke();
  } else {
    g.beginPath();
    g.moveTo(cx - 20, my);
    g.quadraticCurveTo(cx, my + 18, cx + 20, my);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
