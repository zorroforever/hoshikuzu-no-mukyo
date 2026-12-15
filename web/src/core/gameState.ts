import { Emitter } from "./emitter";
import { EventBus, type FlagValue } from "./eventBus";
import { Rng } from "./rng";
import { isRecord, toInt, toNum } from "./text";
import { LOG_KINDS, type LogEntry, type LogKind, type NpcRecord, type QuestInstance, type Scroll } from "./types";

/**
 * プレイヤーの永続状態とセーブ／ロード（Godot の autoload/game_state.gd）。
 *
 * セーブは localStorage の1キーに JSON で置く。形（schema_version 1）:
 *   { schema_version, player_name, level, exp, gold, flags, rewarded_tasks, items, scrolls,
 *     npcs, world_time, quests, quest_history, quest_seq }
 * Godot 版のセーブとは互換にしない。将来スキーマを変えるときは SCHEMA_VERSION を上げ、
 * MIGRATIONS に「N → N+1」の変換を足す（古いセーブは版を1つずつ順に変換して現行にする）。
 */

export const SCHEMA_VERSION = 1;
export const DEFAULT_SAVE_KEY = "hoshikuzu.save";
export const NAME_MAX_LENGTH = 12;
export const MAX_LEVEL = 99;
export const MAX_REWARDED_TASKS = 200;
export const MAX_STACK = 99;
/** 読み込むときに1種類の道具の個数をこれで頭打ちにする。 */
export const MAX_LOADED_STACK = 9999;
export const MAX_SCROLLS = 200;
export const MAX_NPCS = 32;
export const MAX_SAVED_QUESTS = 50;
export const MAX_SAVED_HISTORY = 500;
/** セーブに残す対話ログ（先頭の依頼＋最新）の件数と、1件の文字数。 */
export const SAVE_LOG_ENTRIES = 100;
export const SAVE_LOG_TEXT = 400;

/** localStorage 互換の最小インターフェース。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface GameStateEvents {
  levelUp: [newLevel: number];
  statsChanged: [];
  nameChanged: [name: string];
  inventoryChanged: [];
  /** セーブの読み込み・初期化でワールド状態（npcs / worldTime）が入れ替わった。 */
  worldLoaded: [];
}

export interface GameStateOptions {
  bus?: EventBus;
  storage?: KeyValueStore | null;
  saveKey?: string;
  /** unix 秒を返す。 */
  clock?: () => number;
  rng?: Rng;
}

type SaveData = Record<string, unknown>;

/** 「N → N+1」の変換。キーは変換元の版。 */
export const MIGRATIONS: Record<number, (d: SaveData) => SaveData> = {
  // v0（schema_version なし）→ v1: 中身は同じ。
  0: (d) => d,
};

export function migrate(input: SaveData): SaveData {
  let v = toInt(input.schema_version, 0);
  if (v > SCHEMA_VERSION) return input; // 新しいバージョンのセーブは読める範囲で読む
  let d: SaveData = structuredClone(input);
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS[v];
    if (step) d = step(d);
    v += 1;
    d.schema_version = v;
  }
  return d;
}

export function expRequired(lv: number): number {
  return 100 * Math.max(lv, 1);
}

export interface NameCheck {
  ok: boolean;
  name: string;
  error: string;
}

export function validateName(raw: string): NameCheck {
  const nm = stripAllSpaces(raw);
  const chars = Array.from(nm);
  if (chars.length === 0) return { ok: false, name: "", error: "名前を入力してください。" };
  if (chars.length > NAME_MAX_LENGTH) {
    return { ok: false, name: nm, error: `名前は${NAME_MAX_LENGTH}文字以内にしてください（いま${chars.length}文字）。` };
  }
  for (const ch of chars) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f) return { ok: false, name: nm, error: "使えない文字が含まれています。" };
  }
  return { ok: true, name: nm, error: "" };
}

function stripAllSpaces(s: string): string {
  return s.replace(/^[ \u0009\u000a\u000d　 ]+|[ \u0009\u000a\u000d　 ]+$/gu, "");
}

/** セーブ用の対話ログの写し：先頭（依頼）と最新だけ、1件ごとに短く。 */
export function cappedLog(entries: readonly LogEntry[]): LogEntry[] {
  let kept: readonly LogEntry[] = entries;
  if (entries.length > SAVE_LOG_ENTRIES) {
    kept = [entries[0]!, ...entries.slice(entries.length - (SAVE_LOG_ENTRIES - 1))];
  }
  return kept.map((e) => {
    const chars = Array.from(e.text);
    const text = chars.length > SAVE_LOG_TEXT ? chars.slice(0, SAVE_LOG_TEXT - 1).join("") + "…" : e.text;
    return { t: e.t, who: e.who, kind: e.kind, text };
  });
}

