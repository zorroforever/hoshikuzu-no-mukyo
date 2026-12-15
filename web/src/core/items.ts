import { Emitter } from "./emitter";
import type { EventBus } from "./eventBus";
import { GameState, MAX_SCROLLS, MAX_STACK } from "./gameState";
import itemsJson from "./data/items.json";
import { left, stripEdges, strlen } from "./text";
import type { ItemDef, ItemsData, Scroll } from "./types";

/** 依頼の巻物に書ける本文の上限（文字数）。 */
export const PROMPT_MAX_LENGTH = 4000;
/** 巻物の題名（本文の1行目から作る）の上限。超えたら切って「…」を足す。 */
export const TITLE_MAX_LENGTH = 24;
/** 帰還の巻物の行き先（自宅1階の玄関の内側）。 */
export const HOME_AREA = "home_interior";
export const HOME_SPAWN = "door";

export interface Result {
  ok: boolean;
  /** 失敗の理由（成功なら ""）。 */
  reason: string;
}
export interface BuyResult extends Result {
  itemId?: string;
  price?: number;
}
export interface WriteResult extends Result {
  scroll?: Scroll;
}
export interface PromptCheck {
  ok: boolean;
  prompt: string;
  error: string;
}
/** 所持品の一覧の1行。 */
export interface InventoryEntry {
  key: string;
  itemId: string;
  name: string;
  count: number;
  scroll?: Scroll;
  description: string;
  usable: boolean;
}
/** 帰還の巻物を使えるかの判断材料（描画側が答える）。 */
export interface ReturnEnv {
  modalOpen: boolean;
  busy: boolean;
  /** いまいるエリア。"" なら不明。 */
  currentAreaId: string;
}

export interface ItemsEvents {
  purchased: [itemId: string, price: number];
  scrollWritten: [scroll: Scroll];
  itemUsed: [itemId: string];
}

/**
 * 道具の定義、道具屋での買い物、巻物を書く処理（Godot の autoload/items.gd）。
 * 持ち物そのものは GameState。ここは「どう増減させるか」を持つ。
 */
export class Items {
  readonly events = new Emitter<ItemsEvents>();
  defs = new Map<string, ItemDef>();
  defOrder: string[] = [];
  shopName = "道具屋";
  keeperName = "店主";
  shopStock: string[] = [];

  constructor(
    readonly state: GameState,
    readonly bus: EventBus = state.bus,
    data: ItemsData = itemsJson as ItemsData,
  ) {
    this.loadDefs(data);
  }

  loadDefs(data: ItemsData): void {
    this.defs = new Map();
    this.defOrder = [];
    this.shopStock = [];
    for (const it of data.items ?? []) {
      if (it && typeof it.id === "string" && it.id !== "") {
        this.defs.set(it.id, it);
        this.defOrder.push(it.id);
      }
    }
    this.shopName = data.shop?.name ?? this.shopName;
    this.keeperName = data.shop?.keeper ?? this.keeperName;
    for (const id of data.shop?.stock ?? []) if (this.defs.has(id)) this.shopStock.push(id);
  }

  getDef(itemId: string): ItemDef | undefined {
    return this.defs.get(itemId);
  }
  itemName(itemId: string): string {
    return this.defs.get(itemId)?.name ?? itemId;
  }
  priceOf(itemId: string): number {
    return this.defs.get(itemId)?.price ?? 0;
  }
  maxStackOf(itemId: string): number {
    return this.defs.get(itemId)?.max_stack ?? MAX_STACK;
  }
  countOf(itemId: string): number {
    return this.state.itemCount(itemId);
  }

  // ---------------------------------------------------------------- 道具屋

  /** 買えない理由。買えるなら ""。 */
  buyReason(itemId: string): string {
    if (!this.shopStock.includes(itemId)) return "この店では売っていません。";
    const price = this.priceOf(itemId);
    if (this.state.gold < price) return `お金が足りません（あと ${price - this.state.gold} G）。`;
    if (this.countOf(itemId) >= this.maxStackOf(itemId)) {
      return `これ以上は持てません（${this.itemName(itemId)} は最大 ${this.maxStackOf(itemId)} 個）。`;
    }
    return "";
  }

  /** 1つ買う。成功すると所持金が価格ぴったり減り、道具が1つ増える。 */
  buy(itemId: string): BuyResult {
    const reason = this.buyReason(itemId);
    if (reason !== "") return { ok: false, reason };
    const price = this.priceOf(itemId);
    this.state.addGold(-price);
    this.state.addItem(itemId, 1, this.maxStackOf(itemId));
    this.state.save();
    this.events.emit("purchased", itemId, price);
    return { ok: true, reason: "", itemId, price };
  }

  // ---------------------------------------------------------------- 所持品の一覧

