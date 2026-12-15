import { Emitter } from "./emitter";
import type { EventBus } from "./eventBus";
import type { GameState } from "./gameState";
import { cappedLog } from "./gameState";
import type { HubClient, HubMessage } from "./hubClient";
import { PROTOCOL } from "./hubClient";
import { Items, PROMPT_MAX_LENGTH } from "./items";
import type { NpcDirector } from "./npcDirector";
import type { QuestManager } from "./questManager";
import { isRecord, left, toInt, toNum } from "./text";
import type { LogEntry, LogKind } from "./types";
import { LOG_KINDS } from "./types";

export const SUBMIT_TIMEOUT_SEC = 10;
export const SAVE_RESULT_TEXT = 1500;
export const REVISE_MAX = 4000;
export const FULL_LOG_KEEP = 8;
const TERMINAL = ["success", "failure", "cancelled"];

export interface HubOption {
  id: string;
  label: string;
  kind?: string;
}
export interface HubQuestion {
  question_id: string;
  kind: string;
  text: string;
  options: HubOption[];
  allow_text: boolean;
  detail: Record<string, unknown>;
}
export interface Usage {
  total_tokens?: number;
  known?: boolean;
  [key: string]: unknown;
}
export interface ResultInfo {
  summary: string;
  branch: string;
  worktree: string;
  diff_stat: string;
  usage: Usage;
  acceptance?: { ok: boolean; tail: string };
}

/** 画面に出す委託タスクの状態（Godot の Commission.tasks[task_id]）。 */
export interface CommissionTask {
  id: string;
  heroine: string;
  /** Hub の status：waiting_input / running / verifying / awaiting_review / ... */
  state: string;
  round: number;
  /** waiting_input のときの質問（無ければ null）。 */
  question: HubQuestion | null;
  /** awaiting_review のときの納品（無ければ null）。 */
  ready: ResultInfo | null;
  usage: Usage;
  step: string;
  /** いまの質問にはもう答えた。 */
  answered: boolean;
  /** 承認を送って結果待ち。 */
  approving: boolean;
  quest_id: string;
}

export interface CommissionEvents {
  /** 一覧・状態が変わった。 */
  changed: [];
  /** 委託が終わった（報酬あり／なし）。 */
  finished: [taskId: string, status: string, summary: string];
  /** 履歴ログが届いた。 */
  logChanged: [questId: string];
  /**
   * ヒロインに話しかけられた。renderer が attachUi() 済みなら、質問または納品の画面を出し、
   * 終わったら npc.finishInteraction(heroine) を呼ぶ。
   * kind: "ask" | "deliver"
   */
  conversation: [heroineId: string, taskId: string, kind: string];
}

export type SubmitResult =
  | { ok: true; taskId: string; question: HubQuestion | null; cancelled?: false }
  | { ok: false; reason: string; cancelled?: boolean; taskId?: string };

export type SimpleResult = { ok: boolean; reason?: string };

interface Pending {
  heroine: string;
  scrollId: string;
  project: string;
  done: boolean;
  question: HubQuestion | null;
  error: string;
  wake: (() => void) | null;
}

export function tokensOf(usage: Usage | undefined): number {
  if (!usage || usage.known !== true) return 0;
  return Math.max(toInt(usage.total_tokens, 0), 0);
}

export function tokensText(usage: Usage | undefined): string {
  return usage && usage.known === true ? `${tokensOf(usage)}` : "不明";
}

function parseQuestion(m: Record<string, unknown>): HubQuestion {
  return {
    question_id: String(m.question_id ?? ""),
    kind: String(m.kind ?? ""),
    text: String(m.text ?? ""),
    options: (Array.isArray(m.options) ? m.options : []).filter(isRecord).map((o) => ({
      id: String(o.id ?? ""),
      label: String(o.label ?? o.id ?? ""),
      ...(typeof o.kind === "string" ? { kind: o.kind } : {}),
    })),
    allow_text: m.allow_text === true,
    detail: isRecord(m.detail) ? { ...m.detail } : {},
  };
}

