/**
 * 3D の場面（main.ts・world・NPC 表示）と画面 UI（web/src/ui/）の取り決め。
 * 場面側は「プレイヤーが何の近くにいるか」を見て hint を出し、決定キーで open / talk を呼ぶ。
 * UI 側は DOM のオーバーレイで画面を描き、開いている間は host.setInputEnabled(false) で歩行を止める。
 * どちらも core（web/src/core）を直接読む。この取り決めを変えるときは両方を同時に直す。
 */
import type { Core } from "../core";

/** 場面の中で話しかけたり調べたりできる場所。 */
export type Spot =
  | "board" // 掲示板（捜索・開発の委託・流れ星）
  | "shop" // 道具屋（初対面は core.house.meetShopkeeper）
  | "desk_study" // 書斎の机（core.house.takeDesk("study")）
  | "desk_kitchen" // 台所の机（core.house.takeDesk("kitchen")）
  | "cat" // 黒猫（名前の登録 core.house.registerName）
  | "scroll_desk"; // 巻物を書く机（core.items.writeRequestScroll）

/** UI が場面に頼むこと。場面側（main.ts）が実装する。 */
export interface UiHost {
  /** 画面を開いている間は false。歩行・決定キー・カメラ操作を止める。 */
  setInputEnabled(on: boolean): void;
  /** 今いるエリアの id（core/data/area_graph.json の areas のキー）。 */
  currentAreaId(): string;
  /** 帰還の巻物などで場所を移す。移せたら true。 */
  teleport(areaId: string, spawnId: string): boolean | Promise<boolean>;
}

/** 場面が UI に頼むこと。UI 側（web/src/ui/index.ts の mountUi）が実装する。 */
export interface Ui {
  /** 近くの対象の案内（例「E：掲示板を見る」）。null で消す。 */
  hint(text: string | null): void;
  /** 場所を調べる。 */
  open(spot: Spot): void;
  /** ヒロインに話しかける（委託の受け渡し・質問・納品もここから）。 */
  talk(heroineId: string): void;
  /** 何かの画面・会話を開いているか。 */
  isOpen(): boolean;
  /** 毎フレーム。トーストの時間などに使う。 */
  update(dt: number): void;
}

export type MountUi = (core: Core, host: UiHost, root?: HTMLElement) => Ui;
