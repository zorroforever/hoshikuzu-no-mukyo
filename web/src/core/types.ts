import type { FlagValue } from "./eventBus";

export type { FlagValue };

/** 道具の定義（data/items.json）。 */
export interface ItemDef {
  id: string;
  name: string;
  kind: "stack" | "instance";
  price?: number;
  max_stack?: number;
  use?: string;
  description?: string;
}

export interface ItemsData {
  items: ItemDef[];
  shop: { name: string; keeper: string; stock: string[] };
}

/** 巻物（1つずつ中身をもつ個体）。知らないキーもそのまま保存・復元する。 */
export interface Scroll {
  id: string;
  item_id: string;
  title?: string;
  prompt?: string;
  created_at?: number;
  task_id?: string;
  [key: string]: unknown;
}

export const LOG_KINDS = ["prompt", "say", "question", "answer", "revision", "result", "review", "system"] as const;
export type LogKind = (typeof LOG_KINDS)[number];

export interface LogEntry {
  t: number;
  who: string;
  kind: LogKind;
  text: string;
}

export type QuestType = "search" | "commission" | "star";
export type QuestState = "active" | "completed" | "abandoned";

export interface Granted {
  exp: number;
  gold: number;
  levels?: number;
}

/** 掲示板で受けたクエスト（進行中・履歴どちらも同じ形）。 */
export interface QuestInstance {
  id: string;
  type: QuestType;
  title: string;
  state: QuestState;
  acceptedAt: number;
  finishedAt: number;
  rewards: Record<string, number>;
  target: string;
  taskId: string;
  heroine: string;
  tokens: number;
  log: LogEntry[];
  granted?: Granted;
  [key: string]: unknown;
}

export type NpcMode = "ROAM" | "TALK" | "TO_WORKSHOP" | "WORK" | "TO_PLAYER" | "ASK" | "DELIVER";

export interface Route {
  path: string[];
  idx: number;
  eta: number;
  departAt: number;
}

/** ヒロイン1人の論理上の居場所と状態（GameState.npcs に保存）。areaId が "" なら画面外で移動中。 */
export interface NpcRecord {
  id: string;
  areaId: string;
  pos: number[];
  mode: NpcMode;
  kind: string;
  route: Route;
  freeAt: number;
  entry: string;
  taskId: string;
  met: boolean;
  talkCount: number;
  cooldownUntil: number;
}