function parseUsage(v: unknown): Usage {
  return isRecord(v) ? { ...v } : {};
}

function parseReady(m: Record<string, unknown>): ResultInfo {
  const r: ResultInfo = {
    summary: String(m.summary ?? ""),
    branch: String(m.branch ?? ""),
    worktree: String(m.worktree ?? ""),
    diff_stat: String(m.diff_stat ?? ""),
    usage: parseUsage(m.usage),
  };
  if (isRecord(m.acceptance)) r.acceptance = { ok: m.acceptance.ok === true, tail: String(m.acceptance.tail ?? "") };
  return r;
}

function cappedResult(r: ResultInfo): ResultInfo {
  const c: ResultInfo = {
    summary: left(r.summary, SAVE_RESULT_TEXT),
    branch: left(r.branch, 200),
    worktree: left(r.worktree, 400),
    diff_stat: left(r.diff_stat, SAVE_RESULT_TEXT),
    usage: { ...r.usage },
  };
  if (r.acceptance) c.acceptance = { ok: r.acceptance.ok, tail: left(r.acceptance.tail, SAVE_RESULT_TEXT) };
  return c;
}

/**
 * 開発の委託（Godot の autoload/commission.gd の移植）。
 * 巻物を渡す → 最初の確認 → 作業 → 質問 → 納品 → 承認／差し戻し → 報酬 → ack。
 * 画面は持たない。renderer は tasks と events を読み、submit / decideStart / answer / review を呼ぶ。
 */
export class Commission {
  readonly events = new Emitter<CommissionEvents>();
  readonly tasks = new Map<string, CommissionTask>();
  /** renderer が会話の画面を持つなら true（attachUi）。false なら納品は自動で受け取る。 */
  hasUi = false;
  /** 次の submit に付ける params（テスト用：Hub の mock の台本）。 */
  debugParams: Record<string, unknown> | null = null;

  private readonly answeredQ = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  private readonly fullLogs = new Map<string, LogEntry[]>();
  private seq = 0;
  private readonly offs: Array<() => void> = [];

  constructor(
    private readonly hub: HubClient,
    private readonly state: GameState,
    private readonly quests: QuestManager,
    private readonly npc: NpcDirector,
    private readonly bus?: EventBus,
  ) {
    const h = hub.events;
    this.offs.push(
      h.on("snapshot", (list) => this.onSnapshot(list)),
      h.on("event", (m) => this.onEvent(m)),
      h.on("question", (m) => this.onQuestion(m)),
      h.on("resultReady", (m) => this.onResultReady(m)),
      h.on("history", (m) => this.onHistory(m)),
      h.on("errorReceived", (id, msg) => this.onError(id, msg)),
      quests.events.on("commissionCancelRequested", (taskId) => this.onCancelRequested(taskId)),
      npc.events.on("interactionStarted", (id, kind) => this.onInteractionStarted(id, kind)),
      state.events.on("inventoryChanged", () => this.onInventoryChanged()),
    );
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
    this.events.clear();
  }

  // ---------------------------------------------------------------- 問い合わせ

  /** 渡せない理由（渡せるなら ""）。 */
  handoverReason(heroineId: string): string {
    if (!this.hub.isReady() || this.hub.protocol < PROTOCOL) return "Hub につながっていません。";
    if (!this.hub.hasHeroine(heroineId)) return "この子は Hub に登録されていません。";
    if (this.quests.findOpenCommission() === "") return "開いている委託の枠がありません。掲示板で委託を受けてください。";
    if (this.isBusy(heroineId)) return "いま別の依頼を進めています。";
    if (this.hub.projects.length === 0) return "Hub に作業場（プロジェクト）が登録されていません。";
    return "";
  }

  isBusy(heroineId: string): boolean {
    for (const t of this.tasks.values()) if (t.heroine === heroineId) return true;
    for (const q of this.state.quests) if (q.type === "commission" && q.taskId !== "" && q.heroine === heroineId) return true;
    for (const p of this.pending.values()) if (p.heroine === heroineId) return true;
    return false;
  }

