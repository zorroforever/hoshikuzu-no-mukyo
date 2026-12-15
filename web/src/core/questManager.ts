import { Emitter } from "./emitter";
import type { EventBus } from "./eventBus";
import { GameState } from "./gameState";
import questsJson from "./data/quests.json";
import { Rng } from "./rng";
import { isRecord, toInt, toNum } from "./text";
import { LOG_KINDS, type Granted, type LogEntry, type LogKind, type QuestInstance, type QuestState, type QuestType } from "./types";
import type { WanderRect } from "./areaGraph";

export const TYPE_SEARCH: QuestType = "search";
export const TYPE_COMMISSION: QuestType = "commission";
export const TYPE_STAR: QuestType = "star";
export const STATE_ACTIVE: QuestState = "active";
export const STATE_COMPLETED: QuestState = "completed";
export const STATE_ABANDONED: QuestState = "abandoned";

/** メモリ上の対話ログの上限（セーブにはもっと短い写しだけを置く。gameState.cappedLog）。 */
export const MAX_LOG_ENTRIES = 1000;
export const MAX_LOG_TEXT = 8000;
/** 流れ星が落ちないエリア（屋内）。 */
export const INDOOR_AREAS: readonly string[] = ["home_interior"];

interface Template {
  type: string;
  title?: string;
  description?: string;
  rewards?: Record<string, number>;
  chance?: number;
}
export interface QuestsData {
  max_active: number;
  history_max: number;
  templates: Template[];
}

/** 掲示板に並ぶ募集。offerId は "search:<ヒロイン id>" / "commission" / "star"。 */
export interface Offer {
  offerId: string;
  type: QuestType;
  target: string;
  title: string;
  description: string;
  hint: string;
  rewards: Record<string, number>;
  /** すでに受けているか（捜索は対象ごと、流れ星は1件まで。委託は何度でも）。 */
  accepted: boolean;
}

/** QuestManager が NpcDirector などから知りたいこと。 */
export interface QuestWorld {
  heroineIds(): string[];
  isMet(id: string): boolean;
  heroineName(id: string): string;
  roamAreas(id: string): string[];
  areaName(areaId: string): string;
  wanderRects(areaId: string): WanderRect[];
  /** 会ったとき（捜索の達成）に呼ばれる購読。 */
  onHeroineMet(fn: (id: string) => void): void;
}

export interface Star {
  questId: string;
  areaId: string;
  /** 着地点 [x, y, z]。 */
  pos: [number, number, number];
}

export interface QuestEvents {
  accepted: [questId: string, type: QuestType];
  completed: [questId: string, type: QuestType, rewards: Granted];
  abandoned: [questId: string];
  /** 一覧（進行中・履歴・ログ）が変わった。 */
  changed: [];
  starFell: [star: Star];
  starCleared: [];
  /** 結びついた委託を破棄した。実際のタスク取り消しは移植2（Hub）がここで行う。 */
  commissionCancelRequested: [taskId: string, questId: string];
}

/**
 * 掲示板のクエスト（Godot の autoload/quest_manager.gd の掲示板の部分）。
 * 受注中は GameState.quests、終わったもの（達成・破棄）は GameState.questHistory に保存する。
 * 全タイプ合わせて maxActive 件まで、履歴は新しい historyMax 件まで。
 */
export class QuestManager {
  readonly events = new Emitter<QuestEvents>();
  maxActive = 10;
  historyMax = 100;
  starChance = 0.2;
  templates = new Map<string, Template>();
  readonly rng: Rng;
  /** 星の着地点用（落ちるかの判定の乱数列とは分けておく）。 */
  readonly posRng: Rng;
  private star: Star | null = null;
  private readonly bus: EventBus;

  constructor(
    readonly state: GameState,
    readonly world: QuestWorld,
    opts: { rng?: Rng; posRng?: Rng; data?: QuestsData } = {},
  ) {
    this.bus = state.bus;
    this.rng = opts.rng ?? new Rng();
    this.posRng = opts.posRng ?? new Rng();
    this.loadTemplates(opts.data ?? (questsJson as unknown as QuestsData));
    world.onHeroineMet((id) => this.onHeroineMet(id));
    state.events.on("worldLoaded", () => this.clearStar());
  }

