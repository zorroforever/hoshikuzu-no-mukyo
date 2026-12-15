import { AreaGraph, type WanderRect } from "./areaGraph";
import { Emitter } from "./emitter";
import type { EventBus } from "./eventBus";
import { GameState } from "./gameState";
import heroinesJson from "./data/heroines.json";
import { InteractionQueue } from "./interactionQueue";
import { Rng } from "./rng";
import { isRecord, toInt, toNum } from "./text";
import type { NpcMode, NpcRecord } from "./types";

export const ROAM: NpcMode = "ROAM";
export const TALK: NpcMode = "TALK";
export const TO_WORKSHOP: NpcMode = "TO_WORKSHOP";
export const WORK: NpcMode = "WORK";
export const TO_PLAYER: NpcMode = "TO_PLAYER";
export const ASK: NpcMode = "ASK";
export const DELIVER: NpcMode = "DELIVER";
export const MODES: readonly NpcMode[] = [ROAM, TALK, TO_WORKSHOP, WORK, TO_PLAYER, ASK, DELIVER];

/** 順番が来たあと、会話が終わってから次に話しかけに来るまでの待ち秒数。 */
export const COOLDOWN = 5;
/** autoFinish のとき、話しかけてから自動で終わるまでの秒数。 */
export const AUTO_FINISH_AFTER = 2;
const MAX_DRIVE_STEPS = 400;

type Vec3 = [number, number, number];

export interface HeroineDef {
  name: string;
  agent: string;
  roam_areas: string[];
  workshop: { area: string; pos: Vec3; look_at: Vec3 };
  look: Record<string, unknown>;
  intro: string;
  lines: string[];
}
export interface HeroinesData {
  roam_dwell: [number, number];
  heroines: Record<string, HeroineDef>;
}

/** タスクの状態（Hub から来る。ここへは setTask() で差し込む）。 */
export interface NpcTask {
  id: string;
  state: string;
  answered?: boolean;
  received?: boolean;
}

export interface Desire {
  mode: NpcMode;
  kind: string;
}

/** ヒロインの居場所・状態から決まる「アクターの目的」。描画側はこれに従って歩かせる。 */
export type Goal =
  | { key: string; kind: "hold" }
  | { key: string; kind: "player" }
  | { key: string; kind: "exit"; exit: string }
  | { key: string; kind: "work"; pos: Vec3; look: Vec3 }
  | { key: string; kind: "wander"; rects: WanderRect[] };

export interface SpawnInfo {
  id: string;
  areaId: string;
  /** 記録された位置（無ければ null）。 */
  pos: Vec3 | null;
  /** 到着した出口に対応するスポーン id（無ければ ""）。 */
  entry: string;
}

export interface TalkResult {
  id: string;
  speaker: string;
  lines: string[];
  first: boolean;
}

export interface NpcEvents {
  heroineMet: [id: string];
  interactionStarted: [id: string, kind: string];
  interactionFinished: [id: string];
  talkStarted: [id: string];
  modeChanged: [id: string, mode: NpcMode];
  /** プレイヤーのいるエリアにヒロインが現れた（描画側がアクターを出す）。 */
  actorSpawned: [info: SpawnInfo];
  actorDespawned: [id: string];
  goalChanged: [id: string, goal: Goal];
  /** 画面外で別のエリアへ出発した / 到着した。 */
  departed: [id: string, fromArea: string, toArea: string];
  arrived: [id: string, areaId: string];
}

/**
 * タスク状態から、ヒロインが今やりたいこと { mode, kind } を決める（設計 §2.4 の表）。
 * 空なら担当なし（ROAM）。
 */
export function desiredFor(task: Partial<NpcTask> | null | undefined): Desire {
  if (!task || Object.keys(task).length === 0) return { mode: ROAM, kind: "" };
  switch (task.state ?? "") {
    case "waiting_input":
      return task.answered ? { mode: TO_WORKSHOP, kind: "" } : { mode: TO_PLAYER, kind: "ask" };
    case "awaiting_review":
      return task.received ? { mode: ROAM, kind: "" } : { mode: TO_PLAYER, kind: "deliver" };
    case "running":
    case "verifying":
    case "starting":
    case "queued":
      return { mode: TO_WORKSHOP, kind: "" };
  }
  return { mode: ROAM, kind: "" };
}

