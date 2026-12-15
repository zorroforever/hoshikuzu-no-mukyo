import { Emitter } from "./emitter";
import type { KeyValueStore } from "./gameState";
import { isRecord, toInt } from "./text";

/** Hub の通信プロトコルの版。これ未満の Hub とは委託をしない。 */
export const PROTOCOL = 3;
export const DEFAULT_HUB_URL = "ws://127.0.0.1:8765";
export const HUB_SETTINGS_KEY = "hoshikuzu.hub";

export type HubState = "DISABLED" | "DISCONNECTED" | "CONNECTING" | "AUTHENTICATING" | "CONNECTED" | "AUTH_FAILED";

export interface HubAgent {
  id: string;
  name: string;
  requires_approval?: boolean;
  capabilities?: unknown;
  [key: string]: unknown;
}
export interface HubProject {
  id: string;
  name: string;
}
export interface HubHeroine {
  id: string;
  agent: string;
}
export interface HubLimits {
  max_prompt_chars?: number;
  question_timeout_sec?: number;
  [key: string]: unknown;
}

/** Hub からの1通。type 以外は種類ごと。 */
export type HubMessage = { type: string; [key: string]: unknown };

/** ブラウザの WebSocket と ws の両方が満たす最小の形。 */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

export interface HubClientOptions {
  url?: string;
  token?: string;
  clientName?: string;
  socketFactory?: SocketFactory;
  /** 再接続の待ち（秒）。 */
  backoffMin?: number;
  backoffMax?: number;
  /** 接続（welcome / snapshot まで）の待ち（秒）。 */
  connectTimeout?: number;
}

export interface HubClientEvents {
  stateChanged: [state: HubState];
  /** 接続が確立した（snapshot を受けた）。 */
  connected: [];
  disconnected: [];
  /** 全タスクの状態（接続のたびに届く）。 */
  snapshot: [tasks: Record<string, unknown>[]];
  /** started / progress / say / result など task_id 付きの出来事。 */
  event: [msg: HubMessage];
  question: [msg: HubMessage];
  resultReady: [msg: HubMessage];
  history: [msg: HubMessage];
  /** task_id 付きのエラー。task_id が無いものは toast だけ。 */
  errorReceived: [taskId: string, message: string];
  toast: [text: string];
}

const OPEN = 1;

/**
 * Agent Hub への WebSocket クライアント（Godot の autoload/hub_client.gd の移植）。
 * 認証・自動の再接続・プロトコル v3 の hello。token は外から渡され、ログにも toast にも出さない。
 */
export class HubClient {
  readonly events = new Emitter<HubClientEvents>();
  state: HubState = "DISCONNECTED";
  detail = "";
  url: string;
  /** 外へ出さない。設定画面の「入力済み」表示には hasToken() を使う。 */
  private token: string;
  clientName: string;
  enabled = false;

  hubQuests: unknown[] = [];
  hubAgents: HubAgent[] = [];
  projects: HubProject[] = [];
  heroines: HubHeroine[] = [];
  limits: HubLimits = {};
  protocol = 0;
  lastSnapshot: Record<string, unknown>[] = [];
  /** テスト用：true なら ack を送らない（タスクが Hub に残る＝再接続で再び届く）。 */
  suppressAck = false;

  private sock: SocketLike | null = null;
  private readonly factory: SocketFactory;
  private readonly backoffMin: number;
  private readonly backoffMax: number;
  private readonly connectTimeout: number;
  private backoff: number;
  private welcomed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  /** 接続の世代。古いソケットの遅れて来たイベントを捨てる。 */
  private gen = 0;

  constructor(opts: HubClientOptions = {}) {
    this.url = opts.url ?? DEFAULT_HUB_URL;
    this.token = opts.token ?? "";
    this.clientName = opts.clientName ?? "hoshikuzu-web";
    this.factory = opts.socketFactory ?? ((u) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(u));
    this.backoffMin = opts.backoffMin ?? 1;
    this.backoffMax = opts.backoffMax ?? 15;
    this.connectTimeout = opts.connectTimeout ?? 8;
    this.backoff = this.backoffMin;
  }

  // ---------------------------------------------------------------- 設定

  setToken(token: string): void {
    this.token = token.trim();
  }

  hasToken(): boolean {
    return this.token !== "";
  }

  configure(url: string, token?: string): void {
    this.url = url.trim() || DEFAULT_HUB_URL;
    if (token !== undefined) this.setToken(token);
  }

