/** アニメ調の顔テクスチャ（Canvas で描く）。頭の前面パッチ（SphereGeometry の一部）に貼る。 */
import * as THREE from "three";

export const FACE_W = 1024;
export const FACE_H = 720;

function eye(g: CanvasRenderingContext2D, cx: number, cy: number, side: -1 | 1, closed: boolean, iris: [string, string]): void {
  const w = 118;
  const h = 150;
  if (closed) {
    // 閉じた目：やわらかいアーチ
    g.strokeStyle = "#4a2f3d";
    g.lineWidth = 11;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(cx - w * 0.85, cy + 8);
    g.quadraticCurveTo(cx, cy + 46, cx + w * 0.85, cy + 8);
    g.stroke();
    // まつげ
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(cx + side * w * 0.85, cy + 8);
    g.lineTo(cx + side * (w * 0.85 + 22), cy - 6);
    g.stroke();
    return;
  }
  // 白目
  g.save();
  g.beginPath();
  g.ellipse(cx, cy, w, h, 0, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = "#fffdfb";
  g.fillRect(cx - w, cy - h, w * 2, h * 2);
  // 虹彩（上が濃く下が明るいグラデーション）
  const ix = cx + side * -4;
  const grad = g.createLinearGradient(0, cy - h, 0, cy + h);
  grad.addColorStop(0, iris[0]);
  grad.addColorStop(0.55, iris[1]);
  grad.addColorStop(1, "#ffd3e6");
  g.fillStyle = grad;
  g.beginPath();
  g.ellipse(ix, cy + 6, w * 0.82, h * 0.96, 0, 0, Math.PI * 2);
  g.fill();
  // 瞳孔
  g.fillStyle = "#3a2140";
  g.beginPath();
  g.ellipse(ix, cy + 2, w * 0.38, h * 0.5, 0, 0, Math.PI * 2);
  g.fill();
  // 上まぶたの影
  const lid = g.createLinearGradient(0, cy - h, 0, cy - h * 0.2);
  lid.addColorStop(0, "rgba(70,30,70,0.55)");
  lid.addColorStop(1, "rgba(70,30,70,0)");
  g.fillStyle = lid;
  g.fillRect(cx - w, cy - h, w * 2, h * 0.8);
  // ハイライト
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.ellipse(ix - side * 26 - 8, cy - h * 0.38, 30, 38, 0, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(ix + side * 30, cy + h * 0.36, 14, 17, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();
  // 上まぶたの太い線
  g.strokeStyle = "#4a2f3d";
  g.lineCap = "round";
  g.lineWidth = 15;
  g.beginPath();
  g.ellipse(cx, cy, w, h, 0, Math.PI * 1.04, Math.PI * 1.96);
  g.stroke();
  g.lineWidth = 9;
  g.beginPath();
  g.moveTo(cx + side * w * 0.9, cy - h * 0.32);
  g.lineTo(cx + side * (w * 0.9 + 30), cy - h * 0.52);
  g.stroke();
  // 下まぶたの淡い線
  g.strokeStyle = "rgba(160,110,130,0.55)";
  g.lineWidth = 5;
  g.beginPath();
  g.ellipse(cx, cy, w, h, 0, Math.PI * 0.12, Math.PI * 0.88);
  g.stroke();
}

export function paintFace(closed: boolean): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = FACE_W;
  c.height = FACE_H;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, FACE_W, FACE_H);
  const ey = 360;
  // ほほの赤み
  for (const sx of [-1, 1]) {
    const bx = FACE_W / 2 + sx * 270;
    const rg = g.createRadialGradient(bx, ey + 120, 4, bx, ey + 120, 90);
    rg.addColorStop(0, "rgba(255,120,150,0.55)");
    rg.addColorStop(1, "rgba(255,120,150,0)");
    g.fillStyle = rg;
    g.beginPath();
    g.ellipse(bx, ey + 120, 100, 62, 0, 0, Math.PI * 2);
    g.fill();
  }
  // 眉
  g.strokeStyle = "#a9786a";
  g.lineWidth = 9;
  g.lineCap = "round";
  for (const sx of [-1, 1]) {
    const bx = FACE_W / 2 + sx * 235;
    g.beginPath();
    g.moveTo(bx - 70, ey - 190 + (sx < 0 ? 6 : 0));
    g.quadraticCurveTo(bx, ey - 218, bx + 70, ey - 192);
    g.stroke();
  }
  eye(g, FACE_W / 2 - 235, ey, -1, closed, ["#5b3f9a", "#c177c9"]);
  eye(g, FACE_W / 2 + 235, ey, 1, closed, ["#5b3f9a", "#c177c9"]);
  // 鼻
  g.fillStyle = "rgba(210,130,120,0.7)";
  g.beginPath();
  g.ellipse(FACE_W / 2, ey + 128, 9, 6, 0, 0, Math.PI * 2);
  g.fill();
  // 口
  g.strokeStyle = "#b5546a";
  g.lineWidth = 8;
  g.beginPath();
  g.moveTo(FACE_W / 2 - 34, ey + 178);
  g.quadraticCurveTo(FACE_W / 2 - 14, ey + 202, FACE_W / 2, ey + 182);
  g.quadraticCurveTo(FACE_W / 2 + 14, ey + 202, FACE_W / 2 + 34, ey + 178);
  g.stroke();
  g.fillStyle = "rgba(255,150,160,0.8)";
  g.beginPath();
  g.ellipse(FACE_W / 2, ey + 200, 17, 9, 0, 0, Math.PI);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