  /** ヒロインが担当している委託タスク（無ければ null）。 */
  taskOf(heroineId: string): CommissionTask | null {
    for (const t of this.tasks.values()) if (t.heroine === heroineId) return t;
    return null;
  }

  stateText(taskId: string): string {
    const t = this.tasks.get(taskId);
    if (!t) return "作業中";
    if (t.state === "waiting_input") return t.answered ? "作業中" : "質問あり";
    if (t.state === "awaiting_review") return t.approving || this.hasResultScroll(taskId, t.round) ? "レビュー待ち" : "納品待ち";
    return "作業中";
  }

  // ---------------------------------------------------------------- 依頼を渡す

  /**
   * 巻物を渡して Hub に依頼を出し、最初の確認（approval）か started を待つ。巻物はまだ消費しない。
   * isOpen：渡す画面がまだ開いているか。確認が届く前に画面が閉じられていたら、確認に「拒否」を返して
   * ヒロインを解放する（Godot 版の「納品の途中で画面を閉じた」不具合の修正をここに持つ）。
   */
  async submit(scrollId: string, heroineId: string, projectId: string, isOpen: () => boolean = () => true): Promise<SubmitResult> {
    const reason = this.handoverReason(heroineId);
    if (reason !== "") return { ok: false, reason };
    const scroll = this.state.getScroll(scrollId);
    if (!scroll || scroll.item_id !== "request_scroll") return { ok: false, reason: "依頼の巻物がありません。" };
    if (!this.hub.projects.some((p) => p.id === projectId)) return { ok: false, reason: "作業場を選んでください。" };
    const prompt = String(scroll.prompt ?? "");
    if (prompt.trim() === "") return { ok: false, reason: "巻物の本文が空です。" };
    const questId = this.quests.findOpenCommission();
    const taskId = this.newTaskId();
    const p: Pending = { heroine: heroineId, scrollId, project: projectId, done: false, question: null, error: "", wake: null };
    this.pending.set(taskId, p);
    const msg: Record<string, unknown> = { type: "submit", task_id: taskId, quest_id: questId, agent: heroineId, project: projectId, prompt };
    if (this.debugParams) msg.params = this.debugParams;
    if (!this.hub.sendJson(msg)) {
      this.pending.delete(taskId);
      return { ok: false, reason: "Hub に送れませんでした。" };
    }
    await this.waitDone(p, SUBMIT_TIMEOUT_SEC * 1000);
    if (!p.done) {
      this.pending.delete(taskId);
      this.hub.sendJson({ type: "cancel", task_id: taskId });
      return { ok: false, reason: "Hub から返事がありませんでした。" };
    }
    if (p.error !== "") {
      this.pending.delete(taskId);
      return { ok: false, reason: p.error };
    }
    if (!isOpen()) {
      // 確認を待つあいだに画面が閉じられた：許可を出さずに断り、巻物はそのまま残す。
      await this.decideStart(taskId, false);
      return { ok: false, reason: "渡すのをやめました。", cancelled: true, taskId };
    }
    return { ok: true, taskId, question: p.question };
  }

