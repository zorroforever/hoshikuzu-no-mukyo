/**
 * キャラクターの読み込み口はここ1か所（loadHeroine / loadCat）。
 * 自前の形（Lathe・押し出し）で組んだ仮モデルを返す。VRM に差し替えるときは README の手順（?vrm=URL）を参照。
 */
import * as THREE from "three";
import { toon, toonMesh, addOutline } from "./toon";
import { paintFace } from "./faces";

export interface Character {
  root: THREE.Object3D;
  /** speed: 現在の移動速度（0 なら待機） */
  update(dt: number, t: number, speed: number): void;
  /** カメラが見る点（頭のあたり）のローカル位置 */
  focus: THREE.Vector3;
}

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

// ------------------------------------------------------------------ ヒロイン

export async function loadHeroine(): Promise<Character> {
  const vrm = new URLSearchParams(location.search).get("vrm");
  if (vrm) {
    const { loadVrmCharacter } = await import("./vrm");
    return loadVrmCharacter(vrm);
  }
  return buildHeroine();
}

function buildHeroine(): Character {
  const root = new THREE.Group();
  root.name = "Heroine";
  const body = new THREE.Group();
  root.add(body);

  const skin = toon({ color: SKIN, rim: "#ffc6d8", rimStrength: 0.35 });
  const white = toon({ color: "#ffffff", rim: "#cfe0ff", rimStrength: 0.4, emissive: "#3a3636" });
  const pink = toon({ color: "#ffb5cf", rim: "#fff0f6" });
  const hairMat = toon({ color: "#9b6a63", rim: "#ffd7c4", rimStrength: 0.5 });
  const shoeMat = toon({ color: "#c98aa8", rim: "#ffe6f0" });

  // --- 頭
  const head = new THREE.Group();
  head.position.set(0, 0.97, 0);
  body.add(head);
  const R = 0.3;
  const skull = toonMesh(sphere(R, 1.04, 0.95, 0.98, 56), skin, 0.009, LINE);
  head.add(skull);
  // 顔パッチ：頭の前面だけを覆う球面片に顔を描く
  const faceOpen = paintFace(false);
  const faceShut = paintFace(true);
  const patchGeo = new THREE.SphereGeometry(R * 1.003, 40, 24, Math.PI / 2 - 0.86, 1.72, 1.0, 1.22);
  patchGeo.scale(1.04, 0.95, 0.98);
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

  // --- 髪
  const back = toonMesh(
    new THREE.SphereGeometry(R * 1.07, 48, 32, Math.PI / 2 + 0.78, Math.PI * 2 - 1.56, 0, 2.3).scale(1.04, 1.0, 1.04),
    hairMat.clone(),
    0.009,
    LINE,
  );
  (back.material as THREE.Material).side = THREE.DoubleSide;
  back.position.set(0, 0.015, -0.01);
  head.add(back);
  const top = toonMesh(new THREE.SphereGeometry(R * 1.065, 48, 20, 0, Math.PI * 2, 0, 1.2).scale(1.04, 0.98, 1.0), hairMat, 0.009, LINE);
  top.position.set(0, 0.01, 0);
  head.add(top);
  // 前髪：しずく形を扇状に
  const drop = lathe(smoothProfile([[0, 0.0], [0.03, 0.02], [0.05, 0.08], [0.045, 0.16], [0.022, 0.23], [0, 0.27]], 24), 20);
  const bangs: { x: number; len: number; rz: number }[] = [
    { x: -0.24, len: 0.9, rz: 0.55 }, { x: -0.16, len: 1.0, rz: 0.3 }, { x: -0.07, len: 0.82, rz: 0.1 },
    { x: 0.03, len: 0.95, rz: -0.08 }, { x: 0.12, len: 1.0, rz: -0.28 }, { x: 0.22, len: 0.88, rz: -0.5 },
  ];
  for (const b of bangs) {
    const m = toonMesh(drop, hairMat, 0.007, LINE);
    const rr = R * 1.075;
    const y = 0.15 - Math.abs(b.x) * 0.25;
    const z = Math.sqrt(Math.max(0.0001, rr * rr - b.x * b.x - y * y)) * 0.96;
    m.position.set(b.x * 1.04, y + 0.1 * b.len, z);
    m.rotation.set(Math.PI - 0.55, 0, b.rz); // しずくの先を下へ、すこし前へ
    m.scale.set(1.15, b.len * 0.95, 0.55);
    head.add(m);
  }
  // サイドの髪と後ろ髪
  const lock = lathe(smoothProfile([[0, 0], [0.05, 0.03], [0.075, 0.2], [0.06, 0.4], [0.03, 0.55], [0, 0.62]], 24), 24);
  for (const sx of [-1, 1]) {
    const m = toonMesh(lock, hairMat, 0.008, LINE);
    m.position.set(sx * 0.285, 0.1, 0.07);
    m.rotation.set(Math.PI, 0, sx * 0.07);
    m.scale.set(1, 0.82, 0.8);
    head.add(m);
  }
  const longHair = lathe(smoothProfile([[0, 0], [0.13, 0.04], [0.2, 0.2], [0.2, 0.45], [0.14, 0.65], [0.06, 0.82], [0, 0.9]], 28), 36);
  const hairBack = toonMesh(longHair, hairMat, 0.009, LINE);
  hairBack.position.set(0, 0.2, -0.17);
  hairBack.rotation.set(Math.PI + 0.05, 0, 0);
  hairBack.scale.set(1.0, 0.72, 0.62);
  head.add(hairBack);
  // アホ毛
  const ahoge = toonMesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.27, 0.02), new THREE.Vector3(0.03, 0.36, 0.03), new THREE.Vector3(0.1, 0.4, 0.03), new THREE.Vector3(0.12, 0.35, 0.03)]), 16, 0.012, 8),
    hairMat,
    0.005,
    LINE,
  );
  head.add(ahoge);

  // --- 白い帽子
  const hat = new THREE.Group();
  hat.position.set(0, 0.2, 0.0);
  hat.rotation.set(-0.08, 0, 0.05);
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
  head.add(hat);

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
  body.add(dress);
  // ペチコートのレース
  const lace = toonMesh(lathe(smoothProfile([[0.29, 0.19], [0.33, 0.2], [0.345, 0.225], [0.3, 0.235]], 10), 64), toon({ color: "#ffeaf3", rim: "#ffffff" }), 0.006, LINE);
  body.add(lace);
  // 襟とリボン
  const collar = toonMesh(lathe(smoothProfile([[0.105, 0.69], [0.15, 0.7], [0.17, 0.665], [0.14, 0.64]], 10), 40), toon({ color: "#cfe2ff", rim: "#ffffff" }), 0.006, LINE);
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

  // 影を落とす地面の小さな円（接地感）
  const state = { blink: 0, nextBlink: 2.5, gait: 0 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.8, 0),
    update(dt, t, speed) {
      // 呼吸
      const br = Math.sin(t * 1.8) * 0.5 + 0.5;
      dress.scale.set(1 + br * 0.008, 1 + br * 0.012, 1 + br * 0.008);
      head.rotation.z = Math.sin(t * 0.9) * 0.015;
      head.position.y = 0.97 + Math.sin(t * 1.8 + 0.4) * 0.004;
      hat.rotation.x = -0.08 + Math.sin(t * 1.8 + 1.0) * 0.012;
      hairBack.rotation.x = Math.PI + 0.05 + Math.sin(t * 1.2) * 0.02;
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

// ------------------------------------------------------------------ 黒猫

export async function loadCat(): Promise<Character> {
  return buildCat();
}

function buildCat(): Character {
  const root = new THREE.Group();
  root.name = "BlackCat";
  const fur = toon({ color: "#2b2840", rim: "#c9b6ff", rimStrength: 0.75, rimPower: 2.2 });
  const furDark = toon({ color: "#201d33", rim: "#b8a5ff", rimStrength: 0.6, rimPower: 2.2 });
  const pinkMat = toon({ color: "#ffb0c8", rim: "#ffe6ee" });
  const LN = "#171326";

  // 体（すわった洋ナシ形）
  const bodyGeo = lathe(smoothProfile([[0, 0.0], [0.17, 0.01], [0.25, 0.09], [0.26, 0.21], [0.2, 0.34], [0.14, 0.43], [0.1, 0.48], [0, 0.5]], 30), 48);
  const bodyM = toonMesh(bodyGeo, fur, 0.01, LN);
  root.add(bodyM);
  // 胸の白いもふもふ（ワンポイント）
  const chest = toonMesh(sphere(0.085, 1, 1.2, 0.5, 20), toon({ color: "#f3eefc", rim: "#ffffff" }), 0.004, LN);
  chest.position.set(0, 0.3, 0.2);
  root.add(chest);
  // 前足
  for (const sx of [-1, 1]) {
    const paw = toonMesh(lathe(smoothProfile([[0, 0], [0.05, 0.01], [0.055, 0.12], [0.04, 0.24], [0, 0.26]], 12), 20), fur, 0.007, LN);
    paw.position.set(sx * 0.1, 0.0, 0.2);
    paw.rotation.x = 0.0;
    root.add(paw);
    const toe = toonMesh(sphere(0.06, 1.05, 0.6, 1.3, 16), fur, 0.007, LN);
    toe.position.set(sx * 0.1, 0.03, 0.245);
    root.add(toe);
    for (const k of [-1, 0, 1]) {
      const line = toonMesh(sphere(0.006, 1, 3, 1, 6), furDark);
      line.position.set(sx * 0.1 + k * 0.022, 0.04, 0.3);
      root.add(line);
    }
  }
  // 後ろ足のもも
  for (const sx of [-1, 1]) {
    const th = toonMesh(sphere(0.12, 0.8, 1.0, 1.1, 24), fur, 0.008, LN);
    th.position.set(sx * 0.2, 0.13, -0.03);
    root.add(th);
  }

  // 頭
  const head = new THREE.Group();
  head.position.set(0, 0.64, 0.02);
  root.add(head);
  const skull = toonMesh(sphere(0.215, 1.18, 0.92, 1.0, 48), fur, 0.01, LN);
  head.add(skull);
  // ほほのふくらみ
  for (const sx of [-1, 1]) {
    const ch = toonMesh(sphere(0.085, 1, 0.8, 0.9, 20), fur);
    ch.position.set(sx * 0.17, -0.07, 0.11);
    head.add(ch);
  }
  // 耳
  const earGeo = lathe(smoothProfile([[0.0, 0.0], [0.092, 0.0], [0.08, 0.07], [0.045, 0.13], [0.0, 0.17]], 14), 24);
  const earIn = lathe(smoothProfile([[0.0, 0.0], [0.06, 0.0], [0.05, 0.05], [0.028, 0.095], [0.0, 0.12]], 10), 20);
  const ears: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const e = new THREE.Group();
    e.position.set(sx * 0.14, 0.13, 0.0);
    e.rotation.set(-0.15, 0, sx * -0.35);
    const o = toonMesh(earGeo, fur, 0.009, LN);
    o.scale.z = 0.45;
    e.add(o);
    const inner = toonMesh(earIn, pinkMat);
    inner.scale.z = 0.4;
    inner.position.set(0, 0.01, 0.025);
    e.add(inner);
    head.add(e);
    ears.push(e);
  }
  // サングラス（レンズは艶あり。グロー対象）
  const lensMat = new THREE.MeshStandardMaterial({ color: "#1a2052", metalness: 0.7, roughness: 0.12, emissive: "#6d8dff", emissiveIntensity: 0.22 });
  const frameMat = toon({ color: "#ffd36e", rim: "#fff2c0" });
  const glasses = new THREE.Group();
  glasses.position.set(0, 0.02, 0.19);
  for (const sx of [-1, 1]) {
    const lens = new THREE.Mesh(sphere(0.082, 1.05, 0.85, 0.28, 32), lensMat);
    lens.position.set(sx * 0.1, 0, 0);
    lens.castShadow = true;
    glasses.add(lens);
    const rimM = toonMesh(new THREE.TorusGeometry(0.083, 0.011, 12, 40).scale(1.06, 0.88, 1), frameMat);
    rimM.position.set(sx * 0.1, 0, 0.012);
    glasses.add(rimM);
    // 反射のきらり
    const glint = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3, 3) }));
    glint.position.set(sx * 0.1 - 0.03, 0.03, 0.03);
    glasses.add(glint);
    const arm = toonMesh(new THREE.CylinderGeometry(0.007, 0.007, 0.17, 8), frameMat);
    arm.rotation.set(Math.PI / 2, 0, 0);
    arm.position.set(sx * 0.2, 0.0, -0.075);
    arm.rotation.z = sx * 0.12;
    glasses.add(arm);
  }
  const bridge = toonMesh(new THREE.CylinderGeometry(0.008, 0.008, 0.06, 8), frameMat);
  bridge.rotation.z = Math.PI / 2;
  bridge.position.set(0, 0.015, 0.005);
  glasses.add(bridge);
  head.add(glasses);
  // 鼻と口
  const nose = toonMesh(sphere(0.022, 1.2, 0.8, 0.8, 14), pinkMat);
  nose.position.set(0, -0.075, 0.222);
  head.add(nose);
  const mouthMat = toon({ color: "#ffb0c8", rim: null });
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, -0.098, 0.22), new THREE.Vector3(sx * 0.018, -0.118, 0.218), new THREE.Vector3(sx * 0.045, -0.115, 0.21)]), 8, 0.0045, 6),
      mouthMat,
    );
    head.add(m);
  }
  // ひげ
  const whiskerMat = new THREE.MeshBasicMaterial({ color: "#d9ccff" });
  for (const sx of [-1, 1]) {
    for (const k of [-1, 0, 1]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0012, 0.2, 5), whiskerMat);
      w.position.set(sx * 0.2, -0.085 + k * 0.025, 0.17);
      w.rotation.set(0.1, sx * 0.4, Math.PI / 2 + k * 0.18 * sx);
      head.add(w);
    }
  }
  // 首輪と鈴
  const collar = toonMesh(new THREE.TorusGeometry(0.16, 0.017, 10, 40).rotateX(Math.PI / 2), pinkMat, 0.004, LN);
  collar.position.set(0, 0.5, 0.02);
  collar.scale.set(1.0, 1, 0.92);
  root.add(collar);
  const bell = toonMesh(sphere(0.03, 1, 1, 1, 16), toon({ color: "#ffd36e", rim: "#fff6cf", emissive: "#ffcf5a", emissiveIntensity: 0.25 }), 0.004, LN);
  bell.position.set(0, 0.47, 0.19);
  root.add(bell);

  // しっぽ：毎フレーム曲線を更新して作り直す（細い管なので軽い）
  const tailMat = fur;
  const tailGroup = new THREE.Group();
  root.add(tailGroup);
  let tail: THREE.Mesh | null = null;
  const tailCurve = (t: number): THREE.CatmullRomCurve3 => {
    const pts: THREE.Vector3[] = [];
    const n = 8;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const sway = Math.sin(t * 1.6 - u * 2.2) * 0.12 * u;
      pts.push(new THREE.Vector3(0.1 + u * 0.28 + sway * 0.5, 0.05 + Math.sin(u * 2.4) * 0.09 + u * u * 0.45 - u * 0.0, -0.16 - u * 0.2 + sway));
    }
    return new THREE.CatmullRomCurve3(pts);
  };
  const rebuildTail = (t: number): void => {
    if (tail) {
      tail.geometry.dispose();
      tailGroup.remove(tail);
    }
    const curve = tailCurve(t);
    const geo = new THREE.TubeGeometry(curve, 28, 0.045, 12);
    // しっぽの先をほそく
    const p = geo.attributes.position as THREE.BufferAttribute;
    const ring = 13;
    for (let i = 0; i < p.count; i++) {
      const seg = Math.floor(i / ring);
      const u = seg / 28;
      const c = curve.getPointAt(Math.min(1, u));
      const k = 0.45 + 0.55 * Math.sin(Math.min(1, (1 - u) * 1.15 + 0.1) * Math.PI * 0.5);
      p.setXYZ(i, c.x + (p.getX(i) - c.x) * k, c.y + (p.getY(i) - c.y) * k, c.z + (p.getZ(i) - c.z) * k);
    }
    geo.computeVertexNormals();
    tail = toonMesh(geo, tailMat, 0.009, LN);
    tailGroup.add(tail);
  };
  rebuildTail(0);

  const st = { next: 0, ear: 0 };
  return {
    root,
    focus: new THREE.Vector3(0, 0.5, 0),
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
      ears[0].rotation.z = 0.35 - tw * 0.18;
      ears[1].rotation.z = -0.35;
    },
  };
}