export class GameState {
  readonly events = new Emitter<GameStateEvents>();
  readonly bus: EventBus;
  readonly rng: Rng;
  readonly saveKey: string;
  storage: KeyValueStore | null;
  private readonly clock: () => number;

  playerName = "";
  level = 1;
  /** 現在のレベル内での経験値。必要量は expRequired() だけで決まる。 */
  exp = 0;
  gold = 0;
  flags: Record<string, FlagValue> = {};
  rewardedTasks: string[] = [];
  /** 重ねて持つ道具の数 { item_id: 個数 }（0 個の項目は持たない）。 */
  items: Record<string, number> = {};
  scrolls: Scroll[] = [];
  npcs: Record<string, NpcRecord> = {};
  worldTime = 0;
  quests: QuestInstance[] = [];
  questHistory: QuestInstance[] = [];
  questSeq = 0;

  constructor(opts: GameStateOptions = {}) {
    this.bus = opts.bus ?? new EventBus();
    this.storage = opts.storage === undefined ? defaultStorage() : opts.storage;
    this.saveKey = opts.saveKey ?? DEFAULT_SAVE_KEY;
    this.clock = opts.clock ?? (() => Math.floor(Date.now() / 1000));
    this.rng = opts.rng ?? new Rng();
  }

  /** 現在の unix 秒。 */
  now(): number {
    return Math.floor(this.clock());
  }

  // ---------------------------------------------------------------- レベル

  /** EXP を加算し、必要量を超えた分だけ連続でレベルアップする。上がったレベル数を返す。 */
  addExp(amount: number): number {
    if (!(amount > 0)) return 0;
    this.exp += Math.trunc(amount);
    let gained = 0;
    while (this.level < MAX_LEVEL && this.exp >= expRequired(this.level)) {
      this.exp -= expRequired(this.level);
      this.level += 1;
      gained += 1;
      this.events.emit("levelUp", this.level);
    }
    if (this.level >= MAX_LEVEL) this.exp = Math.min(this.exp, expRequired(this.level) - 1);
    this.events.emit("statsChanged");
    return gained;
  }

  addGold(amount: number): void {
    this.gold = Math.max(this.gold + Math.trunc(amount), 0);
    this.events.emit("statsChanged");
  }

  // ---------------------------------------------------------------- 名前

  setPlayerName(raw: string): boolean {
    const r = validateName(raw);
    if (!r.ok) return false;
    this.playerName = r.name;
    this.events.emit("nameChanged", this.playerName);
    this.events.emit("statsChanged");
    return true;
  }

  hasName(): boolean {
    return this.playerName !== "";
  }

  // ---------------------------------------------------------------- フラグ・付与済みタスク

  setFlag(flag: string, value: FlagValue = true): void {
    this.flags[flag] = value;
    this.bus.emit("flagChanged", flag, value);
  }

  getFlag<T extends FlagValue>(flag: string, fallback: T): T;
  getFlag(flag: string): FlagValue;
  getFlag(flag: string, fallback: FlagValue = false): FlagValue {
    return Object.hasOwn(this.flags, flag) ? this.flags[flag]! : fallback;
  }

  hasRewarded(taskId: string): boolean {
    return this.rewardedTasks.includes(taskId);
  }

  /** 報酬を付与したタスクとして記録する（上限を超えたら古いものから捨てる）。 */
  markRewarded(taskId: string): void {
    if (taskId === "" || this.rewardedTasks.includes(taskId)) return;
    this.rewardedTasks.push(taskId);
    while (this.rewardedTasks.length > MAX_REWARDED_TASKS) this.rewardedTasks.shift();
  }

  // ---------------------------------------------------------------- 所持品

  itemCount(itemId: string): number {
    return Object.hasOwn(this.items, itemId) ? (this.items[itemId] ?? 0) : 0;
  }

  /** 道具を n 個足す（上限 cap まで）。実際に足した数を返す。 */
  addItem(itemId: string, n = 1, cap = MAX_STACK): number {
    if (itemId === "" || n <= 0) return 0;
    const have = this.itemCount(itemId);
    const added = Math.min(Math.max(cap - have, 0), n);
    if (added > 0) {
      this.items[itemId] = have + added;
      this.events.emit("inventoryChanged");
    }
    return added;
  }