  /** 最初の確認への返事。許可すると巻物を受け取らせ、委託を結びつけて作業が始まる。拒否は巻物を残す。 */
  async decideStart(taskId: string, allow: boolean): Promise<SimpleResult & { allowed?: boolean }> {
    const p = this.pending.get(taskId);
    if (!p) return { ok: false, reason: "この依頼はもう無効です。" };
    if (p.question) {
      this.hub.sendJson({ type: "answer", task_id: taskId, question_id: p.question.question_id, option_id: allow ? "allow" : "deny" });
      this.answeredQ.add(p.question.question_id);
    } else if (!allow) {
      this.hub.sendJson({ type: "cancel", task_id: taskId });
    }
    this.pending.delete(taskId);
    if (!allow) return { ok: true, allowed: false };
    const scroll = this.state.getScroll(p.scrollId);
    const prompt = String(scroll?.prompt ?? "");
    const qid = this.quests.bindCommission(taskId, p.heroine);
    if (qid === "") {
      // 確認のあいだに委託が破棄された：作業を取り消し、巻物は残す
      this.hub.sendJson({ type: "cancel", task_id: taskId });
      return { ok: false, reason: "委託の枠がありませんでした。" };
    }
    if (scroll) this.state.removeScroll(scroll.id);
    const q = this.quests.getInstance(qid)!;
    q.prompt = left(prompt, PROMPT_MAX_LENGTH);
    q.project = p.project;
    this.quests.appendLog(qid, this.state.playerName || "あなた", "prompt", left(prompt, 400));
    this.tasks.set(taskId, {
      id: taskId,
      heroine: p.heroine,
      state: "running",
      round: 1,
      question: null,
      ready: null,
      usage: {},
      step: "",
      answered: false,
      approving: false,
      quest_id: qid,
    });
    this.syncNpc(taskId);
    this.state.save();
    this.events.emit("changed");
    return { ok: true, allowed: true };
  }

  // ---------------------------------------------------------------- 質問に答える

  answerReason(taskId: string, optionId: string, text: string): string {
    const t = this.tasks.get(taskId);
    if (!t || t.state !== "waiting_input" || !t.question) return "いまは答える質問がありません。";
    if (optionId !== "") {
      if (!t.question.options.some((o) => o.id === optionId)) return "その選択肢はありません。";
    } else if (text.trim() === "" || !t.question.allow_text) return "答えを選ぶか、書いてください。";
    return "";
  }

  answer(taskId: string, optionId: string, text = ""): SimpleResult {
    const reason = this.answerReason(taskId, optionId, text);
    if (reason !== "") return { ok: false, reason };
    const t = this.tasks.get(taskId)!;
    const msg: Record<string, unknown> = { type: "answer", task_id: taskId, question_id: t.question!.question_id };
    if (optionId !== "") msg.option_id = optionId;
    else msg.text = text;
    if (!this.hub.sendJson(msg)) return { ok: false, reason: "Hub に送れませんでした。" };
    this.answeredQ.add(t.question!.question_id);
    t.answered = true;
    t.question = null;
    t.state = "running";
    this.syncNpc(taskId);
    this.events.emit("changed");
    return { ok: true };
  }

  // ---------------------------------------------------------------- 納品

  resultScrollOf(taskId: string, round: number) {
    return this.state.scrolls.find((s) => s.item_id === "result_scroll" && s.task_id === taskId && toInt(s.round, 1) === round) ?? null;
  }

  hasResultScroll(taskId: string, round: number): boolean {
    return this.resultScrollOf(taskId, round) !== null;
  }

  /** 納品を受け取って「完成した巻物」を持ち物に入れる（納品の会話のあと）。 */
  receiveResult(taskId: string): SimpleResult {
    const t = this.tasks.get(taskId);
    if (!t || t.state !== "awaiting_review" || !t.ready) return { ok: false, reason: "納品はありません。" };
    if (!this.hasResultScroll(taskId, t.round)) {
      const q = this.quests.getInstance(t.quest_id);
      const s = this.state.addScroll({
        item_id: "result_scroll",
        title: q?.title ?? "完成した巻物",
        task_id: taskId,
        round: t.round,
        prompt: left(t.ready.summary, SAVE_RESULT_TEXT),
        created_at: this.state.now(),
        result: cappedResult(t.ready),
      });
      if (!s) return { ok: false, reason: "巻物をこれ以上持てません。" };
      this.state.save();
    }
    this.syncNpc(taskId);
    this.events.emit("changed");
    return { ok: true };
  }