export interface NpcDirectorOptions {
  rng?: Rng;
  bus?: EventBus;
}

/**
 * NpcDirector（論理層）：ヒロイン4人の「いまどこで何をしているか」をワールド時計で進める
 * （Godot の autoload/npc_director.gd。設計は docs/design/agent-workflow.md §2）。
 *
 * 描画側との約束：
 *  - 毎フレーム advance(dt) を呼ぶ（時間はここで進める）。
 *  - プレイヤーがエリアに入ったら setPlayerArea(id)、出るときは onAreaLeaving()、瞬間移動は onTeleported(id)。
 *    エリアを離れる前に、出ているアクターの位置を reportPosition() で渡す。
 *  - actorSpawned / actorDespawned でアクターを出し入れし、goalChanged の目的に従って歩かせる。
 *    出口に着いたら reachedExit(id)、作業位置に着いたら reachedPoint(id)。
 *  - nearPlayer / canStartInteraction を差し込む（会話の順番を渡してよいかの判断材料）。
 */
export class NpcDirector {
  readonly events = new Emitter<NpcEvents>();
  readonly queue = new InteractionQueue();
  /** false のあいだは何も動かさない。チュートリアル（tutorial_done）が終わるまでも止まる。 */
  enabled = true;
  /** true なら ASK / DELIVER を AUTO_FINISH_AFTER 秒で自動的に終える（本物の会話は holdInteraction で止める）。 */
  autoFinish = true;
  /** その人がプレイヤーのすぐそばにいるか。 */
  nearPlayer: (id: string) => boolean = () => false;
  /** 会話を始めてよいか（モーダルが開いていない・移動中でない）。 */
  canStartInteraction: () => boolean = () => true;

  private readonly defs = new Map<string, HeroineDef>();
  private ids: string[] = [];
  private dwellRange: [number, number] = [20, 45];
  private readonly tasks = new Map<string, NpcTask>();
  private readonly present = new Set<string>();
  private readonly goalKeys = new Map<string, string>();
  private readonly normalized = new Set<string>();
  private readonly returnModes = new Map<string, NpcMode>();
  private readonly interactSince = new Map<string, number>();
  private readonly held = new Set<string>();
  private playerArea = "";
  private readonly rng: Rng;
  private readonly bus: EventBus;

  constructor(
    readonly state: GameState,
    readonly graph: AreaGraph = new AreaGraph(),
    data: HeroinesData = heroinesJson as unknown as HeroinesData,
    opts: NpcDirectorOptions = {},
  ) {
    this.rng = opts.rng ?? new Rng();
    this.bus = opts.bus ?? state.bus;
    this.loadDefs(data);
    state.events.on("worldLoaded", () => this.resetRuntime());
  }

  private loadDefs(data: HeroinesData): void {
    this.defs.clear();
    this.ids = [];
    if (Array.isArray(data.roam_dwell) && data.roam_dwell.length === 2) this.dwellRange = [data.roam_dwell[0], data.roam_dwell[1]];
    for (const [id, def] of Object.entries(data.heroines ?? {})) {
      if (isRecord(def)) {
        this.defs.set(id, def);
        this.ids.push(id);
      }
    }
  }

  seedRandom(s: number): void {
    this.rng.seed(s);
  }

  // ---------------------------------------------------------------- 「やりたいこと」

  /** タスク状態を差し込む（null で担当を外す）。 */
  setTask(id: string, task: NpcTask | null): void {
    if (!this.defs.has(id)) return;
    const rec = this.rec(id);
    if (!task) {
      this.tasks.delete(id);
      rec.taskId = "";
    } else {
      this.tasks.set(id, structuredClone(task));
      rec.taskId = task.id || "task";
    }
    this.refresh();
  }

  getTask(id: string): NpcTask | null {
    const t = this.tasks.get(id);
    return t ? structuredClone(t) : null;
  }

