import { Emitter } from "./emitter";
import { validateName, type GameState } from "./gameState";
import type { Items } from "./items";

export const FLAG_WAKEUP = "wakeup_seen";
export const FLAG_DESK_STUDY = "desk_study_taken";
export const FLAG_DESK_KITCHEN = "desk_kitchen_taken";
export const FLAG_TUTORIAL = "tutorial_done";
export const FLAG_SHOP_MET = "shop_met";

export const STUDY_GOLD = 100;
export const KITCHEN_SCROLLS = 2;

export type DeskId = "study" | "kitchen";

export interface HouseEvents {
  /** 机から受け取った。 */
  deskTaken: [desk: DeskId];
  /** 黒猫が名前を登録した（チュートリアル完了）。 */
  nameRegistered: [name: string];
}

/**
 * 家の中の始まりの流れ（Godot の home_interior / resource_desk / black_cat の進行をフラグだけで）。
 * 2F のベッドで目覚める → 2F の書斎の机で 100G → 1F の台所の机で白紙の巻物2枚 → 黒猫に名前を伝える。
 */
export class HouseFlow {
  readonly events = new Emitter<HouseEvents>();

  constructor(
    readonly state: GameState,
    readonly items: Items,
  ) {}

  /** 目覚めの場面を出すか（まだ見ておらず、名前も決まっていないとき）。 */
  shouldShowWakeup(): boolean {
    return !this.state.getFlag(FLAG_WAKEUP) && !this.state.hasName();
  }

  markWakeupSeen(): void {
    this.setFlag(FLAG_WAKEUP);
    this.state.save();
  }

  deskTaken(desk: DeskId): boolean {
    return this.state.getFlag(desk === "study" ? FLAG_DESK_STUDY : FLAG_DESK_KITCHEN) === true;
  }

  /** 机を調べる。初回だけ受け取れて true、受け取り済みなら false。 */
  takeDesk(desk: DeskId): boolean {
    if (this.deskTaken(desk)) return false;
    if (desk === "study") {
      this.setFlag(FLAG_DESK_STUDY);
      this.state.addGold(STUDY_GOLD);
      this.state.bus.toast(`初期資金 ${STUDY_GOLD} G を受け取りました`);
    } else {
      this.setFlag(FLAG_DESK_KITCHEN);
      this.state.addItem("blank_scroll", KITCHEN_SCROLLS);
      this.state.bus.toast(`白紙の巻物を ${KITCHEN_SCROLLS} 枚受け取りました`);
    }
    this.state.save();
    this.events.emit("deskTaken", desk);
    return true;
  }

  /** 黒猫に名前が登録済みか。 */
  isRegistered(): boolean {
    return this.state.getFlag(FLAG_TUTORIAL) === true && this.state.hasName();
  }

  /** 黒猫が名前を聞く。検証に通れば登録して "" 、だめなら理由。 */
  registerName(raw: string): string {
    const check = validateName(raw);
    if (!check.ok) return check.error;
    this.state.setPlayerName(raw);
    this.setFlag(FLAG_TUTORIAL);
    this.state.save();
    this.events.emit("nameRegistered", this.state.playerName);
    return "";
  }

  shopMet(): boolean {
    return this.state.getFlag(FLAG_SHOP_MET) === true;
  }

  /** 道具屋の初回のあいさつ。初回だけ true。 */
  meetShopkeeper(): boolean {
    if (this.shopMet()) return false;
    this.setFlag(FLAG_SHOP_MET);
    this.state.save();
    return true;
  }

  /** 次にやること（進行の目安）。 */
  nextStep(): "wakeup" | "study" | "kitchen" | "name" | "free" {
    if (this.shouldShowWakeup()) return "wakeup";
    if (!this.deskTaken("study")) return "study";
    if (!this.deskTaken("kitchen")) return "kitchen";
    if (!this.isRegistered()) return "name";
    return "free";
  }

  private setFlag(flag: string): void {
    this.state.setFlag(flag, true);
  }
}
