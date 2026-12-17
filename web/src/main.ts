import * as THREE from "three";
import { loadHeroine, loadCat, DEFAULT_CAT, DEFAULT_FACE, type Character, type CatVariant, type FaceVariant } from "./characters";
import { makeClouds, makeSky, makeStardust, HORIZON } from "./sky";
import { makePost } from "./post";
import { createCore } from "./core";
import { mountUi } from "./ui";
import type { Ui, UiHost, Spot } from "./ui/types";
import type { AreaView } from "./areas/types";
import { walkable } from "./areas/types";
import { buildHomeExterior, buildHomeInterior } from "./areas/home";
import { buildTown } from "./areas/town";
import { buildForest, buildPond, buildWaterfall, buildSnow } from "./areas/nature";
import { NpcActors, FACE_OF } from "./npcActors";
import { buildHeroineFor } from "./characters";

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


const dust = makeStardust();
scene.add(dust);

// ---- core とセーブ
const core = createCore();
const loaded = core.state.load();
if (!loaded) core.state.newGame();

// ---- キャラクター
// 既定は設定画どおり（s）。旧い案は ?cat=a|b|c&face=a|b|c（開発中は window.__setCat('b') / __setFace('c') でも）
const qs = new URLSearchParams(location.search);
const pick = <T extends string>(v: string | null, ok: readonly string[], d: T): T => (v && ok.includes(v) ? (v as T) : d);
const CATS = ["a", "b", "c", "s"] as const;
const FACES = ["a", "b", "c", "s"] as const;
let heroine: Character = await loadHeroine(pick(qs.get("face"), FACES, DEFAULT_FACE) as FaceVariant);
let cat: Character = await loadCat(pick(qs.get("cat"), CATS, DEFAULT_CAT) as CatVariant);
let player = heroine.root;
scene.add(player);
scene.add(cat.root);
const CAT_POS = { x: -1.7, z: 1.9 };
cat.root.rotation.y = 0.55;
cat.root.visible = false;
/** 肩にのったときの猫の大きさ（設定画では主人公の頭ほど） */
const CAT_SHOULDER_SCALE = 0.38;
let forceMount: boolean | null = null; // 開発用：撮影のために肩にのせる／おろす
/**
 * 黒猫の置き場所：名前を聞いたあと（チュートリアル完了）は主人公の左肩、まだなら庭の「猫」の場所。
 * core の house の流れ（猫に名前を伝える）は変えない：場所（spot "cat"）は home_exterior のまま。
 */
function placeCat(): void {
  const mount = heroine.catMount;
  const onShoulder = !!mount && (forceMount ?? core.house.isRegistered());
  cat.setMounted?.(onShoulder);
  if (onShoulder && mount) {
    mount.add(cat.root);
    cat.root.position.set(0.0, 0, 0);
    cat.root.rotation.set(0, 0.2, 0);
    cat.root.scale.setScalar(CAT_SHOULDER_SCALE);
    cat.root.visible = true;
  } else {
    scene.add(cat.root);
    cat.root.scale.setScalar(1);
    cat.root.rotation.set(0, 0.55, 0);
    cat.root.visible = area?.id === "home_exterior";
    cat.root.position.set(CAT_POS.x, area ? area.groundY(CAT_POS.x, CAT_POS.z) : 0, CAT_POS.z);
  }
}

const actors = new NpcActors(core, scene);

// ---- エリア
const BUILDERS: Record<string, () => AreaView> = {
  home_interior: buildHomeInterior,
  home_exterior: buildHomeExterior,
  town: buildTown,
  forest: buildForest,
  pond: buildPond,
  waterfall: buildWaterfall,
  snow_mountain: buildSnow,
};
const areaCache = new Map<string, AreaView>();
function getArea(id: string): AreaView {
  let a = areaCache.get(id);
  if (!a) {
    a = BUILDERS[id]!();
    areaCache.set(id, a);
  }
  return a;
}
let area: AreaView | null = null;
let transitioning = false;
let exitArmed = false;
let armAt = 0;
let inputEnabled = true;