  /** 所持品の一覧。道具（個数つき）→ 巻物（1つずつ）の順。 */
  entries(): InventoryEntry[] {
    const out: InventoryEntry[] = [];
    const ids = [...this.defOrder];
    for (const id of Object.keys(this.state.items)) if (!ids.includes(id)) ids.push(id); // 定義の無い道具もそのまま見せる
    for (const id of ids) {
      const n = this.state.itemCount(id);
      if (n <= 0) continue;
      const def = this.getDef(id);
      out.push({
        key: "stack:" + id,
        itemId: id,
        name: this.itemName(id),
        count: n,
        description: def?.description ?? "",
        usable: (def?.use ?? "") !== "",
      });
    }
    for (const s of this.state.scrolls) {
      const itemId = s.item_id || "request_scroll";
      const title = typeof s.title === "string" ? s.title : "";
      const label = this.itemName(itemId);
      out.push({
        key: "scroll:" + s.id,
        itemId,
        name: title !== "" ? `${label}「${title}」` : label,
        count: 1,
        scroll: s,
        description: this.getDef(itemId)?.description ?? "",
        usable: itemId === "result_scroll",
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- 帰還の巻物

  /** 帰還の巻物を今使えない理由。使えるなら ""。 */
  returnReason(env: ReturnEnv): string {
    if (this.state.itemCount("return_scroll") <= 0) return "帰還の巻物を持っていません。";
    if (env.modalOpen) return "会話中や画面を開いている間は使えません。";
    if (env.busy) return "移動中は使えません。";
    if (env.currentAreaId === "") return "今は使えません。";
    if (env.currentAreaId === HOME_AREA) return "もう自宅の中にいます。";
    return "";
  }

  /**
   * 帰還の巻物を1つ使う。teleport(HOME_AREA, HOME_SPAWN) で実際に動かすのは描画側で、
   * false を返したら（動けなかったら）巻物を返す。使えないときは何も消費しない。
   */
  async useReturnScroll(env: ReturnEnv, teleport: (areaId: string, spawnId: string) => boolean | Promise<boolean>): Promise<Result> {
    const reason = this.returnReason(env);
    if (reason !== "") {
      this.bus.toast(reason);
      return { ok: false, reason };
    }
    this.state.removeItem("return_scroll", 1);
    this.state.save();
    const moved = await teleport(HOME_AREA, HOME_SPAWN);
    if (!moved) {
      this.state.addItem("return_scroll", 1, this.maxStackOf("return_scroll")); // 動けなかったら返す
      this.state.save();
      return { ok: false, reason: "移動できませんでした。" };
    }
    this.bus.toast("帰還の巻物を使った。自宅へ戻りました。");
    this.events.emit("itemUsed", "return_scroll");
    return { ok: true, reason: "" };
  }

  // ---------------------------------------------------------------- 依頼の巻物を書く

  /** 白紙の巻物で依頼を書けない理由。書けるなら ""。 */
  writeReason(): string {
    if (this.state.itemCount("blank_scroll") <= 0) return `白紙の巻物がありません。道具屋で買えます（${this.priceOf("blank_scroll")} G）。`;
    if (this.state.itemCount("brush_ink") <= 0) return `筆と墨がありません。道具屋で買えます（${this.priceOf("brush_ink")} G）。`;
    if (this.state.scrolls.length >= MAX_SCROLLS) return "巻物をこれ以上持てません。";
    return "";
  }

  /** 本文を検証して整える。 */
  static validatePrompt(raw: string): PromptCheck {
    const text = stripEdges(raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
    if (text === "") return { ok: false, prompt: "", error: "依頼の内容を書いてください。" };
    for (const ch of text) {
      const c = ch.codePointAt(0)!;
      if ((c < 0x20 && c !== 0x0a && c !== 0x09) || c === 0x7f) return { ok: false, prompt: text, error: "使えない文字が含まれています。" };
    }
    const n = strlen(text);
    if (n > PROMPT_MAX_LENGTH) return { ok: false, prompt: text, error: `長すぎます（${n} / ${PROMPT_MAX_LENGTH} 文字）。` };
    return { ok: true, prompt: text, error: "" };
  }

  /** 本文の1行目（空行は飛ばす）から題名を作る。長ければ切って「…」を足す。 */
  static makeTitle(prompt: string): string {
    for (const line of prompt.split("\n")) {
      const t = stripEdges(line);
      if (t !== "") return strlen(t) > TITLE_MAX_LENGTH ? left(t, TITLE_MAX_LENGTH) + "…" : t;
    }
    return "（題なし）";
  }

  /** 依頼の巻物を作る。白紙の巻物1枚と筆と墨1つを消費する。欠けているか本文が不正なら何も消費しない。 */
  writeRequestScroll(rawPrompt: string): WriteResult {
    const reason = this.writeReason();
    if (reason !== "") return { ok: false, reason };
    const v = Items.validatePrompt(rawPrompt);
    if (!v.ok) return { ok: false, reason: v.error };
    this.state.removeItem("blank_scroll", 1);
    this.state.removeItem("brush_ink", 1);
    const scroll = this.state.addScroll({
      item_id: "request_scroll",
      title: Items.makeTitle(v.prompt),
      prompt: v.prompt,
      created_at: this.state.now(),
    });
    if (!scroll) return { ok: false, reason: "巻物をこれ以上持てません。" };
    this.state.save();
    this.bus.toast(`依頼の巻物ができました：${scroll.title}`);
    this.events.emit("scrollWritten", scroll);
    return { ok: true, reason: "", scroll };
  }
}