  loadTemplates(data: QuestsData): void {
    this.templates.clear();
    this.maxActive = Math.max(toInt(data.max_active, 10), 1);
    this.historyMax = Math.max(toInt(data.history_max, 100), 1);
    for (const t of data.templates ?? []) if (isRecord(t) && typeof t.type === "string" && t.type !== "") this.templates.set(t.type, t);
    this.starChance = Math.min(Math.max(toNum(this.templates.get(TYPE_STAR)?.chance, 0.2), 0), 1);
  }

  seedRandom(value: number): void {
    this.rng.seed(value);
    this.posRng.seed(value + 1);
  }

  // ---------------------------------------------------------------- 報酬の式（ここだけに定義する）

  /** 開発の委託の報酬。EXP = 基本値 + floor(消費トークン数 / tokens_per_exp)、ゴールドは固定。トークン数が不明（負）なら 0 として数える。 */
  commissionRewards(tokens: number): { exp: number; gold: number } {
    const r = this.templates.get(TYPE_COMMISSION)?.rewards ?? {};
    const per = Math.max(toInt(r.tokens_per_exp, 1000), 1);
    return { exp: toInt(r.base_exp, 100) + Math.floor(Math.max(toInt(tokens, 0), 0) / per), gold: toInt(r.gold, 100) };
  }

  // ---------------------------------------------------------------- 掲示板に出るもの（オファー）

  getOffers(): Offer[] {
    const out: Omit<Offer, "accepted">[] = [];
    let tpl = this.templates.get(TYPE_SEARCH);
    if (tpl) {
      for (const hid of this.world.heroineIds()) {
        if (this.world.isMet(hid)) continue; // 会ったヒロインの捜索は、もう出ない
        const areas = this.world.roamAreas(hid).map((a) => this.world.areaName(a));
        out.push({
          offerId: `search:${hid}`,
          type: TYPE_SEARCH,
          target: hid,
          title: (tpl.title ?? "%sを探して").replace("%s", this.world.heroineName(hid)),
          description: tpl.description ?? "",
          hint: `ヒント：${areas.join("・")} のあたりにいるらしい`,
          rewards: plainRewards(tpl),
        });
      }
    }
    tpl = this.templates.get(TYPE_COMMISSION);
    if (tpl) {
      out.push({
        offerId: TYPE_COMMISSION,
        type: TYPE_COMMISSION,
        target: "",
        title: tpl.title ?? "開発の委託",
        description: tpl.description ?? "",
        hint: "",
        rewards: { ...(tpl.rewards ?? {}) },
      });
    }
    tpl = this.templates.get(TYPE_STAR);
    if (tpl) {
      out.push({
        offerId: "star",
        type: TYPE_STAR,
        target: "",
        title: tpl.title ?? "流れ星を拾う",
        description: tpl.description ?? "",
        hint: "",
        rewards: plainRewards(tpl),
      });
    }
    return out.map((o) => ({ ...o, accepted: this.offerTaken(o) }));
  }

  getOffer(offerId: string): Offer | undefined {
    return this.getOffers().find((o) => o.offerId === offerId);
  }

  private offerTaken(o: Omit<Offer, "accepted">): boolean {
    if (o.type === TYPE_SEARCH) return this.findActive(TYPE_SEARCH, o.target) !== "";
    if (o.type === TYPE_STAR) return this.findActive(TYPE_STAR) !== "";
    return false;
  }

  /** 受注できるか。できなければ理由（できるなら ""）。 */
  canAcceptOffer(offerId: string): string {
    const o = this.getOffer(offerId);
    if (!o) return "そのクエストはありません。";
    if (this.state.quests.length >= this.maxActive) {
      return `同時に受けられるクエストは${this.maxActive}件までです。履歴の画面から破棄するか、達成してから受けてください。`;
    }
    if (o.type === TYPE_SEARCH && o.accepted) return "このクエストはもう受けています。";
    if (o.type === TYPE_STAR && o.accepted) return "流れ星のクエストは同時に1件までです。";
    return "";
  }

