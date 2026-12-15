import * as THREE from "three";
import { buildWorld, groundY } from "./world";
import { loadHeroine, loadCat, DEFAULT_CAT, DEFAULT_FACE, type Character, type CatVariant, type FaceVariant } from "./characters";
import { makeClouds, makeSky, makeStardust, HORIZON } from "./sky";
import { makePost } from "./post";

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = HORIZON.clone();
scene.fog = new THREE.Fog(HORIZON.clone().lerp(new THREE.Color("#e8d8f6"), 0.25), 24, 95);

// ---- 光：暖色の太陽・空の色を拾う半球光・柔らかい影
const SUN_DIR = new THREE.Vector3(-0.55, 0.62, 0.62).normalize();
const sun = new THREE.DirectionalLight("#ffe9c9", 1.35);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -14;
sun.shadow.camera.right = 14;
sun.shadow.camera.top = 14;
sun.shadow.camera.bottom = -14;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 60;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.04;
sun.shadow.radius = 5;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight("#cfd8ff", "#ffd9d2", 0.8);
scene.add(hemi);

const sky = makeSky(SUN_DIR);
scene.add(sky);
const clouds = makeClouds();
scene.add(clouds);

// 金属のレンズに映す環境（空だけ）
{
  const pm = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(makeSky(SUN_DIR));
  scene.environment = pm.fromScene(envScene, 0.02).texture;
  scene.environmentIntensity = 0.3;
}

const world = buildWorld();
scene.add(world.root);

const dust = makeStardust();
scene.add(dust);

// ---- キャラクター
// 案の切り替え：?cat=a|b|c&face=a|b|c（開発中は window.__setCat('b') / __setFace('c') でも）
const qs = new URLSearchParams(location.search);
const pick = <T extends string>(v: string | null, ok: readonly string[], d: T): T => (v && ok.includes(v) ? (v as T) : d);
const CATS = ["a", "b", "c"] as const;
const FACES = ["a", "b", "c"] as const;
let heroine: Character = await loadHeroine(pick(qs.get("face"), FACES, DEFAULT_FACE) as FaceVariant);
let cat: Character = await loadCat(pick(qs.get("cat"), CATS, DEFAULT_CAT) as CatVariant);
let player = heroine.root;
player.position.set(0.9, groundY(0.9, 3.4), 3.4);
scene.add(player);
cat.root.position.set(-1.7, groundY(-1.7, 1.9), 1.9);
cat.root.rotation.y = 0.55;
scene.add(cat.root);

// ---- カメラ（長めのレンズで箱庭らしく）
const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 400);
const orbit = { yaw: 0.0, pitch: 0.34, dist: 7.6 };
let viewOverride: { pos: THREE.Vector3; look: THREE.Vector3; fov: number } | null = null;
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();

const post = makePost(renderer, scene, camera);
function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const pr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h);
  post.setSize(w, h, pr);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ---- 操作
const keys = new Set<string>();
window.addEventListener("keydown", (e) => keys.add(e.code));
window.addEventListener("keyup", (e) => keys.delete(e.code));
let dragging = false;
window.addEventListener("pointerdown", (e) => {
  if (e.button === 2 || e.button === 0) dragging = true;
});
window.addEventListener("pointerup", () => (dragging = false));
window.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  orbit.yaw -= e.movementX * 0.006;
  orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + e.movementY * 0.004, 0.08, 0.9);
});
window.addEventListener("contextmenu", (e) => e.preventDefault());
window.addEventListener("wheel", (e) => (orbit.dist = THREE.MathUtils.clamp(orbit.dist + e.deltaY * 0.005, 3.5, 14)));

