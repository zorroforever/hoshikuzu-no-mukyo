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
}

const INK = "#4a2f3d";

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
  // 白目
  g.save();
  g.beginPath();
  g.ellipse(0, 0, w, h, 0, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = "#fffdfb";
  g.fillRect(-w, -h, w * 2, h * 2);
  // 虹彩：上が濃く下が明るいグラデーション。白目をほとんど見せず大きく
  const grad = g.createLinearGradient(0, -h, 0, h);
  grad.addColorStop(0, s.iris[0]);
  grad.addColorStop(0.55, s.iris[1]);
  grad.addColorStop(1, s.low ?? "#ffd9ea");
  g.fillStyle = grad;
  g.beginPath();
  g.ellipse(side * -3, 4, w * 0.94, h * 0.99, 0, 0, Math.PI * 2);
  g.fill();
  // 瞳孔
  g.fillStyle = s.pupil ?? "#34193c";
  g.beginPath();
  if (s.slit) g.ellipse(side * -3, 0, w * 0.17, h * 0.8, 0, 0, Math.PI * 2);
  else g.ellipse(side * -3, 0, w * 0.4, h * 0.46, 0, 0, Math.PI * 2);
  g.fill();
  // 虹彩の下側のきらめきリング
  const ring = g.createRadialGradient(side * -3, h * 0.55, 2, side * -3, h * 0.55, w * 0.7);
  ring.addColorStop(0, "rgba(255,240,255,0.55)");
  ring.addColorStop(1, "rgba(255,240,255,0)");
  g.fillStyle = ring;
  g.fillRect(-w, 0, w * 2, h);
  // 上まぶたの影
  const lid = g.createLinearGradient(0, -h, 0, -h * 0.1);
  lid.addColorStop(0, "rgba(60,25,70,0.65)");
  lid.addColorStop(1, "rgba(60,25,70,0)");
  g.fillStyle = lid;
  g.fillRect(-w, -h, w * 2, h * 0.9);
  // ハイライト（大きいのと小さいの）
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.ellipse(-side * 6 - w * 0.22, -h * 0.34, w * 0.27, h * 0.22, 0, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(side * 6 + w * 0.3, h * 0.4, w * 0.12, h * 0.1, 0, 0, Math.PI * 2);
  g.fill();
  if (s.sparkle) {
    // 小さな星のきらり
    g.beginPath();
    const sx = side * 6 + w * 0.34;
    const sy = -h * 0.12;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? w * 0.2 : w * 0.06;
      g.lineTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r);
    }
    g.closePath();
    g.fill();
  }
  g.restore();
  // 上まぶたの太い線
  g.strokeStyle = INK;
  g.lineCap = "round";
  g.lineWidth = 17;
  g.beginPath();
  g.ellipse(0, 0, w, h, 0, Math.PI * 1.04, Math.PI * 1.96);
  g.stroke();
  // まつげ
  g.lineWidth = 10;
  for (let i = 0; i < s.lash; i++) {
    const a = Math.PI * (side > 0 ? 1.82 - i * 0.14 : 1.18 + i * 0.14);
    const x0 = Math.cos(a) * w;
    const y0 = Math.sin(a) * h;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x0 + side * (24 + i * 4), y0 - 16 + i * 5);
    g.stroke();
  }
  // 下まぶたの淡い線
  g.strokeStyle = "rgba(160,110,130,0.5)";
  g.lineWidth = 5;
  g.beginPath();
  g.ellipse(0, 0, w, h, 0, Math.PI * 0.16, Math.PI * 0.84);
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
  const specs: Record<FaceStyle, { ey: number; gap: number; eye: EyeSpec; brow: number; blush: number }> = {
    a: { ey: 440, gap: 205, eye: { w: 120, h: 158, tilt: 0, iris: ["#5b3f9a", "#c680cf"], sparkle: false, lash: 1 }, brow: 0, blush: 0.55 },
    b: { ey: 448, gap: 208, eye: { w: 136, h: 142, tilt: 0, iris: ["#4a58b0", "#86b4ee"], sparkle: true, lash: 0 }, brow: 0.05, blush: 0.65 },
    c: { ey: 440, gap: 215, eye: { w: 130, h: 122, tilt: 0.2, iris: ["#7a4a8c", "#e49bb8"], sparkle: false, lash: 2 }, brow: -0.12, blush: 0.75 },
    s: { ey: 440, gap: 214, eye: { w: 150, h: 184, tilt: 0, iris: ["#6a3f28", "#c98a58"], sparkle: true, lash: 2, pupil: "#2a1710" }, brow: 0.08, blush: 0.8 },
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
  // 眉（やわらかく細い）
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