  /** 道具を n 個減らす。足りなければ何も減らさず false。 */
  removeItem(itemId: string, n = 1): boolean {
    if (n <= 0 || this.itemCount(itemId) < n) return false;
    const left = this.itemCount(itemId) - n;
    if (left <= 0) delete this.items[itemId];
    else this.items[itemId] = left;
    this.events.emit("inventoryChanged");
    return true;
  }

  /** 巻物（個体）を足す。id が無い・重複しているときは新しい id を振る。満杯なら null。 */
  addScroll(scroll: Partial<Scroll>): Scroll | null {
    if (this.scrolls.length >= MAX_SCROLLS) return null;
    const s = structuredClone(scroll) as Scroll;
    const sid = typeof s.id === "string" ? s.id : "";
    if (sid === "" || this.getScroll(sid)) s.id = this.newScrollId();
    if (typeof s.item_id !== "string" || s.item_id === "") s.item_id = "request_scroll";
    this.scrolls.push(s);
    this.events.emit("inventoryChanged");
    return s;
  }

  getScroll(scrollId: string): Scroll | null {
    return this.scrolls.find((s) => s.id === scrollId) ?? null;
  }

  removeScroll(scrollId: string): boolean {
    const i = this.scrolls.findIndex((s) => s.id === scrollId);
    if (i < 0) return false;
    this.scrolls.splice(i, 1);
    this.events.emit("inventoryChanged");
    return true;
  }

  newScrollId(): string {
    let id = "";
    while (id === "" || this.getScroll(id)) {
      id = `sc-${this.now()}-${this.rng.int(0x10000).toString(16).padStart(4, "0")}`;
    }
    return id;
  }

  // ---------------------------------------------------------------- セーブ／ロード

  toDict(): SaveData {
    const quests = structuredClone(this.quests);
    const history = structuredClone(this.questHistory);
    for (const q of [...quests, ...history]) q.log = cappedLog(q.log);
    return {
      schema_version: SCHEMA_VERSION,
      player_name: this.playerName,
      level: this.level,
      exp: this.exp,
      gold: this.gold,
      flags: structuredClone(this.flags),
      rewarded_tasks: [...this.rewardedTasks],
      items: { ...this.items },
      scrolls: structuredClone(this.scrolls),
      npcs: structuredClone(this.npcs),
      world_time: this.worldTime,
      quests,
      quest_history: history,
      quest_seq: this.questSeq,
    };
  }

  /** 読み込む。壊れた値は捨てるか既定に戻す。 */
  fromDict(input: SaveData): void {
    const d = migrate(input);
    this.playerName = typeof d.player_name === "string" ? d.player_name : "";
    this.level = Math.min(Math.max(toInt(d.level, 1), 1), MAX_LEVEL);
    this.exp = Math.max(toInt(d.exp, 0), 0);
    this.gold = Math.max(toInt(d.gold, 0), 0);
    this.flags = loadFlags(d.flags);
    this.rewardedTasks = [];
    if (Array.isArray(d.rewarded_tasks)) for (const id of d.rewarded_tasks) this.markRewarded(String(id));
    this.items = loadItems(d.items);
    this.loadScrolls(d.scrolls);
    this.npcs = loadNpcs(d.npcs);
    this.worldTime = Math.max(toNum(d.world_time, 0), 0);
    const seen = new Set<string>();
    this.quests = loadQuestList(d.quests, MAX_SAVED_QUESTS, seen, false);
    this.questHistory = loadQuestList(d.quest_history, MAX_SAVED_HISTORY, seen, true);
    let seq = Math.max(toInt(d.quest_seq, 0), 0);
    for (const q of [...this.quests, ...this.questHistory]) {
      const m = /^q(\d+)$/.exec(q.id);
      if (m) seq = Math.max(seq, Number(m[1]));
    }
    this.questSeq = seq;
    this.emitAll();
  }

  private loadScrolls(raw: unknown): void {
    this.scrolls = [];
    if (!Array.isArray(raw)) return;
    for (const v of raw) {
      if (!isRecord(v) || this.scrolls.length >= MAX_SCROLLS) continue;
      const s = structuredClone(v) as Scroll;
      if (typeof s.id !== "string" || s.id === "" || this.getScroll(s.id)) s.id = this.newScrollId();
      if (typeof s.item_id !== "string" || s.item_id === "") s.item_id = "request_scroll";
      this.scrolls.push(s);
    }
  }

