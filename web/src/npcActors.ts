/**
 * ヒロインの 3D アクター。core.npc（NpcDirector）の actorSpawned / actorDespawned / goalChanged に従って出し入れし、歩かせる。
 * 出口に着いたら reachedExit、作業位置に着いたら reachedPoint を返す。
 */
import * as THREE from "three";
import type { Core, Goal, SpawnInfo } from "./core";
import { buildHeroineFor, type Character, type FaceVariant, type HeroineLook } from "./characters";
import { walkable, type AreaView } from "./areas/types";

/** ヒロインごとの顔の案（見分けがつくように割り振る）。 */
export const FACE_OF: Record<string, FaceVariant> = { claude: "a", codex: "c", gemini: "b", pi: "a" };

const WALK_SPEED = 1.7;
const STUCK_LIMIT = 4.0;

interface Actor {
  id: string;
  ch: Character;
  goal: Goal;
  yaw: number;
  speed: number;
  target: THREE.Vector2 | null;
  wait: number;
  stuck: number;
  reported: boolean;
}

export class NpcActors {
  private readonly actors = new Map<string, Actor>();
  private area: AreaView | null = null;
  private readonly group = new THREE.Group();
  /** 主人公の位置（毎フレーム main が渡す） */
  readonly player = new THREE.Vector3();

  constructor(
    private readonly core: Core,
    parent: THREE.Object3D,
  ) {
    parent.add(this.group);
    const ev = core.npc.events;
    ev.on("actorSpawned", (info) => this.spawn(info));
    ev.on("actorDespawned", (id) => this.despawn(id));
    ev.on("goalChanged", (id, goal) => this.setGoal(id, goal));
    core.npc.nearPlayer = (id) => this.distToPlayer(id) < 2.6;
  }

  setArea(a: AreaView | null): void {
    this.area = a;
  }

  ids(): string[] {
    return [...this.actors.keys()];
  }

  has(id: string): boolean {
    return this.actors.has(id);
  }

  position(id: string): THREE.Vector3 | null {
    return this.actors.get(id)?.ch.root.position ?? null;
  }

  distToPlayer(id: string): number {
    const p = this.position(id);
    return p ? Math.hypot(p.x - this.player.x, p.z - this.player.z) : Infinity;
  }

  /** 画面から消す前に、全員の位置を core に知らせる。 */
  reportAll(): void {
    for (const a of this.actors.values()) {
      const p = a.ch.root.position;
      this.core.npc.reportPosition(a.id, [p.x, p.y, p.z]);
    }
  }

  /** 全員を片付ける（director にはすでに伝わっている前提）。 */
  clear(): void {
    for (const id of [...this.actors.keys()]) this.despawn(id);
  }

  // ---------------------------------------------------------------- 出し入れ

  private spawn(info: SpawnInfo): void {
    const area = this.area;
    if (!area || area.id !== info.areaId) return;
    this.despawn(info.id);
    const def = this.core.npc.defOf(info.id);
    const look = ((def as unknown as { look?: HeroineLook }).look ?? {}) as HeroineLook;
    const ch = buildHeroineFor(FACE_OF[info.id] ?? "a", look);
    let x: number;
    let z: number;
    let yaw = 0;
    if (info.pos) {
      x = info.pos[0];
      z = info.pos[2];
    } else if (info.entry && area.spawns[info.entry]) {
      const s = area.spawns[info.entry]!;
      x = s.x;
      z = s.z;
      yaw = s.yaw;
    } else {
      const p = this.randomPoint(area);
      x = p[0];
      z = p[1];
    }
    [x, z] = this.nearestWalkable(area, x, z);
    ch.root.position.set(x, area.groundY(x, z), z);
    ch.root.rotation.y = yaw;
    ch.root.traverse((o) => {
      o.castShadow = true;
    });
    this.group.add(ch.root);
    this.actors.set(info.id, { id: info.id, ch, goal: { key: "hold", kind: "hold" }, yaw, speed: 0, target: null, wait: 0, stuck: 0, reported: false });
  }

  private despawn(id: string): void {
    const a = this.actors.get(id);
    if (!a) return;
    this.group.remove(a.ch.root);
    this.actors.delete(id);
  }

  private setGoal(id: string, goal: Goal): void {
    const a = this.actors.get(id);
    if (!a) return;
    a.goal = goal;
    a.target = null;
    a.wait = 0;
    a.stuck = 0;
    a.reported = false;
  }

  // ---------------------------------------------------------------- 歩き

  update(dt: number, t: number): void {
    const area = this.area;
    for (const a of this.actors.values()) {
      let moving = 0;
      if (area) moving = this.step(a, area, dt);
      a.speed = moving;
      a.ch.update(dt, t, moving);
    }
  }