  /** approve か revise。revise は text（4000文字まで）が要る。 */
  review(taskId: string, decision: "approve" | "revise", text = ""): SimpleResult {
    const t = this.tasks.get(taskId);
    if (!t || t.state !== "awaiting_review") return { ok: false, reason: "いまはレビューできません。" };
    if (decision === "approve" && t.approving) return { ok: true };
    if (decision === "revise" && (text.trim() === "" || Array.from(text).length > REVISE_MAX)) {
      return { ok: false, reason: `直してほしいことを${REVISE_MAX}文字以内で書いてください。` };
    }
    const msg: Record<string, unknown> = { type: "review", task_id: taskId, decision };
    if (decision === "revise") msg.text = text;
    if (!this.hub.sendJson(msg)) return { ok: false, reason: "Hub に送れませんでした。" };
    if (decision === "approve") {
      t.approving = true;
    } else {
      this.removeResultScrolls(taskId);
      this.quests.appendLog(t.quest_id, this.state.playerName || "あなた", "revision", left(text, 400));
      t.state = "running";
      t.round += 1;
      t.ready = null;
      t.answered = false;
    }
    this.syncNpc(taskId);
    this.events.emit("changed");
    return { ok: true };
  }

  // ---------------------------------------------------------------- 履歴

  requestHistory(taskId: string): void {
    if (this.hub.isReady()) this.hub.sendJson({ type: "history", task_id: taskId });
  }

  hasFullLog(questId: string): boolean {
    return this.fullLogs.has(questId);
  }

  /** 画面に出すログ：メモリにある全文を優先し、無ければセーブされた写し。 */
  displayLog(questId: string): LogEntry[] {
    const full = this.fullLogs.get(questId);
    return full ? structuredClone(full) : this.quests.getLog(questId);
  }

  // ---------------------------------------------------------------- 画面とのつなぎ

  /** 会話の画面を持つ renderer が呼ぶ。以後、話しかけには "conversation" を出して待つ。 */
  attachUi(): void {
    this.hasUi = true;
  }

  detachUi(): void {
    this.hasUi = false;
  }

  // ---------------------------------------------------------------- Hub からの知らせ

  private onSnapshot(list: Record<string, unknown>[]): void {
    const known = new Set<string>();
    for (const e of list) {
      const taskId = String(e.task_id ?? "");
      if (taskId === "" || typeof e.heroine !== "string" || e.heroine === "") continue;
      known.add(taskId);
      if (this.pending.has(taskId)) continue;
      const status = String(e.status ?? "");
      if (TERMINAL.includes(status)) {
        this.finalize(taskId, status, String(e.summary ?? ""), parseUsage(e.usage));
        continue;
      }
      const qid = this.quests.commissionForTask(taskId);
      if (qid === "") {
        this.hub.sendJson({ type: "cancel", task_id: taskId });
        continue;
      }
      let t = this.tasks.get(taskId);
      if (!t) {
        t = { id: taskId, heroine: e.heroine, state: status, round: 1, question: null, ready: null, usage: {}, step: "", answered: false, approving: false, quest_id: qid };
        this.tasks.set(taskId, t);
      }
      t.state = status;
      t.round = Math.max(toInt(e.round, 1), 1);
      t.step = String(e.step ?? "");
      t.usage = parseUsage(e.usage);
      t.question = null;
      t.ready = null;
      t.answered = false;
      if (status === "waiting_input" && isRecord(e.pending_question)) {
        t.question = parseQuestion(e.pending_question);
        t.answered = this.answeredQ.has(t.question.question_id);
      } else if (status === "awaiting_review" && isRecord(e.result_ready)) {
        t.ready = parseReady(e.result_ready);
        if (isRecord(e.result_ready) && isRecord(e.result_ready.usage)) t.usage = parseUsage(e.result_ready.usage);
      }
      if (status !== "awaiting_review") t.approving = false;
      this.syncNpc(taskId);
    }
    // Hub が知らない依頼：巻物を返す。ローカルだけにあるタスクも忘れる。
    for (const q of [...this.state.quests]) {
      if (q.type === "commission" && q.taskId !== "" && !known.has(q.taskId) && !this.pending.has(q.taskId)) {
        this.release(q.id, "cancelled", "Hub にこの依頼が残っていませんでした。");
      }
    }
    for (const [id, t] of [...this.tasks]) {
      if (!known.has(id) && !this.pending.has(id)) {
        this.tasks.delete(id);
        this.npc.setTask(t.heroine, null);
      }
    }
    this.events.emit("changed");
  }