  // ---------------------------------------------------------------- 状態

  isReady(): boolean {
    return this.state === "CONNECTED" && this.protocol >= PROTOCOL;
  }

  hasHeroine(id: string): boolean {
    return this.heroines.some((h) => h.id === id);
  }

  stateText(): string {
    switch (this.state) {
      case "DISABLED":
        return "無効";
      case "CONNECTING":
      case "AUTHENTICATING":
        return "接続中…";
      case "CONNECTED":
        return "接続中";
      case "AUTH_FAILED":
        return "認証失敗";
      default:
        return "未接続";
    }
  }

  statusText(): string {
    return `Hub：${this.stateText()}${this.detail !== "" ? `（${this.detail}）` : ""}`;
  }

  // ---------------------------------------------------------------- 接続

  start(): void {
    this.enabled = true;
    if (this.sock || this.timer) return;
    this.open();
  }

  stop(): void {
    this.enabled = false;
    this.clearTimers();
    this.closeSocket();
    this.backoff = this.backoffMin;
    this.detail = "";
    this.setState("DISABLED");
  }

  /** 接続を切って、すぐ再接続する（テスト・設定変更用）。 */
  reconnect(): void {
    this.clearTimers();
    this.closeSocket();
    this.backoff = this.backoffMin;
    if (this.enabled) this.open();
  }

  /** 接続だけ落とす（再接続の待ちに入る）。テスト用。 */
  dropConnection(): void {
    this.sock?.close(1000, "drop");
  }

  private open(): void {
    if (this.token === "") {
      this.detail = "token が未設定です";
      this.setState("DISCONNECTED");
      return;
    }
    const gen = ++this.gen;
    this.detail = "";
    this.welcomed = false;
    this.setState("CONNECTING");
    let s: SocketLike;
    try {
      s = this.factory(this.url);
    } catch {
      this.detail = "接続できません";
      this.setState("DISCONNECTED");
      this.scheduleReconnect(false);
      return;
    }
    this.sock = s;
    s.onopen = () => {
      if (gen !== this.gen) return;
      this.setState("AUTHENTICATING");
      this.sendJson({ type: "hello", protocol: PROTOCOL, token: this.token, client: this.clientName });
    };
    s.onmessage = (ev) => {
      if (gen !== this.gen) return;
      this.onRaw(ev.data);
    };
    s.onerror = () => {
      /* close で扱う */
    };
    s.onclose = (ev) => {
      if (gen !== this.gen) return;
      this.onClosed(ev.code);
    };
    this.connectTimer = setTimeout(() => {
      if (gen !== this.gen || this.state === "CONNECTED") return;
      this.detail = "応答がありません";
      this.closeSocket();
      this.setState("DISCONNECTED");
      this.scheduleReconnect(false);
    }, this.connectTimeout * 1000);
  }

  private onClosed(code: number): void {
    this.sock = null;
    this.clearConnectTimer();
    const wasConnected = this.state === "CONNECTED";
    const authFailed = code === 4003 || this.state === "AUTH_FAILED";
    this.protocol = 0;
    if (authFailed) {
      this.detail = "token が違います";
      this.setState("AUTH_FAILED");
    } else if (this.state !== "DISABLED") {
      if (this.detail === "") this.detail = wasConnected ? "切断されました" : "接続できません";
      this.setState("DISCONNECTED");
    }
    if (wasConnected) this.events.emit("disconnected");
    if (this.enabled) this.scheduleReconnect(authFailed);
  }