  private step(a: Actor, area: AreaView, dt: number): number {
    const p = a.ch.root.position;
    const g = a.goal;
    let tx: number | null = null;
    let tz: number | null = null;
    let arrive = 0.3;
    switch (g.kind) {
      case "hold":
        return 0;
      case "player":
        tx = this.player.x;
        tz = this.player.z;
        arrive = 1.5;
        break;
      case "exit": {
        const ex = area.exits.find((e) => e.node === g.exit);
        if (!ex) {
          if (!a.reported) {
            a.reported = true;
            this.core.npc.reachedExit(a.id);
          }
          return 0;
        }
        tx = ex.x;
        tz = ex.z;
        arrive = Math.max(0.35, ex.r * 0.7);
        break;
      }
      case "work":
        tx = g.pos[0];
        tz = g.pos[2];
        arrive = 0.3;
        break;
      case "wander": {
        if (a.wait > 0) {
          a.wait -= dt;
          return 0;
        }
        if (!a.target) {
          const q = this.randomPoint(area, g.rects);
          a.target = new THREE.Vector2(q[0], q[1]);
        }
        tx = a.target.x;
        tz = a.target.y;
        break;
      }
    }
    const dx = tx - p.x;
    const dz = tz - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= arrive) {
      this.onArrive(a, g, dx, dz);
      return 0;
    }
    const speed = g.kind === "player" ? WALK_SPEED * 1.25 : WALK_SPEED;
    const stepLen = Math.min(speed * dt, dist);
    let ux = dx / dist;
    let uz = dz / dist;
    // 詰まったときは横へ回り込む
    if (a.stuck > 0.5) {
      const ang = (a.stuck % 1.6 < 0.8 ? 1 : -1) * Math.min(1.4, a.stuck * 0.5);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      [ux, uz] = [ux * c - uz * s, ux * s + uz * c];
    }
    const nx = p.x + ux * stepLen;
    const nz = p.z + uz * stepLen;
    let moved = false;
    for (const [cx, cz] of [
      [nx, nz],
      [nx, p.z],
      [p.x, nz],
    ] as const) {
      if (walkable(area, cx, cz, 0.2) || (g.kind === "exit" && area.inside(cx, cz) && Math.hypot(cx - tx, cz - tz) < dist)) {
        p.x = cx;
        p.z = cz;
        moved = true;
        break;
      }
    }
    if (moved) a.stuck = Math.max(0, a.stuck - dt * 0.5);
    else a.stuck += dt;
    if (a.stuck > STUCK_LIMIT) {
      // 行き詰まり：目的地に着いたことにする
      a.stuck = 0;
      if (g.kind === "wander") a.target = null;
      else this.onArrive(a, g, 0, 0);
      return 0;
    }
    p.y = area.groundY(p.x, p.z);
    const want = Math.atan2(ux, uz);
    let d = want - a.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    a.yaw += d * Math.min(1, dt * 10);
    a.ch.root.rotation.y = a.yaw;
    return moved ? speed : 0;
  }

  private onArrive(a: Actor, g: Goal, dx: number, dz: number): void {
    switch (g.kind) {
      case "exit":
        if (!a.reported) {
          a.reported = true;
          this.core.npc.reachedExit(a.id);
        }
        break;
      case "work": {
        const p = a.ch.root.position;
        this.faceToward(a, g.look[0] - p.x, g.look[2] - p.z);
        if (!a.reported) {
          a.reported = true;
          this.core.npc.reachedPoint(a.id);
        }
        break;
      }
      case "player":
        this.faceToward(a, this.player.x - a.ch.root.position.x, this.player.z - a.ch.root.position.z);
        break;
      case "wander":
        a.target = null;
        a.wait = 2 + Math.random() * 4;
        break;
      default:
        void dx;
        void dz;
    }
  }

  private faceToward(a: Actor, dx: number, dz: number): void {
    if (Math.hypot(dx, dz) < 1e-3) return;
    const want = Math.atan2(dx, dz);
    let d = want - a.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    a.yaw += d * 0.25;
    a.ch.root.rotation.y = a.yaw;
  }

  // ---------------------------------------------------------------- 場所選び

  private randomPoint(area: AreaView, rects?: readonly (readonly number[])[]): [number, number] {
    const rs = rects && rects.length > 0 ? rects : this.core.graph.wanderRects(area.id);
    for (let i = 0; i < 30; i++) {
      const r = rs[Math.floor(Math.random() * rs.length)]!;
      const x = r[0]! + Math.random() * (r[2]! - r[0]!);
      const z = r[1]! + Math.random() * (r[3]! - r[1]!);
      if (walkable(area, x, z, 0.4)) return [x, z];
    }
    const r = rs[0]!;
    return this.nearestWalkable(area, (r[0]! + r[2]!) / 2, (r[1]! + r[3]!) / 2);
  }

  private nearestWalkable(area: AreaView, x: number, z: number): [number, number] {
    if (walkable(area, x, z, 0.2)) return [x, z];
    for (let r = 0.5; r < 8; r += 0.5) {
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const cx = x + Math.cos(ang) * r;
        const cz = z + Math.sin(ang) * r;
        if (walkable(area, cx, cz, 0.2)) return [cx, cz];
      }
    }
    return [x, z];
  }
}