  /** いまの「やりたいこと」。注入されたタスクが無くても taskId が残っていれば実行中とみなす（設計 §2.6）。 */
  desired(id: string): Desire {
    const t = this.tasks.get(id);
    if (t) return desiredFor(t);
    if (this.rec(id).taskId !== "") return desiredFor({ id: "?", state: "running" });
    return desiredFor(null);
  }

  // ---------------------------------------------------------------- 問い合わせ

  heroineIds(): string[] {
    return [...this.ids];
  }
  heroineName(id: string): string {
    return this.defs.get(id)?.name ?? id;
  }
  defOf(id: string): HeroineDef | undefined {
    return this.defs.get(id);
  }
  roamAreas(id: string): string[] {
    return [...(this.defs.get(id)?.roam_areas ?? [])];
  }
  workshopArea(id: string): string {
    return this.defs.get(id)?.workshop?.area ?? "";
  }
  workshopPos(id: string): Vec3 {
    return vec(this.defs.get(id)?.workshop?.pos);
  }
  getRecord(id: string): NpcRecord {
    return structuredClone(this.rec(id));
  }
  modeOf(id: string): NpcMode {
    return this.rec(id).mode;
  }
  /** いまいるエリア。画面外で移動中は ""。 */
  areaOf(id: string): string {
    return this.rec(id).areaId;
  }
  isInTransit(id: string): boolean {
    return this.rec(id).areaId === "";
  }
  etaOf(id: string): number {
    return this.rec(id).route.eta;
  }
  routePath(id: string): string[] {
    return [...this.rec(id).route.path];
  }
  isMet(id: string): boolean {
    return this.rec(id).met;
  }
  /** プレイヤーのいるエリアに出ているか（アクターがいるか）。 */
  isPresent(id: string): boolean {
    return this.present.has(id);
  }
  presentIds(): string[] {
    return [...this.present];
  }
  isActive(): boolean {
    return this.enabled && Boolean(this.state.getFlag("tutorial_done"));
  }
  getPlayerArea(): string {
    return this.playerArea;
  }

  // ---------------------------------------------------------------- 時計

  /** ワールド時計を dt 秒進めて、全員を進める。 */
  advance(dt: number): void {
    if (this.isActive()) this.state.worldTime += Math.max(dt, 0);
    this.refresh();
  }

  private refresh(): void {
    if (!this.isActive()) {
      if (this.present.size > 0) this.leaveArea();
      return;
    }
    const now = this.state.worldTime;
    for (const id of this.ids) this.step(id, now);
    this.syncActors();
    this.updateGoals();
    this.updateQueue(now);
  }

  private step(id: string, now: number): void {
    const rec = this.rec(id);
    this.drive(rec, now);
    this.applyDesire(rec, now);
    this.drive(rec, now);
  }

  // ---------------------------------------------------------------- レコード

  private newRec(id: string): NpcRecord {
    const roam = this.roamAreas(id);
    return {
      id,
      areaId: roam.length > 0 ? roam[0]! : this.workshopArea(id),
      pos: [],
      mode: ROAM,
      kind: "",
      route: { path: [], idx: 0, eta: 0, departAt: 0 },
      freeAt: this.state.worldTime + this.dwell(),
      entry: "",
      taskId: "",
      met: false,
      talkCount: 0,
      cooldownUntil: 0,
    };
  }

  private rec(id: string): NpcRecord {
    const all = this.state.npcs;
    if (!Object.hasOwn(all, id)) {
      all[id] = this.newRec(id);
      this.normalized.add(id);
    } else if (!this.normalized.has(id)) {
      this.normalize(id, all[id]!);
      this.normalized.add(id);
    }
    return all[id]!;
  }