  /** 受注する。成功したらクエストの id、できなければ ""（理由はトーストに出す）。 */
  acceptOffer(offerId: string): string {
    const reason = this.canAcceptOffer(offerId);
    if (reason !== "") {
      this.bus.toast(reason);
      return "";
    }
    const o = this.getOffer(offerId)!;
    const q: QuestInstance = {
      id: `q${this.nextSeq()}`,
      type: o.type,
      title: o.title,
      state: STATE_ACTIVE,
      acceptedAt: this.state.now(),
      finishedAt: 0,
      rewards: { ...o.rewards },
      target: o.target,
      taskId: "",
      heroine: "",
      tokens: -1,
      log: [],
    };
    this.state.quests.push(q);
    if (o.type === TYPE_COMMISSION) this.logInto(q, "システム", "system", "枠ができました。依頼の巻物をヒロインに渡すと、この枠と結びつきます。");
    this.bus.toast(`クエスト「${q.title}」を受けました！`);
    this.state.save();
    this.events.emit("accepted", q.id, q.type);
    this.events.emit("changed");
    return q.id;
  }

  private nextSeq(): number {
    this.state.questSeq += 1;
    return this.state.questSeq;
  }

  // ---------------------------------------------------------------- 検索

  getActiveQuests(): QuestInstance[] {
    return this.state.quests;
  }
  getHistory(): QuestInstance[] {
    return this.state.questHistory;
  }
  activeCount(): number {
    return this.state.quests.length;
  }

  /** 進行中と履歴から id で探す。 */
  getInstance(questId: string): QuestInstance | undefined {
    return this.state.quests.find((q) => q.id === questId) ?? this.state.questHistory.find((q) => q.id === questId);
  }

  private activeInstance(questId: string): QuestInstance | undefined {
    return this.state.quests.find((q) => q.id === questId);
  }

  /** 進行中の type（と target）のクエスト id（無ければ ""）。 */
  private findActive(type: QuestType, target = ""): string {
    return this.state.quests.find((q) => q.type === type && (target === "" || q.target === target))?.id ?? "";
  }

  // ---------------------------------------------------------------- 終了（達成・破棄）

  /** 進行中から外して履歴へ移す。 */
  private archive(q: QuestInstance, state: QuestState): void {
    const i = this.state.quests.indexOf(q);
    if (i >= 0) this.state.quests.splice(i, 1);
    q.state = state;
    q.finishedAt = this.state.now();
    this.state.questHistory.push(q);
    while (this.state.questHistory.length > this.historyMax) this.state.questHistory.shift();
  }

  /** 達成して報酬を付ける。報酬は進行中のうちに1回だけ（履歴に移るので二重には付かない）。 */
  private complete(questId: string, exp: number, gold: number): Granted | null {
    const q = this.activeInstance(questId);
    if (!q) return null;
    const granted: Granted = { exp, gold };
    q.granted = { exp, gold };
    this.archive(q, STATE_COMPLETED);
    this.state.addGold(gold);
    granted.levels = this.state.addExp(exp);
    this.bus.toast(`クエスト達成！「${q.title}」 EXP +${exp} / ${gold} G`);
    this.state.save();
    this.events.emit("completed", questId, q.type, granted);
    this.events.emit("changed");
    return granted;
  }

  /** 破棄する（進行中のものだけ）。結びついた委託があれば、取り消しの入口（commissionCancelRequested）を呼ぶ。 */
  abandon(questId: string): boolean {
    const q = this.activeInstance(questId);
    if (!q) return false;
    if (q.type === TYPE_COMMISSION && q.taskId !== "") {
      this.logInto(q, "システム", "system", "クエストを破棄しました。作業中のタスクを取り消します。");
      this.events.emit("commissionCancelRequested", q.taskId, q.id);
    }
    if (q.type === TYPE_STAR && this.star?.questId === questId) this.clearStar();
    this.archive(q, STATE_ABANDONED);
    this.bus.toast(`クエスト「${q.title}」を破棄しました。`);
    this.state.save();
    this.events.emit("abandoned", questId);
    this.events.emit("changed");
    return true;
  }