// ---- カメラ（長めのレンズで箱庭らしく）
const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 400);
const orbit = { yaw: 0.0, pitch: 0.34, dist: 7.6 };
let anchor: THREE.Vector3 | null = null;
let customView: { pos: THREE.Vector3; look: THREE.Vector3; fov: number } | null = null;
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

// ---- 暗転
const fade = document.createElement("div");
fade.style.cssText = "position:fixed;inset:0;background:#2a2140;opacity:0;pointer-events:none;transition:opacity .3s;z-index:5;display:flex;align-items:center;justify-content:center;color:#fff;font:600 22px system-ui,'Noto Sans JP',sans-serif;letter-spacing:.2em";
document.body.appendChild(fade);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const keys = new Set<string>();
let facing = Math.PI;
const vel = new THREE.Vector3();
// ---- UI
const ui: Ui = mountUi(core, {
  setInputEnabled(on) {
    inputEnabled = on;
    if (!on) keys.clear();
  },
  currentAreaId: () => area?.id ?? "",
  async teleport(areaId, spawnId) {
    // 暗転の途中は enterArea が何もしないので、動けなかったと返す（巻物は core が返す）
    if (transitioning || !BUILDERS[areaId] || !getArea(areaId).spawns[spawnId]) return false;
    await enterArea(areaId, spawnId, { teleport: true });
    return true;
  },
} satisfies UiHost);
core.house.events.on("nameRegistered", () => placeCat());
core.npc.canStartInteraction = ((orig) => () => orig() && inputEnabled && !transitioning)(core.npc.canStartInteraction);

const PER_AREA_CAM: Record<string, { pitch: number; dist: number }> = {
  home_interior: { pitch: 0.62, dist: 9.5 },
};

/** エリアへ入る。from のエリアは片付け、spawnId の位置に主人公を置く。 */
async function enterArea(id: string, spawnId: string, o: { fade?: boolean; teleport?: boolean; pos?: [number, number] } = {}): Promise<void> {
  if (transitioning) return;
  transitioning = true;
  const doFade = o.fade !== false;
  if (doFade) {
    fade.textContent = core.graph.areaName(id);
    fade.style.opacity = "1";
    await sleep(320);
  }
  if (area) {
    actors.reportAll();
    core.npc.onAreaLeaving();
    core.quests.onAreaLeaving();
    actors.clear();
    scene.remove(area.root);
  }
  const next = getArea(id);
  area = next;
  scene.add(next.root);
  actors.setArea(next);
  const sp = next.spawns[spawnId] ?? Object.values(next.spawns)[0]!;
  let x = sp.x;
  let z = sp.z;
  let yaw = sp.yaw;
  if (o.pos && walkable(next, o.pos[0], o.pos[1], 0.3)) {
    [x, z] = o.pos;
  }
  vel.set(0, 0, 0);
  player.position.set(x, next.groundY(x, z), z);
  facing = yaw;
  player.rotation.y = yaw;
  placeCat();
  const pc = PER_AREA_CAM[id] ?? { pitch: 0.34, dist: 7.6 };
  orbit.pitch = pc.pitch;
  orbit.dist = pc.dist;
  orbit.yaw = 0;
  camPos.copy(player.position).add(new THREE.Vector3(0, 3, orbit.dist));
  camLook.copy(player.position).add(new THREE.Vector3(0, 0.75, 0));
  actors.player.copy(player.position);
  exitArmed = false;
  armAt = time + 0.8;
  core.state.setFlag("player_area", id);
  core.state.setFlag("player_x", x);
  core.state.setFlag("player_z", z);
  core.npc.setPlayerArea(id);
  if (o.teleport) core.npc.onTeleported(id);
  core.quests.onAreaChanged(id, [x, z]);
  core.state.save();
  if (doFade) {
    await sleep(60);
    fade.style.opacity = "0";
  }
  transitioning = false;
}