  private scheduleReconnect(authFailed: boolean): void {
    if (this.timer) return;
    const wait = authFailed ? this.backoffMax : this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.backoffMax);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.enabled) this.open();
    }, wait * 1000);
  }

  private closeSocket(): void {
    this.gen++;
    const s = this.sock;
    this.sock = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(1000, "client");
      } catch {
        /* 閉じ済み */
      }
    }
    const was = this.state === "CONNECTED";
    this.protocol = 0;
    if (was) {
      this.setState("DISCONNECTED");
      this.events.emit("disconnected");
    }
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clearConnectTimer();
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private setState(s: HubState): void {
    if (this.state === s) return;
    this.state = s;
    this.events.emit("stateChanged", s);
  }

  // ---------------------------------------------------------------- 送受信

  /** 送れたら true。接続していなければ false。 */
  sendJson(msg: Record<string, unknown>): boolean {
    const s = this.sock;
    if (!s || s.readyState !== OPEN) return false;
    s.send(JSON.stringify(msg));
    return true;
  }

  /** 確認済みのタスクを Hub に忘れさせる。suppressAck のときは送らない。 */
  ack(taskId: string): void {
    if (this.suppressAck || !this.isReady()) return;
    this.sendJson({ type: "ack", task_id: taskId });
  }

  private onRaw(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(msg) || typeof msg.type !== "string") return;
    this.onMessage(msg as HubMessage);
  }

  private onMessage(m: HubMessage): void {
    switch (m.type) {
      case "welcome":
        this.welcomed = true;
        this.protocol = toInt(m.protocol, 0);
        this.hubAgents = arr(m.agents).filter(isRecord).map((a) => ({ ...a, id: String(a.id ?? ""), name: String(a.name ?? a.id ?? "") }));
        this.hubQuests = arr(m.quests);
        this.projects = arr(m.projects).filter(isRecord).map((p) => ({ id: String(p.id ?? ""), name: String(p.name ?? p.id ?? "") }));
        this.heroines = arr(m.heroines).filter(isRecord).map((h) => ({ id: String(h.id ?? ""), agent: String(h.agent ?? "") }));
        this.limits = isRecord(m.limits) ? { ...m.limits } : {};
        return;
      case "snapshot": {
        this.clearConnectTimer();
        this.lastSnapshot = arr(m.tasks).filter(isRecord) as Record<string, unknown>[];
        this.backoff = this.backoffMin;
        this.detail = "";
        this.setState("CONNECTED");
        this.events.emit("connected");
        this.events.emit("snapshot", this.lastSnapshot);
        return;
      }
      case "question":
        this.events.emit("question", m);
        return;
      case "result_ready":
        this.events.emit("resultReady", m);
        return;
      case "history_result":
        this.events.emit("history", m);
        return;
      case "error": {
        const text = String(m.message ?? "");
        if (!this.welcomed) {
          // welcome 前の error は認証・プロトコルの拒否。
          this.detail = text.includes("protocol") ? "プロトコルが合いません" : "token が違います";
          this.setState("AUTH_FAILED");
          return;
        }
        this.events.emit("toast", `Hub：${text}`);
        if (typeof m.task_id === "string" && m.task_id !== "") this.events.emit("errorReceived", m.task_id, text);
        return;
      }
      default:
        if (typeof m.task_id === "string") this.events.emit("event", m);
    }
  }
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

// ---------------------------------------------------------------- 設定の保存

/**
 * Hub の接続先と token の置き場。セーブ（hoshikuzu.save）とは別のキーで保存する。
 * ブラウザの localStorage はオリジン（プロトコル・ホスト・ポート）ごとに分かれるので、
 * 他のサイトからは読めない。token は画面に出さず、ログにも書かない。
 */
export class HubSettings {
  url = DEFAULT_HUB_URL;
  token = "";
  enabled = false;

  constructor(
    private readonly storage: KeyValueStore | null = defaultStorage(),
    private readonly key = HUB_SETTINGS_KEY,
  ) {
    this.load();
  }

  load(): void {
    const raw = this.storage?.getItem(this.key);
    if (!raw) return;
    try {
      const d: unknown = JSON.parse(raw);
      if (!isRecord(d)) return;
      if (typeof d.url === "string" && d.url !== "") this.url = d.url;
      if (typeof d.token === "string") this.token = d.token;
      this.enabled = d.enabled === true;
    } catch {
      /* 壊れた設定は無視 */
    }
  }

  save(): void {
    this.storage?.setItem(this.key, JSON.stringify({ url: this.url, token: this.token, enabled: this.enabled }));
  }

  /** 設定画面から。token を空で渡すと既存の token を残す。 */
  update(url: string, token: string, enabled: boolean): void {
    this.url = url.trim() || DEFAULT_HUB_URL;
    if (token.trim() !== "") this.token = token.trim();
    this.enabled = enabled;
    this.save();
  }

  clearToken(): void {
    this.token = "";
    this.save();
  }

  /** 保存済みの設定を client に反映して、有効なら接続を始める。 */
  applyTo(client: HubClient): void {
    client.configure(this.url, this.token);
    if (this.enabled) {
      client.stop();
      client.start();
    } else client.stop();
  }
}

function defaultStorage(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null;
  } catch {
    return null;
  }
}