  private onEvent(m: HubMessage): void {
    const taskId = String(m.task_id ?? "");
    const p = this.pending.get(taskId);
    switch (m.type) {
      case "started": {
        if (p) {
          if (!p.done) this.finishPending(p);
          return;
        }
        const t = this.tasks.get(taskId);
        if (!t) return;
        t.state = "running";
        t.round = Math.max(toInt(m.round, t.round), 1);
        t.question = null;
        t.ready = null;
        this.syncNpc(taskId);
        this.events.emit("changed");
        return;
      }
      case "progress": {
        const t = this.tasks.get(taskId);
        if (!t) return;
        if (typeof m.step === "string") t.step = m.step;
        if (t.state === "waiting_input" && !t.question) t.state = "running";
        this.syncNpc(taskId);
        this.events.emit("changed");
        return;
      }
      case "result":
        if (p) return;
        this.finalize(taskId, String(m.status ?? ""), String(m.summary ?? ""), parseUsage(m.usage));
        return;
      default:
    }
  }

  private onQuestion(m: HubMessage): void {
    const taskId = String(m.task_id ?? "");
    const q = parseQuestion(m);
    const p = this.pending.get(taskId);
    if (p) {
      if (q.kind === "approval" && !p.done) {
        p.question = q;
        this.finishPending(p);
      }
      return;
    }
    const t = this.tasks.get(taskId);
    if (!t) return;
    t.state = "waiting_input";
    t.question = q;
    t.answered = this.answeredQ.has(q.question_id);
    this.syncNpc(taskId);
    this.events.emit("changed");
  }

  private onResultReady(m: HubMessage): void {
    const taskId = String(m.task_id ?? "");
    const t = this.tasks.get(taskId);
    if (!t) return;
    t.state = "awaiting_review";
    t.round = Math.max(toInt(m.round, t.round), 1);
    t.ready = parseReady(m);
    t.usage = t.ready.usage;
    t.question = null;
    t.answered = false;
    t.approving = false;
    this.syncNpc(taskId);
    this.events.emit("changed");
  }

  private onError(taskId: string, message: string): void {
    const p = this.pending.get(taskId);
    if (p && !p.done) {
      p.error = message;
      this.finishPending(p);
    }
  }

  private onHistory(m: HubMessage): void {
    const taskId = String(m.task_id ?? "");
    const qid = this.questOfTask(taskId);
    if (qid === "") return;
    const entries: LogEntry[] = [];
    for (const e of Array.isArray(m.entries) ? m.entries : []) {
      if (!isRecord(e)) continue;
      const kind = typeof e.kind === "string" && (LOG_KINDS as readonly string[]).includes(e.kind) ? (e.kind as LogKind) : "system";
      entries.push({ t: toNum(e.ts, 0), who: this.whoOf(String(e.actor ?? "")), kind, text: String(e.text ?? "") });
    }
    this.fullLogs.delete(qid);
    this.fullLogs.set(qid, entries);
    while (this.fullLogs.size > FULL_LOG_KEEP) this.fullLogs.delete(this.fullLogs.keys().next().value!);
    this.quests.setLog(qid, cappedLog(entries));
    this.state.save();
    this.events.emit("logChanged", qid);
  }

  private whoOf(actor: string): string {
    if (actor === "player") return this.state.playerName || "あなた";
    if (actor === "hub" || actor === "") return "Hub";
    return actor;
  }

  // ---------------------------------------------------------------- 終わり