// ---- 操作
const typing = (e: Event): boolean => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
};
let interactQueued = false;
window.addEventListener("keydown", (e) => {
  if (typing(e)) return;
  if (!inputEnabled) return;
  keys.add(e.code);
  if (e.code === "KeyE" && !e.repeat) interactQueued = true;
});
window.addEventListener("keyup", (e) => keys.delete(e.code));
window.addEventListener("blur", () => keys.clear());
let dragging = false;
window.addEventListener("pointerdown", (e) => {
  if (!inputEnabled) return;
  const t = e.target as HTMLElement | null;
  if (t && t !== renderer.domElement) return;
  if (e.button === 2 || e.button === 0) dragging = true;
});
window.addEventListener("pointerup", () => (dragging = false));
window.addEventListener("pointermove", (e) => {
  if (!dragging || !inputEnabled) return;
  orbit.yaw -= e.movementX * 0.006;
  orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + e.movementY * 0.004, 0.08, 1.1);
});
window.addEventListener("contextmenu", (e) => e.preventDefault());
window.addEventListener("wheel", (e) => {
  if (!inputEnabled) return;
  const t = e.target as HTMLElement | null;
  if (t && t !== renderer.domElement) return;
  orbit.dist = THREE.MathUtils.clamp(orbit.dist + e.deltaY * 0.005, 3.5, 16);
});

const UP = new THREE.Vector3(0, 1, 0);
function stepPlayer(dt: number): number {
  const a = area;
  if (!a) return 0;
  let ix = 0;
  let iz = 0;
  const live = inputEnabled && !transitioning;
  if (live) {
    if (keys.has("KeyW") || keys.has("ArrowUp")) iz -= 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) iz += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) ix -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) ix += 1;
    if (keys.has("KeyQ")) orbit.yaw += dt * 1.6;
    if (keys.has("KeyR")) orbit.yaw -= dt * 1.6;
  }
  const dir = new THREE.Vector3(ix, 0, iz);
  if (dir.lengthSq() > 0) {
    dir.normalize().applyAxisAngle(UP, orbit.yaw);
    vel.lerp(dir.multiplyScalar(2.6), Math.min(1, dt * 10));
  } else {
    vel.lerp(new THREE.Vector3(), Math.min(1, dt * 10));
  }
  const p = player.position;
  const nx = p.x + vel.x * dt;
  const nz = p.z + vel.z * dt;
  if (walkable(a, nx, nz)) {
    p.x = nx;
    p.z = nz;
  } else if (walkable(a, nx, p.z)) p.x = nx;
  else if (walkable(a, p.x, nz)) p.z = nz;
  p.y = a.groundY(p.x, p.z);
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

// ---- 近くのもの（調べる場所・ヒロイン）
type Target = { kind: "spot"; spot: Spot; text: string } | { kind: "talk"; id: string; text: string };
let target: Target | null = null;
let hintShown: string | null = null;
function findTarget(): Target | null {
  if (!area || transitioning || !inputEnabled || ui.isOpen()) return null;
  const p = player.position;
  let best: Target | null = null;
  let bestD = Infinity;
  for (const s of area.spots) {
    const d = Math.hypot(p.x - s.x, p.z - s.z);
    if (d < s.r && d < bestD) {
      bestD = d;
      best = { kind: "spot", spot: s.spot, text: `E：${s.label}` };
    }
  }
  for (const id of actors.ids()) {
    const d = actors.distToPlayer(id);
    if (d < 2.0 && d < bestD + 0.5) {
      bestD = d;
      best = { kind: "talk", id, text: `E：${core.npc.heroineName(id)}に話しかける` };
    }
  }
  return best;
}

function checkExits(): void {
  if (!area || transitioning) return;
  const p = player.position;
  let inside = false;
  for (const e of area.exits) {
    if (Math.hypot(p.x - e.x, p.z - e.z) < e.r) {
      inside = true;
      if (exitArmed && time > armAt) {
        const spawn = core.graph.arriveSpawn(area.id, e.to);
        void enterArea(e.to, spawn);
        return;
      }
    }
  }
  if (!inside && time > armAt) exitArmed = true;
}