  save(): boolean {
    if (!this.storage) return false;
    try {
      this.storage.setItem(this.saveKey, JSON.stringify(this.toDict()));
      return true;
    } catch {
      return false;
    }
  }

  /** セーブを読む。無いか壊れていれば初期状態にして false。 */
  load(): boolean {
    this.resetState();
    if (!this.storage) return false;
    let text: string | null;
    try {
      text = this.storage.getItem(this.saveKey);
    } catch {
      return false;
    }
    if (text === null) return false;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return false;
    }
    if (!isRecord(data)) return false;
    this.fromDict(data);
    return true;
  }

  hasSave(): boolean {
    try {
      return this.storage?.getItem(this.saveKey) != null;
    } catch {
      return false;
    }
  }

  deleteSave(): void {
    try {
      this.storage?.removeItem(this.saveKey);
    } catch {
      /* 消せなくても進める */
    }
  }

  resetState(): void {
    this.playerName = "";
    this.level = 1;
    this.exp = 0;
    this.gold = 0;
    this.flags = {};
    this.rewardedTasks = [];
    this.items = {};
    this.scrolls = [];
    this.npcs = {};
    this.worldTime = 0;
    this.quests = [];
    this.questHistory = [];
    this.questSeq = 0;
    this.emitAll();
  }

  /** セーブを消して初期状態に戻す。 */
  newGame(): void {
    this.deleteSave();
    this.resetState();
  }

  private emitAll(): void {
    this.events.emit("statsChanged");
    this.events.emit("inventoryChanged");
    this.events.emit("nameChanged", this.playerName);
    this.events.emit("worldLoaded");
  }
}

function defaultStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function loadFlags(raw: unknown): Record<string, FlagValue> {
  const out: Record<string, FlagValue> = {};
  if (!isRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "boolean" || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) out[k] = v;
  }
  return out;
}

function loadItems(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = toInt(v, 0);
    if (k !== "" && n > 0) out[k] = Math.min(n, MAX_LOADED_STACK);
  }
  return out;
}

function loadNpcs(raw: unknown): Record<string, NpcRecord> {
  const out: Record<string, NpcRecord> = {};
  if (!isRecord(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (k !== "" && isRecord(v) && n < MAX_NPCS) {
      out[k] = structuredClone(v) as unknown as NpcRecord; // 中身は NpcDirector が正規化する
      n++;
    }
  }
  return out;
}

function loadLog(raw: unknown): LogEntry[] {
  const out: LogEntry[] = [];
  if (!Array.isArray(raw)) return out;
  for (const e of raw) {
    if (!isRecord(e) || typeof e.kind !== "string" || !(LOG_KINDS as readonly string[]).includes(e.kind)) continue;
    out.push({ t: toInt(e.t, 0), who: String(e.who ?? ""), kind: e.kind as LogKind, text: String(e.text ?? "") });
  }
  return out;
}

/**
 * セーブから読んだクエストの一覧を整える。id と type が文字列で入っているものだけ残し、
 * id の重複は後ろを捨てる。件数が上限を超えたら、keepNewest なら新しい（後ろの）ほうを残す。
 */
function loadQuestList(raw: unknown, limit: number, seen: Set<string>, keepNewest: boolean): QuestInstance[] {
  const out: QuestInstance[] = [];
  if (!Array.isArray(raw)) return out;
  for (const e of raw) {
    if (!isRecord(e)) continue;
    const id = typeof e.id === "string" ? e.id : "";
    const type = typeof e.type === "string" ? e.type : "";
    if (id === "" || type === "" || seen.has(id)) continue;
    seen.add(id);
    const q = structuredClone(e) as unknown as QuestInstance;
    q.acceptedAt = toInt(e.acceptedAt, 0);
    q.finishedAt = toInt(e.finishedAt, 0);
    q.title = String(e.title ?? "");
    q.target = String(e.target ?? "");
    q.taskId = String(e.taskId ?? "");
    q.heroine = String(e.heroine ?? "");
    q.tokens = toInt(e.tokens, -1);
    q.rewards = isRecord(e.rewards) ? (structuredClone(e.rewards) as Record<string, number>) : {};
    q.state = e.state === "completed" || e.state === "abandoned" ? e.state : "active";
    q.log = loadLog(e.log);
    out.push(q);
  }
  if (out.length > limit) return keepNewest ? out.slice(out.length - limit) : out.slice(0, limit);
  return out;
}