  // ---------------------------------------------------------------- 捜索

  private onHeroineMet(heroineId: string): void {
    for (const q of [...this.state.quests]) {
      if (q.type === TYPE_SEARCH && q.target === heroineId) this.complete(q.id, q.rewards.exp ?? 0, q.rewards.gold ?? 0);
    }
  }

  // ---------------------------------------------------------------- 流れ星

  /**
   * プレイヤーがエリアに入った。星のクエストを受けていて屋外なら、確率 starChance で星が落ちる。
   * playerPos（x, z）があれば、そこから6m前後の歩ける範囲に着地点を選ぶ。落ちたら Star を返す。
   */
  onAreaChanged(areaId: string, playerPos?: readonly [number, number]): Star | null {
    this.clearStar();
    const qid = this.findActive(TYPE_STAR);
    if (qid === "" || INDOOR_AREAS.includes(areaId)) return null;
    if (this.rng.next() >= this.starChance) return null;
    this.star = { questId: qid, areaId, pos: this.pickStarPosition(areaId, playerPos ?? [0, 0]) };
    this.events.emit("starFell", this.star);
    return this.star;
  }

  /** エリアを離れる。落ちている星は消える。 */
  onAreaLeaving(): void {
    this.clearStar();
  }

  /** 着地点：歩ける範囲（ぶらぶら歩く範囲）の候補12個から、プレイヤーから6m に最も近いもの。 */
  pickStarPosition(areaId: string, origin: readonly [number, number]): [number, number, number] {
    const rects = this.world.wanderRects(areaId);
    let best: [number, number, number] = [origin[0] + 4, 0.05, origin[1]];
    if (rects.length === 0) return best;
    let bestScore = Infinity;
    for (let i = 0; i < 12; i++) {
      const r = rects[this.posRng.int(rects.length)]!;
      const pos: [number, number, number] = [this.posRng.range(r[0], r[2]), 0.05, this.posRng.range(r[1], r[3])];
      const score = Math.abs(Math.hypot(pos[0] - origin[0], pos[2] - origin[1]) - 6);
      if (score < bestScore) {
        bestScore = score;
        best = pos;
      }
    }
    return best;
  }

  /** いま落ちている星（無ければ null）。 */
  getStar(): Star | null {
    return this.star;
  }

  clearStar(): void {
    if (!this.star) return;
    this.star = null;
    this.events.emit("starCleared");
  }

  /** 星を拾った。流れ星のクエストを達成にする。付与した報酬（拾えなければ null）。 */
  collectStar(questId: string): Granted | null {
    const q = this.activeInstance(questId);
    if (!q || q.type !== TYPE_STAR) return null;
    if (this.star?.questId === questId) this.clearStar();
    return this.complete(questId, q.rewards.exp ?? 0, q.rewards.gold ?? 0);
  }

  // ---------------------------------------------------------------- 開発の委託（巻物を渡す以降の入口。中身は移植2）

  /** まだ巻物と結びついていない委託の枠（無ければ ""）。古い順。 */
  findOpenCommission(): string {
    return this.state.quests.find((q) => q.type === TYPE_COMMISSION && q.taskId === "")?.id ?? "";
  }

  /** 巻物を渡すとき、空いている枠に taskId と担当を結びつける。枠が無ければ ""。 */
  bindCommission(taskId: string, heroineId: string): string {
    const qid = this.findOpenCommission();
    if (qid === "" || taskId === "") return "";
    const q = this.activeInstance(qid)!;
    q.taskId = taskId;
    q.heroine = heroineId;
    this.logInto(q, "システム", "system", `${this.world.heroineName(heroineId)}が依頼を受け取りました。`);
    this.state.save();
    this.events.emit("changed");
    return qid;
  }

  /** taskId に結びついた進行中の委託の id（無ければ ""）。 */
  commissionForTask(taskId: string): string {
    if (taskId === "") return "";
    return this.state.quests.find((q) => q.type === TYPE_COMMISSION && q.taskId === taskId)?.id ?? "";
  }