// ---- 位置の保存
let saveAcc = 0;
function persist(dt: number): void {
  saveAcc += dt;
  if (saveAcc < 4 || transitioning || !area) return;
  saveAcc = 0;
  core.state.setFlag("player_x", +player.position.x.toFixed(2));
  core.state.setFlag("player_z", +player.position.z.toFixed(2));
  core.state.save();
}
window.addEventListener("pagehide", () => {
  if (!area) return;
  core.state.setFlag("player_x", +player.position.x.toFixed(2));
  core.state.setFlag("player_z", +player.position.z.toFixed(2));
  core.state.save();
});

// ---- ループ
const clock = new THREE.Clock();
let time = 0;
let frozen = false;
function frame(): void {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!frozen) time += dt;
  const speed = stepPlayer(dt);
  heroine.update(dt, time, speed);
  if (cat.root.visible) cat.update(dt, time, 0);
  if (area) area.update(time, dt, player.position);
  if (!frozen) {
    actors.player.copy(player.position);
    core.npc.advance(dt);
    actors.update(dt, time);
  }
  checkExits();
  if (interactQueued) {
    interactQueued = false;
    if (target && !ui.isOpen() && inputEnabled && !transitioning) {
      if (target.kind === "spot") ui.open(target.spot);
      else ui.talk(target.id);
    }
  }
  target = findTarget();
  const text = target?.text ?? null;
  if (text !== hintShown) {
    hintShown = text;
    ui.hint(text);
  }
  ui.update(dt);
  persist(dt);
  dust.tick(time, player.position);
  (clouds.userData.update as (t: number) => void)(time);
  // 太陽は影を主人公のまわりに追従させる
  sun.position.copy(player.position).addScaledVector(SUN_DIR, 30);
  sun.target.position.copy(player.position);
  sky.position.copy(camera.position);
  updateCamera(dt);
  post.render();
}

// ---- 開始位置
{
  const saved = String(core.state.getFlag("player_area", ""));
  const id = loaded && BUILDERS[saved] ? saved : "home_interior";
  const px = core.state.getFlag("player_x", Number.NaN);
  const pz = core.state.getFlag("player_z", Number.NaN);
  const pos = loaded && id === saved && typeof px === "number" && typeof pz === "number" && Number.isFinite(px) && Number.isFinite(pz) ? ([px, pz] as [number, number]) : undefined;
  await enterArea(id, id === "home_interior" ? "door" : (Object.keys(getArea(id).spawns)[0] ?? ""), { fade: false, pos });
}
if (!qs.has("still")) renderer.setAnimationLoop(frame); // ?still：ループを回さない（撮影用。遅い描画でも操作できる）