  private finalize(taskId: string, status: string, summary: string, usage: Usage): void {
    const qid = this.quests.commissionForTask(taskId);
    const t = this.tasks.get(taskId);
    if (qid === "") {
      this.forget(taskId);
      this.hub.ack(taskId);
      return;
    }
    if (status === "success") {
      this.requestHistory(taskId);
      this.removeResultScrolls(taskId);
      this.quests.completeCommission(taskId, tokensOf(usage.known !== undefined ? usage : t?.usage));
    } else {
      this.release(qid, status, summary);
    }
    this.forget(taskId);
    this.hub.ack(taskId);
    this.events.emit("finished", taskId, status, summary);
    this.events.emit("changed");
  }

  /** 失敗・取り消し：委託の結びつきを外し、巻物を返す。 */
  private release(qid: string, status: string, summary: string): void {
    const q = this.quests.getInstance(qid);
    if (!q) return;
    const word = status === "cancelled" ? "取り消されました" : "失敗しました";
    this.quests.appendLog(qid, "システム", "system", left(`${word}：${summary}`, 400));
    const taskId = q.taskId;
    const heroine = q.heroine;
    q.taskId = "";
    q.heroine = "";
    if (taskId !== "") this.removeResultScrolls(taskId);
    if (heroine !== "") this.npc.setTask(heroine, null);
    const prompt = typeof q.prompt === "string" ? q.prompt : "";
    if (prompt !== "") {
      this.state.addScroll({ item_id: "request_scroll", title: Items.makeTitle(prompt), prompt, created_at: this.state.now() });
    }
    this.bus?.toast(`依頼は${word}。巻物を返してもらいました。`);
    this.state.save();
    this.events.emit("changed");
  }

  private forget(taskId: string): void {
    const t = this.tasks.get(taskId);
    this.tasks.delete(taskId);
    if (t) this.npc.setTask(t.heroine, null);
  }

  /** 委託を破棄した（QuestManager.abandon）：タスクを忘れて Hub に取り消しを送る。 */
  private onCancelRequested(taskId: string): void {
    const t = this.tasks.get(taskId);
    this.tasks.delete(taskId);
    if (t) this.npc.setTask(t.heroine, null);
    this.removeResultScrolls(taskId);
    if (this.hub.isReady()) this.hub.sendJson({ type: "cancel", task_id: taskId });
    this.events.emit("changed");
  }

  private removeResultScrolls(taskId: string): void {
    for (const s of [...this.state.scrolls]) {
      if (s.item_id === "result_scroll" && s.task_id === taskId) this.state.removeScroll(s.id);
    }
  }

  // ---------------------------------------------------------------- NPC・会話

  private syncNpc(taskId: string): void {
    const t = this.tasks.get(taskId);
    if (!t) return;
    this.npc.setTask(t.heroine, {
      id: taskId,
      state: t.state,
      answered: t.answered,
      received: t.approving || this.hasResultScroll(taskId, t.round),
    });
  }

  private onInventoryChanged(): void {
    for (const t of this.tasks.values()) if (t.state === "awaiting_review") this.syncNpc(t.id);
  }

  private onInteractionStarted(heroineId: string, kind: string): void {
    const t = this.taskOf(heroineId);
    if (!t) return;
    this.npc.holdInteraction(heroineId);
    if (this.hasUi) {
      this.events.emit("conversation", heroineId, t.id, kind);
      return;
    }
    if (kind === "deliver") this.receiveResult(t.id);
    this.npc.finishInteraction(heroineId);
  }

  private questOfTask(taskId: string): string {
    const q = [...this.state.quests, ...this.state.questHistory].find((x) => x.taskId === taskId);
    return q?.id ?? "";
  }

  // ---------------------------------------------------------------- 内部

  private newTaskId(): string {
    const hex = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
    this.seq += 1;
    return `g${this.state.now()}-${hex}${String(this.seq % 100).padStart(2, "0")}`;
  }

  private finishPending(p: Pending): void {
    p.done = true;
    p.wake?.();
  }

  private waitDone(p: Pending, ms: number): Promise<void> {
    if (p.done) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        p.wake = null;
        resolve();
      }, ms);
      p.wake = () => {
        clearTimeout(timer);
        p.wake = null;
        resolve();
      };
    });
  }
}