  /** セーブから読んだ NpcRecord を整える。壊れた値は既定に戻し、会話の途中だったものは ROAM に戻す。 */
  private normalize(id: string, rec: NpcRecord): void {
    const raw = rec as unknown as Record<string, unknown>;
    const base = this.newRec(id);
    for (const k of Object.keys(base) as (keyof NpcRecord)[]) if (!(k in raw)) raw[k] = base[k];
    rec.id = id;
    let area = typeof raw.areaId === "string" ? raw.areaId : "";
    if (area !== "" && !this.graph.hasArea(area)) area = base.areaId;
    rec.areaId = area;
    const p = raw.pos;
    rec.pos = Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v)) ? (p as number[]) : [];
    const mode = raw.mode as NpcMode;
    rec.mode = MODES.includes(mode) && ![TALK, ASK, DELIVER].includes(mode) ? mode : ROAM;
    rec.kind = rec.mode === TO_PLAYER ? String(raw.kind ?? "") : "";
    rec.met = Boolean(raw.met);
    rec.talkCount = toInt(raw.talkCount, 0);
    rec.freeAt = toNum(raw.freeAt, base.freeAt);
    rec.taskId = String(raw.taskId ?? "");
    rec.entry = "";
    rec.cooldownUntil = 0;
    // 経路
    const route = isRecord(raw.route) ? raw.route : {};
    const rawPath = route.path;
    const path: string[] = [];
    let ok = Array.isArray(rawPath);
    if (Array.isArray(rawPath)) {
      for (const a of rawPath) {
        if (!this.graph.hasArea(String(a))) ok = false;
        path.push(String(a));
      }
    }
    const idx = toInt(route.idx, 0);
    if (ok && path.length > 0) {
      ok = idx >= 0 && idx < path.length;
      if (ok && rec.areaId === "") ok = idx + 1 < path.length && this.graph.hasEdge(path[idx]!, path[idx + 1]!);
      else if (ok) ok = path[idx] === rec.areaId;
    } else {
      ok = false;
    }
    if (ok) {
      rec.route = { path, idx, eta: toNum(route.eta, 0), departAt: toNum(route.departAt, 0) };
    } else {
      rec.route = { path: [], idx: 0, eta: 0, departAt: 0 };
      if (rec.areaId === "") rec.areaId = base.areaId;
    }
  }

  // ---------------------------------------------------------------- 経路

  private dwell(): number {
    return this.rng.range(this.dwellRange[0], this.dwellRange[1]);
  }

  private remaining(rec: NpcRecord): number {
    const path = rec.route.path;
    return path.length === 0 ? 0 : Math.max(path.length - 1 - rec.route.idx, 0);
  }

  private routeDest(rec: NpcRecord): string {
    const path = rec.route.path;
    return path.length > 0 ? path[path.length - 1]! : rec.areaId;
  }

  private isOnscreen(rec: NpcRecord): boolean {
    return this.playerArea !== "" && rec.areaId === this.playerArea;
  }

  /** 目的地 dest までの経路を引く。移動中なら、いま進んでいる辺の終点から先を引き直す（到着時刻は保つ）。 */
  private plan(rec: NpcRecord, dest: string, now: number): void {
    const route = rec.route;
    if (dest === "" || !this.graph.hasArea(dest)) return;
    if (rec.areaId === "") {
      const fromId = route.path[route.idx]!;
      const toId = route.path[route.idx + 1]!;
      const rest = this.graph.shortestPath(toId, dest);
      route.path = [fromId, ...(rest.length === 0 ? [toId] : rest)];
      route.idx = 0;
      return;
    }
    const p = this.graph.shortestPath(rec.areaId, dest);
    route.path = p.length <= 1 ? [] : p;
    route.idx = 0;
    route.departAt = now;
  }

  /** 移動中なら今の辺だけ残して打ち切る。画面内なら経路を捨てる。 */
  private truncateTrip(rec: NpcRecord): void {
    const route = rec.route;
    if (rec.areaId === "" && route.path.length > 0) {
      route.path = [route.path[route.idx]!, route.path[route.idx + 1]!];
      route.idx = 0;
    } else {
      route.path = [];
      route.idx = 0;
    }
  }

  private beginTransit(rec: NpcRecord, start: number): boolean {
    const route = rec.route;
    if (route.idx + 1 >= route.path.length) return false;
    const fromId = route.path[route.idx]!;
    const toId = route.path[route.idx + 1]!;
    const sec = this.graph.seconds(fromId, toId);
    if (sec < 0) {
      route.path = [];
      route.idx = 0;
      return false;
    }
    rec.areaId = "";
    rec.pos = [];
    rec.entry = "";
    route.eta = start + sec;
    this.events.emit("departed", rec.id, fromId, toId);
    return true;
  }

  /** 時刻 now までに起きることを順に片づける（画面外の移動の出発・到着、巡回の出発）。 */
  private drive(rec: NpcRecord, now: number): void {
    for (let steps = 0; steps < MAX_DRIVE_STEPS; steps++) {
      const route = rec.route;
      const path = route.path;
      if (rec.areaId === "") {
        const eta = route.eta;
        if (now < eta) return;
        const idx = route.idx + 1;
        route.idx = idx;
        const prevId = path[idx - 1]!;
        rec.areaId = path[idx]!;
        rec.pos = [];
        rec.entry = this.playerArea !== "" && rec.areaId === this.playerArea ? this.graph.arriveSpawn(prevId, rec.areaId) : "";
        this.events.emit("arrived", rec.id, rec.areaId);
        if (idx < path.length - 1) {
          route.departAt = eta;
          continue;
        }
        route.path = [];
        route.idx = 0;
        this.onFinalArrival(rec, eta);
        continue;
      }
      if (this.remaining(rec) > 0) {
        if (this.isOnscreen(rec)) return; // 画面内は歩いて出口へ（reachedExit で出発）
        const depart = route.departAt;
        if (now < depart) return;
        this.beginTransit(rec, depart);
        continue;
      }
      if (rec.mode === ROAM && now >= rec.freeAt) {
        const t = rec.freeAt;
        const dest = this.pickRoamDest(rec);
        if (dest !== "" && dest !== rec.areaId) {
          this.plan(rec, dest, t);
          if (this.remaining(rec) > 0) continue;
        }
        rec.freeAt = t + this.dwell();
        continue;
      }
      return;
    }
    rec.freeAt = now + 1;
  }

  private onFinalArrival(rec: NpcRecord, t: number): void {
    const id = rec.id;
    switch (rec.mode) {
      case ROAM:
        rec.freeAt = t + this.dwell();
        break;
      case TO_WORKSHOP:
        if (rec.areaId === this.workshopArea(id) && !this.isOnscreen(rec)) {
          rec.pos = [...this.workshopPos(id)];
          this.setMode(rec, WORK, "");
        }
        break;
    }
  }

  private pickRoamDest(rec: NpcRecord): string {
    const roam = this.roamAreas(rec.id);
    const here = rec.areaId;
    const options = roam.filter((a) => a !== here && this.graph.shortestPath(here, a).length > 0);
    if (options.length === 0) return "";
    if (!roam.includes(here)) {
      let best = "";
      let bestS = Infinity;
      for (const a of options) {
        const s = this.graph.pathSeconds(this.graph.shortestPath(here, a));
        if (s < bestS) {
          bestS = s;
          best = a;
        }
      }
      return best;
    }
    return options[this.rng.int(options.length)]!;
  }

  // ---------------------------------------------------------------- やりたいことを反映する

  private setMode(rec: NpcRecord, mode: NpcMode, kind: string): void {
    const changed = rec.mode !== mode;
    rec.mode = mode;
    rec.kind = kind;
    if (changed) this.events.emit("modeChanged", rec.id, mode);
  }

  private applyDesire(rec: NpcRecord, now: number): void {
    const id = rec.id;
    const cur = rec.mode;
    if (cur === TALK || cur === ASK || cur === DELIVER) return;
    const d = this.desired(id);
    switch (d.mode) {
      case ROAM:
        if (cur !== ROAM) {
          this.setMode(rec, ROAM, "");
          this.truncateTrip(rec);
          rec.freeAt = now + this.dwell();
          this.queue.cancel(id);
        }
        break;
      case TO_WORKSHOP: {
        const ws = this.workshopArea(id);
        if (cur === WORK && rec.areaId === ws) return;
        if (cur !== TO_WORKSHOP) {
          this.setMode(rec, TO_WORKSHOP, "");
          this.queue.cancel(id);
        }
        if (this.routeDest(rec) !== ws) this.plan(rec, ws, now);
        if (this.remaining(rec) === 0 && rec.areaId === ws && !this.isOnscreen(rec)) {
          rec.pos = [...this.workshopPos(id)];
          this.setMode(rec, WORK, "");
        }
        break;
      }
      case TO_PLAYER:
        if (cur !== TO_PLAYER || rec.kind !== d.kind) this.setMode(rec, TO_PLAYER, d.kind);
        if (this.playerArea !== "" && this.routeDest(rec) !== this.playerArea) this.plan(rec, this.playerArea, now);
        break;
    }
  }

  // ---------------------------------------------------------------- プレイヤーのエリア・アクターの出し入れ

  /** プレイヤーがエリアに入った（area_changed）。 */
  setPlayerArea(areaId: string): void {
    if (this.playerArea !== "" && this.playerArea !== areaId) this.leaveArea();
    this.playerArea = areaId;
    this.queue.clear();
    this.refresh();
  }

  /** プレイヤーがエリアを離れる直前（area_leaving）。 */
  onAreaLeaving(): void {
    if (this.present.size > 0) this.leaveArea();
    this.playerArea = "";
    this.queue.clear();
  }

  /** 帰還の巻物などの瞬間移動。追いかけている人の経路を引き直す。 */
  onTeleported(areaId: string): void {
    this.playerArea = areaId;
    this.refresh();
  }

  /** 描画側が、出ているアクターの位置を知らせる（エリアを離れるときに保存される）。 */
  reportPosition(id: string, pos: readonly [number, number, number]): void {
    if (!this.defs.has(id)) return;
    this.rec(id).pos = [...pos];
  }

  /** アクターを片づける。ASK / DELIVER の途中なら TO_PLAYER に戻す。 */
  private leaveArea(): void {
    for (const id of [...this.present]) {
      const rec = this.rec(id);
      if (this.remaining(rec) > 0) rec.route.departAt = this.state.worldTime;
      if (rec.mode === ASK || rec.mode === DELIVER) {
        this.setMode(rec, TO_PLAYER, rec.kind);
        this.queue.release(id);
      }
      this.despawn(id);
    }
    this.queue.clear();
  }

  private syncActors(): void {
    for (const id of this.ids) {
      const rec = this.rec(id);
      const should = this.playerArea !== "" && rec.areaId === this.playerArea;
      const has = this.present.has(id);
      if (should && !has) this.spawn(id, rec);
      else if (!should && has) this.despawn(id);
    }
  }

  private spawn(id: string, rec: NpcRecord): void {
    const pos = rec.pos.length === 3 ? ([rec.pos[0]!, rec.pos[1]!, rec.pos[2]!] as Vec3) : null;
    const info: SpawnInfo = { id, areaId: rec.areaId, pos, entry: rec.entry };
    this.present.add(id);
    this.goalKeys.delete(id);
    rec.entry = "";
    this.events.emit("actorSpawned", info);
  }

  private despawn(id: string): void {
    this.goalKeys.delete(id);
    if (this.present.delete(id)) this.events.emit("actorDespawned", id);
  }

  /** 画面内を自由に歩ける矩形の中から、ランダムな点（出現位置の候補）。 */
  randomWanderPoint(areaId: string): Vec3 {
    const rects = this.graph.wanderRects(areaId);
    if (rects.length === 0) return [0, 0.05, 0];
    const r = rects[this.rng.int(rects.length)]!;
    return [this.rng.range(r[0], r[2]), 0.05, this.rng.range(r[1], r[3])];
  }

  // ---------------------------------------------------------------- アクターの目的

  /** アクターが今向かうべき目的。 */
  goalFor(id: string): Goal {
    const rec = this.rec(id);
    if (rec.mode === TALK) return { key: "hold", kind: "hold" };
    if (rec.mode === ASK || rec.mode === DELIVER) return { key: "player", kind: "player" };
    if (this.remaining(rec) > 0) {
      const ex = this.graph.exitOf(rec.areaId, rec.route.path[rec.route.idx + 1]!);
      return { key: `exit:${ex}`, kind: "exit", exit: ex };
    }
    switch (rec.mode) {
      case WORK:
      case TO_WORKSHOP: {
        const ws = this.defs.get(id)?.workshop;
        return { key: "work", kind: "work", pos: vec(ws?.pos), look: vec(ws?.look_at, [0, 1, 0]) };
      }
      case TO_PLAYER:
        return { key: "player", kind: "player" };
    }
    return { key: `wander:${rec.areaId}`, kind: "wander", rects: this.graph.wanderRects(rec.areaId) };
  }

  private updateGoals(): void {
    for (const id of this.present) {
      const g = this.goalFor(id);
      if (this.goalKeys.get(id) !== g.key) {
        this.goalKeys.set(id, g.key);
        this.events.emit("goalChanged", id, g);
      }
    }
  }

  /** アクターが出口に着いた。画面外の移動に切り替わる。 */
  reachedExit(id: string): void {
    const rec = this.rec(id);
    if (this.remaining(rec) <= 0 || rec.areaId === "" || [TALK, ASK, DELIVER].includes(rec.mode)) return;
    if (this.beginTransit(rec, this.state.worldTime)) {
      this.despawn(id);
      this.refresh();
    }
  }

  /** アクターが作業位置に着いた。 */
  reachedPoint(id: string): void {
    const rec = this.rec(id);
    if (rec.mode === TO_WORKSHOP && rec.areaId === this.workshopArea(id) && this.remaining(rec) === 0) {
      this.setMode(rec, WORK, "");
      this.updateGoals();
    }
  }

  // ---------------------------------------------------------------- InteractionQueue

  private updateQueue(now: number): void {
    if (this.playerArea === "") return;
    for (const id of this.ids) {
      const rec = this.rec(id);
      const wants = rec.mode === TO_PLAYER && this.present.has(id) && this.nearPlayer(id) && now >= rec.cooldownUntil;
      if (wants) this.queue.request(id, rec.kind);
      else if (this.queue.has(id)) this.queue.cancel(id);
    }
    // 順番を持っている人の状態が合わなくなったら返す。
    if (this.queue.isBusy()) {
      const cid = this.queue.currentId();
      const m = this.rec(cid).mode;
      if (m !== ASK && m !== DELIVER) this.queue.release(cid);
    }
    if (this.autoFinish) {
      for (const id of this.ids) {
        if (this.held.has(id)) continue; // 本物の会話（委託の質問・納品）が持っている間は自動で終えない
        const m = this.rec(id).mode;
        if ((m === ASK || m === DELIVER) && now >= (this.interactSince.get(id) ?? now) + AUTO_FINISH_AFTER) this.finishInteraction(id);
      }
    }
    const granted = this.queue.grant(this.canStartInteraction() && !this.talkActive(), (cid) => this.present.has(cid) && this.nearPlayer(cid));
    if (granted) this.startInteraction(granted.id, granted.kind, now);
  }

  private talkActive(): boolean {
    return this.ids.some((id) => this.rec(id).mode === TALK);
  }

  private startInteraction(id: string, kind: string, now: number): void {
    const rec = this.rec(id);
    this.setMode(rec, kind === "deliver" ? DELIVER : ASK, kind);
    this.interactSince.set(id, now);
    this.meet(id);
    this.events.emit("interactionStarted", id, kind);
    this.updateGoals();
  }

  /** 質問・納品の会話を本物の UI が受け持つ。finishInteraction まで autoFinish で終わらせない。 */
  holdInteraction(id: string): void {
    this.held.add(id);
  }

  /** ASK / DELIVER を終える（会話が済んだ・順番を返す）。次の行き先は desired から決め直す。 */
  finishInteraction(id: string): void {
    this.held.delete(id);
    const rec = this.rec(id);
    if (rec.mode !== ASK && rec.mode !== DELIVER && rec.mode !== TALK) return;
    const now = this.state.worldTime;
    this.queue.release(id);
    this.interactSince.delete(id);
    this.setMode(rec, ROAM, "");
    rec.cooldownUntil = now + COOLDOWN;
    rec.freeAt = now + this.dwell();
    this.events.emit("interactionFinished", id);
    this.refresh();
  }

  // ---------------------------------------------------------------- 会話（プレイヤーから話しかける）

  /** 初対面なら友達になる。初めてなら true。 */
  private meet(id: string): boolean {
    const rec = this.rec(id);
    if (rec.met) return false;
    rec.met = true;
    this.bus.toast(`${this.heroineName(id)}と友達になった！`);
    this.events.emit("heroineMet", id);
    this.state.save();
    return true;
  }

  /**
   * プレイヤーが話しかけた。会話の台詞を返し、TALK に入る（アクターが出ていなければ null）。
   * 描画側は台詞を見せ終えたら endTalk(id) を呼ぶ。
   */
  talk(id: string): TalkResult | null {
    if (!this.isActive() || !this.present.has(id)) return null;
    const rec = this.rec(id);
    const prev = rec.mode;
    if (prev === TALK) return null;
    this.returnModes.set(id, prev);
    this.setMode(rec, TALK, "");
    this.queue.cancel(id);
    this.goalKeys.set(id, "hold");
    this.events.emit("goalChanged", id, { key: "hold", kind: "hold" });
    const first = this.meet(id);
    const def = this.defs.get(id)!;
    const lines: string[] = [];
    if (first) lines.push(def.intro ?? "");
    const idle = def.lines ?? [];
    if (idle.length > 0) lines.push(idle[rec.talkCount % idle.length]!);
    rec.talkCount += 1;
    this.events.emit("talkStarted", id);
    return { id, speaker: this.heroineName(id), lines, first };
  }

  /** 会話が終わった。TALK の前の状態に戻す（質問・納品の途中だったなら、それを終える）。 */
  endTalk(id: string): void {
    if (!Object.hasOwn(this.state.npcs, id) || !this.isActive()) return;
    const rec = this.rec(id);
    if (rec.mode !== TALK) return;
    const prev = this.returnModes.get(id) ?? ROAM;
    this.returnModes.delete(id);
    if (prev === ASK || prev === DELIVER) {
      this.finishInteraction(id);
      return;
    }
    this.setMode(rec, [ROAM, TO_WORKSHOP, WORK, TO_PLAYER].includes(prev) ? prev : ROAM, rec.kind);
    rec.cooldownUntil = this.state.worldTime + COOLDOWN;
    this.goalKeys.delete(id);
    this.refresh();
  }

  // ---------------------------------------------------------------- 外から動かす（デバッグ・テスト・後のフェーズ）

  /** 指定のエリアへ直接置く（移動中の経路は捨てる）。pos を渡すとそこに置く。 */
  place(id: string, areaId: string, pos?: readonly [number, number, number]): void {
    if (!this.defs.has(id) || !this.graph.hasArea(areaId)) return;
    const rec = this.rec(id);
    rec.areaId = areaId;
    rec.route = { path: [], idx: 0, eta: 0, departAt: 0 };
    rec.entry = "";
    rec.pos = pos ? [...pos] : [];
    if ([TALK, ASK, DELIVER].includes(rec.mode)) this.queue.release(id);
    this.setMode(rec, ROAM, "");
    rec.freeAt = this.state.worldTime + this.dwell();
    if (this.present.has(id)) this.despawn(id);
    this.refresh();
  }

  /** 巡回の移動として areaId へ向かわせる（ROAM のまま、いま出発する）。 */
  sendTo(id: string, areaId: string): void {
    if (!this.defs.has(id) || !this.graph.hasArea(areaId)) return;
    const rec = this.rec(id);
    this.setMode(rec, ROAM, "");
    this.plan(rec, areaId, this.state.worldTime);
    rec.freeAt = this.state.worldTime + this.dwell();
    this.refresh();
  }

  setFreeAt(id: string, t: number): void {
    this.rec(id).freeAt = t;
  }

  /** 実行時の状態を捨てる（アクター・順番待ち・差し込んだタスク）。セーブの読み込みや新規開始のときに呼ばれる。 */
  resetRuntime(): void {
    for (const id of [...this.present]) this.despawn(id);
    this.queue.clear();
    this.goalKeys.clear();
    this.normalized.clear();
    this.returnModes.clear();
    this.interactSince.clear();
    this.held.clear();
    this.tasks.clear();
    this.playerArea = "";
  }
}

function vec(v: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (Array.isArray(v) && v.length >= 3) return [toNum(v[0]), toNum(v[1]), toNum(v[2])];
  return [...fallback] as Vec3;
}