// ---- 画面写真（開発用）：window.__shoot(name, view)
const V3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const VIEWS: Record<string, () => { pos: THREE.Vector3; look: THREE.Vector3; fov: number }> = {
  wide: () => {
    if (area?.id === "home_exterior") return { pos: V3(6.2, 4.4, 15.5), look: V3(-0.2, 2.1, -2.5), fov: 36 };
    if (area?.id === "home_interior") return { pos: V3(0, 8.5, 12.5), look: V3(0, 0.8, 0), fov: 36 };
    const b = area!.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    return { pos: V3(cx + 5, 20, b.maxZ + 17), look: V3(cx, 0, cz + 1), fov: 40 };
  },
  heroine: () => {
    const p = player.position;
    return { pos: p.clone().add(V3(1.5, 1.35, 3.1)), look: p.clone().add(V3(0, 0.88, 0)), fov: 30 };
  },
  cat: () => {
    const p = cat.root.getWorldPosition(new THREE.Vector3());
    return { pos: p.clone().add(V3(-0.1, 0.9, 2.3).applyAxisAngle(UP, 0.55)), look: p.clone().add(V3(0, 0.58, 0)), fov: 26 };
  },
  // 顔の寄り：案の見比べ用
  catface: () => {
    const p = cat.root.getWorldPosition(new THREE.Vector3());
    return { pos: p.clone().add(V3(-0.05, 0.7, 2.4).applyAxisAngle(UP, 0.5)), look: p.clone().add(V3(0, 0.4, 0)), fov: 24 };
  },
  face: () => {
    const p = player.position;
    return { pos: p.clone().add(V3(-0.9, 1.2, 2.4)), look: p.clone().add(V3(0, 0.98, 0)), fov: 24 };
  },
  // 設定画と同じ並び：正面・3/4・横（猫のいる左肩側）・うしろ。主人公は __yaw(0)（+Z を向く）で撮る
  "sheet-front": () => sheetView(0),
  "sheet-34": () => sheetView(0.62),
  "sheet-side": () => sheetView(Math.PI / 2),
  "sheet-back": () => sheetView(Math.PI),
  // 並べた 2 人（__pair で置く）
  // 開発用：__cam で好きな位置から撮る
  custom: () => customView ?? { pos: V3(0, 1.3, 4), look: V3(0, 1, 0), fov: 28 },
  pair: () => {
    const p = player.position;
    return { pos: p.clone().add(V3(0, 1.3, 4.6)), look: p.clone().add(V3(0, 0.85, 0)), fov: 28 };
  },
};
function sheetView(a: number): { pos: THREE.Vector3; look: THREE.Vector3; fov: number } {
  const p = player.position;
  return { pos: p.clone().add(V3(Math.sin(a) * 4.4, 0.85, Math.cos(a) * 4.4)), look: p.clone().add(V3(0, 0.8, 0)), fov: 27 };
}
type W = typeof window & {
  __still: () => void;
  __tick: (n: number, dt?: number, sp?: number) => void;
  __yaw: (y: number) => void;
  __mountCat: (on: boolean | null) => void;
  __shoot: (name: string, view?: string, w?: number, h?: number) => Promise<string>;
  __view: (view?: string) => void;
  __frozen: (f: boolean) => void;
  __setCat: (v: string) => Promise<string>;
  __setFace: (v: string) => Promise<string>;
  __compose: (left: string, right: string, name: string) => Promise<string>;
  __goto: (areaId: string, spawnId?: string) => Promise<string>;
  __core: typeof core;
  __scene: THREE.Scene;
  __player: () => THREE.Vector3;
  __area: () => string;
  __actors: () => Record<string, number[]>;
  __pair: (a: string, b: string) => void;
  __pairClear: () => void;
  __blur: (a: number) => void;
  __lineup: (ids: string[], gap?: number) => void;
  __gait: (n: number, dt?: number, speed?: number) => void;
  __cam: (dx: number, dy: number, dz: number, ly: number, fov: number, lx?: number) => void;
  __ui: Ui;
  __step: (n: number, dt?: number) => void;
  __tp: (x: number, z: number) => void;
};
const dw = window as W;
dw.__still = () => renderer.setAnimationLoop(null);
dw.__tick = (n, dt = 0.05, sp = 0) => {
  for (let i = 0; i < n; i++) {
    time += dt;
    heroine.update(dt, time, 0);
    if (cat.root.visible) cat.update(dt, time, 0);
    for (const c of pairChars) c.update(dt, time, sp);
  }
};
dw.__yaw = (y) => {
  facing = y;
  player.rotation.y = y;
};
dw.__mountCat = (on) => {
  forceMount = on;
  placeCat();
};
dw.__core = core;
dw.__scene = scene;
dw.__ui = ui;
// 描画せずに NPC だけ進める（開発用の歩行テスト）
dw.__step = (n, dt = 0.05) => {
  for (let i = 0; i < n; i++) {
    actors.player.copy(player.position);
    core.npc.advance(dt);
    actors.update(dt, time);
  }
};
dw.__tp = (x, z) => player.position.set(x, area ? area.groundY(x, z) : 0, z);
dw.__player = () => player.position;
dw.__area = () => area?.id ?? "";
dw.__actors = () => Object.fromEntries(actors.ids().map((id) => [id, actors.position(id)!.toArray().map((v) => +v.toFixed(2))]));
dw.__goto = async (areaId, spawnId) => {
  if (!BUILDERS[areaId]) return "no such area";
  const sp = spawnId ?? Object.keys(getArea(areaId).spawns)[0]!;
  await enterArea(areaId, sp, { fade: false });
  return `${areaId}@${sp}`;
};
// 案の入れ替え（ページを読み込み直さずに見比べるための開発用）
dw.__setCat = async (v) => {
  cat.root.removeFromParent();
  cat = await loadCat(v as CatVariant);
  placeCat();
  return "cat=" + v;
};
dw.__setFace = async (v) => {
  const old = heroine.root;
  heroine = await loadHeroine(v as FaceVariant);
  player = heroine.root;
  player.position.copy(old.position);
  player.rotation.copy(old.rotation);
  scene.remove(old);
  scene.add(player);
  placeCat();
  return "face=" + v;
};
const pairObjs: THREE.Object3D[] = [];
const pairChars: Character[] = [];
dw.__pair = (a, b) => {
  dw.__pairClear();
  [a, b].forEach((id, i) => {
    const def = core.npc.defOf(id) as unknown as { look?: object };
    const ch = buildHeroineFor(FACE_OF[id] ?? "a", def.look ?? {});
    const p = player.position;
    ch.root.position.set(p.x + (i === 0 ? -0.55 : 0.55), p.y, p.z);
    ch.root.rotation.y = i === 0 ? 0.25 : -0.25;
    scene.add(ch.root);
    pairObjs.push(ch.root);
    pairChars.push(ch);
  });
  player.visible = false;
};
// 主人公（"player"）と NPC を横一列に並べる（開発用）。中央が主人公の位置
dw.__lineup = (ids, gap = 0.9) => {
  dw.__pairClear();
  anchor = player.position.clone();
  const p = anchor;
  let withPlayer = false;
  ids.forEach((id, i) => {
    const x = p.x + (i - (ids.length - 1) / 2) * gap;
    if (id === "player") {
      withPlayer = true;
      player.position.set(x, p.y, p.z);
      return;
    }
    const def = core.npc.defOf(id) as unknown as { look?: object };
    const ch = buildHeroineFor(FACE_OF[id] ?? "a", def.look ?? {});
    ch.root.position.set(x, p.y, p.z);
    scene.add(ch.root);
    pairObjs.push(ch.root);
    pairChars.push(ch);
  });
  player.visible = withPlayer;
};
// __lineup の NPC を歩行中の姿勢にする（n 回 update。開発用）
dw.__gait = (n, dt = 0.05, speed = 2) => {
  for (const c of pairChars) for (let i = 0; i < n; i++) c.update(dt, i * dt, speed);
};
// カメラ：主人公位置からの相対。dx,dy,dz = カメラ、lx,ly = 見る点
dw.__cam = (dx, dy, dz, ly, fov, lx = 0) => {
  const p = anchor ?? player.position;
  customView = { pos: p.clone().add(V3(dx, dy, dz)), look: p.clone().add(V3(lx, ly, 0)), fov };
};
// 上下のぼかし（チルトシフト）の強さ。撮影で全身をくっきり見せたいとき 0 にする（開発用）
dw.__blur = (a) => {
  for (const p of post.composer.passes) {
    const u = (p as unknown as { uniforms?: Record<string, { value: number }> }).uniforms;
    if (u && u.uAmount) u.uAmount.value = a;
  }
};
dw.__pairClear = () => {
  if (anchor) player.position.copy(anchor);
  anchor = null;
  for (const o of pairObjs) scene.remove(o);
  pairObjs.length = 0;
  pairChars.length = 0;
  player.visible = true;
};
// 2 枚の撮影画像を左右に並べて 1 枚にする（直す前／直した後）
dw.__compose = async (left, right, name) => {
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
dw.__view = (v) => {
  viewOverride = v && VIEWS[v] ? VIEWS[v]() : null;
  // 顔の寄りでは星屑の粒がレンズの前を横切ってにじむので隠す（開発用の撮影のみ）
  dust.visible = !(v === "face" || v === "catface");
};
dw.__frozen = (f) => (frozen = f);
dw.__shoot = async (name, view, w = 1600, h = 900) => {
  dw.__view(view);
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
  dw.__view(undefined);
  return `${name}: ${res.status} ${data.length}`;
};