const vel = new THREE.Vector3();
let facing = Math.PI;
const hb = world.house.blocker;
function stepPlayer(dt: number): number {
  let ix = 0;
  let iz = 0;
  if (keys.has("KeyW") || keys.has("ArrowUp")) iz -= 1;
  if (keys.has("KeyS") || keys.has("ArrowDown")) iz += 1;
  if (keys.has("KeyA") || keys.has("ArrowLeft")) ix -= 1;
  if (keys.has("KeyD") || keys.has("ArrowRight")) ix += 1;
  if (keys.has("KeyQ")) orbit.yaw += dt * 1.6;
  if (keys.has("KeyE")) orbit.yaw -= dt * 1.6;
  const dir = new THREE.Vector3(ix, 0, iz);
  if (dir.lengthSq() > 0) {
    dir.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), orbit.yaw);
    vel.lerp(dir.multiplyScalar(2.6), Math.min(1, dt * 10));
  } else {
    vel.lerp(new THREE.Vector3(), Math.min(1, dt * 10));
  }
  const nx = player.position.x + vel.x * dt;
  const nz = player.position.z + vel.z * dt;
  const worldZ = nz + 6 - 6; // 家の座標は z=-6 が中心
  void worldZ;
  const inHouse = nx > hb.minX && nx < hb.maxX && nz > hb.minZ - 6 && nz < hb.maxZ - 6;
  if (!inHouse && Math.abs(nx) < 11.4 && nz < 8.1 + 0 && nz > -14) {
    player.position.x = nx;
    player.position.z = nz;
  } else if (!inHouse && nz >= 8.1 && nz < 24 && Math.abs(nx - 0.7) < 2.0) {
    // 門のところは通れる
    player.position.x = nx;
    player.position.z = nz;
  }
  player.position.y = groundY(player.position.x, player.position.z);
  const speed = vel.length();
  if (speed > 0.15) {
    const target = Math.atan2(vel.x, vel.z);
    let d = target - facing;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    facing += d * Math.min(1, dt * 12);
    player.rotation.y = facing;
  }
  return speed;
}

function updateCamera(dt: number): void {
  if (viewOverride) {
    camera.position.copy(viewOverride.pos);
    camera.lookAt(viewOverride.look);
    if (camera.fov !== viewOverride.fov) {
      camera.fov = viewOverride.fov;
      camera.updateProjectionMatrix();
    }
    return;
  }
  if (camera.fov !== 34) {
    camera.fov = 34;
    camera.updateProjectionMatrix();
  }
  const target = player.position.clone().add(new THREE.Vector3(0, 0.75, 0));
  const off = new THREE.Vector3(Math.sin(orbit.yaw) * Math.cos(orbit.pitch), Math.sin(orbit.pitch), Math.cos(orbit.yaw) * Math.cos(orbit.pitch)).multiplyScalar(orbit.dist);
  const want = target.clone().add(off);
  camPos.lerp(want, Math.min(1, dt * 6));
  camLook.lerp(target, Math.min(1, dt * 8));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}
camPos.copy(player.position).add(new THREE.Vector3(0, 3, 7.6));
camLook.copy(player.position).add(new THREE.Vector3(0, 0.75, 0));

// ---- ループ
const clock = new THREE.Clock();
let time = 0;
let frozen = false;
function frame(): void {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!frozen) time += dt;
  const speed = stepPlayer(dt);
  heroine.update(dt, time, speed);
  cat.update(dt, time, 0);
  world.update(time);
  dust.tick(time, player.position);
  (clouds.userData.update as (t: number) => void)(time);
  // 太陽は影を主人公のまわりに追従させる
  sun.position.copy(player.position).addScaledVector(SUN_DIR, 30);
  sun.target.position.copy(player.position);
  sky.position.copy(camera.position);
  updateCamera(dt);
  post.render();
}
renderer.setAnimationLoop(frame);