  /** 完了時：消費トークン数から報酬を付ける。同じ taskId の報酬は1回だけ。付与した報酬（無ければ null）。 */
  completeCommission(taskId: string, tokens: number): Granted | null {
    const qid = this.commissionForTask(taskId);
    if (qid === "" || this.state.hasRewarded(taskId)) return null;
    const q = this.activeInstance(qid)!;
    q.tokens = tokens;
    const r = this.commissionRewards(tokens);
    this.state.markRewarded(taskId);
    return this.complete(qid, r.exp, r.gold);
  }

  // ---------------------------------------------------------------- 対話ログ

  /** ログを1件足す。kind は LOG_KINDS のどれか。 */
  appendLog(questId: string, who: string, kind: string, text: string, at = -1): boolean {
    const q = this.getInstance(questId);
    if (!q || !isLogKind(kind)) return false;
    this.logInto(q, who, kind, text, at);
    return true;
  }

  private logInto(q: QuestInstance, who: string, kind: LogKind, text: string, at = -1): void {
    const chars = Array.from(text);
    q.log.push({ t: at >= 0 ? at : this.state.now(), who, kind, text: chars.length > MAX_LOG_TEXT ? chars.slice(0, MAX_LOG_TEXT).join("") : text });
    while (q.log.length > MAX_LOG_ENTRIES) q.log.shift();
    this.events.emit("changed");
  }

  /** ログを丸ごと置き換える（Hub の history から作り直すとき）。知らない種類の項目は捨てる。 */
  setLog(questId: string, entries: ReadonlyArray<Partial<LogEntry> & { kind?: string }>): boolean {
    const q = this.getInstance(questId);
    if (!q) return false;
    q.log = [];
    for (const e of entries) {
      if (isRecord(e) && typeof e.kind === "string" && isLogKind(e.kind)) {
        this.logInto(q, String(e.who ?? ""), e.kind, String(e.text ?? ""), toInt(e.t, -1));
      }
    }
    return true;
  }

  getLog(questId: string): LogEntry[] {
    return structuredClone(this.getInstance(questId)?.log ?? []);
  }
}

function isLogKind(kind: string): kind is LogKind {
  return (LOG_KINDS as readonly string[]).includes(kind);
}

function plainRewards(tpl: Template): Record<string, number> {
  const r = tpl.rewards ?? {};
  return { exp: toInt(r.exp, 0), gold: toInt(r.gold, 0) };
}

// ---------------------------------------------------------------- 表示用

export function typeLabel(type: string): string {
  switch (type) {
    case TYPE_SEARCH:
      return "捜索";
    case TYPE_COMMISSION:
      return "委託";
    case TYPE_STAR:
      return "流れ星";
  }
  return type;
}

/** 状態の表示。委託は巻物と結びついていれば taskStateText(taskId)（移植2で Hub の状態を渡す）、無ければ「巻物待ち」。 */
export function stateLabel(q: QuestInstance, taskStateText: (taskId: string) => string = () => "進行中"): string {
  switch (q.state) {
    case STATE_ACTIVE:
      if (q.type === TYPE_COMMISSION) return q.taskId !== "" ? taskStateText(q.taskId) : "巻物待ち";
      return "進行中";
    case STATE_COMPLETED:
      return "達成";
    case STATE_ABANDONED:
      return "破棄";
  }
  return "";
}

/** 報酬の説明（委託は式のまま、達成後は実際に付いた値）。 */
export function rewardText(q: QuestInstance): string {
  if (q.granted) return `EXP ${q.granted.exp} ／ ${q.granted.gold} G`;
  const r = q.rewards;
  if (q.type === TYPE_COMMISSION) return `EXP ${r.base_exp ?? 100}＋消費トークン${r.tokens_per_exp ?? 1000}ごとに1 ／ ${r.gold ?? 100} G`;
  return `EXP ${r.exp ?? 0} ／ ${r.gold ?? 0} G`;
}

/** 時刻（unix 秒）を「月/日 時:分」に。0 以下なら「―」。 */
export function formatTime(unix: number): string {
  if (unix <= 0) return "―";
  const d = new Date(unix * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