// ---- 画面写真（開発用）：?shot で自動撮影、または window.__shoot(name, view)
const VIEWS: Record<string, () => { pos: THREE.Vector3; look: THREE.Vector3; fov: number }> = {
  wide: () => ({ pos: new THREE.Vector3(6.2, 4.4, 15.5), look: new THREE.Vector3(-0.2, 2.1, -2.5), fov: 36 }),
  heroine: () => {
    const p = player.position;
    return { pos: p.clone().add(new THREE.Vector3(1.5, 1.35, 3.1)), look: p.clone().add(new THREE.Vector3(0, 0.88, 0)), fov: 30 };
  },
  cat: () => {
    const p = cat.root.position;
    return { pos: p.clone().add(new THREE.Vector3(-0.1, 0.9, 2.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.55)), look: p.clone().add(new THREE.Vector3(0, 0.58, 0)), fov: 26 };
  },
  // 顔の寄り：案の見比べ用
  catface: () => {
    const p = cat.root.position;
    return { pos: p.clone().add(new THREE.Vector3(-0.05, 0.7, 2.4).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.5)), look: p.clone().add(new THREE.Vector3(0, 0.4, 0)), fov: 24 };
  },
  face: () => {
    const p = player.position;
    return { pos: p.clone().add(new THREE.Vector3(-0.9, 1.2, 2.4)), look: p.clone().add(new THREE.Vector3(0, 0.98, 0)), fov: 24 };
  },
};
type W = typeof window & {
  __shoot: (name: string, view?: string, w?: number, h?: number) => Promise<string>;
  __view: (view?: string) => void;
  __frozen: (f: boolean) => void;
  __setCat: (v: string) => Promise<string>;
  __setFace: (v: string) => Promise<string>;
  __compose: (left: string, right: string, name: string) => Promise<string>;
};
// 案の入れ替え（ページを読み込み直さずに見比べるための開発用）
(window as W).__setCat = async (v) => {
  const old = cat.root;
  cat = await loadCat(v as CatVariant);
  cat.root.position.copy(old.position);
  cat.root.rotation.copy(old.rotation);
  scene.remove(old);
  scene.add(cat.root);
  return "cat=" + v;
};
(window as W).__setFace = async (v) => {
  const old = heroine.root;
  heroine = await loadHeroine(v as FaceVariant);
  player = heroine.root;
  player.position.copy(old.position);
  player.rotation.copy(old.rotation);
  scene.remove(old);
  scene.add(player);
  return "face=" + v;
};
// 2 枚の撮影画像を左右に並べて 1 枚にする（直す前／直した後）
(window as W).__compose = async (left, right, name) => {
  const load = (u: string): Promise<HTMLImageElement> =>
    new Promise((ok, ng) => {
      const im = new Image();
      im.onload = () => ok(im);
      im.onerror = () => ng(new Error(u));
      im.src = u;
    });
  const [a, b] = await Promise.all([load(left), load(right)]);
  const c = document.createElement("canvas");
  c.width = a.width + b.width + 12;
  c.height = Math.max(a.height, b.height);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(a, 0, 0);
  g.drawImage(b, a.width + 12, 0);
  const res = await fetch("/__save-shot?name=" + encodeURIComponent(name), { method: "POST", body: c.toDataURL("image/png") });
  return `${name}: ${res.status}`;
};
(window as W).__view = (v) => {
  viewOverride = v && VIEWS[v] ? VIEWS[v]() : null;
  // 顔の寄りでは星屑の粒がレンズの前を横切ってにじむので隠す（開発用の撮影のみ）
  dust.visible = !(v === "face" || v === "catface");
};
(window as W).__frozen = (f) => (frozen = f);
(window as W).__shoot = async (name, view, w = 1600, h = 900) => {
  const prevW = window.innerWidth;
  const prevH = window.innerHeight;
  void prevW;
  void prevH;
  (window as W).__view(view);
  renderer.setPixelRatio(1);
  renderer.setSize(w, h);
  post.setSize(w, h, 1);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  updateCamera(0.016);
  // 数フレーム回してから撮る（ブルーム等のバッファが落ち着くように）
  for (let i = 0; i < 3; i++) post.render();
  post.render();
  const data = renderer.domElement.toDataURL("image/png");
  const res = await fetch("/__save-shot?name=" + encodeURIComponent(name), { method: "POST", body: data });
  resize();
  (window as W).__view(undefined);
  return `${name}: ${res.status} ${data.length}`;
};
