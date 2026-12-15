import type { Core } from "../core";
import type { HubSettings } from "../core";
import type { UiHost } from "./types";

/** 画面1つ。panel は中央のカード（背景を暗くする）、dialog は下の会話ウィンドウ。 */
export interface Screen {
  kind: "panel" | "dialog";
  el: HTMLElement;
  /** 閉じるときに呼ぶ（Esc・× を含む）。 */
  dispose?(): void;
  /** Esc。false を返すと既定（閉じる）にする。 */
  escape?(): boolean | void;
  /** 入力欄・ボタン以外で押された Enter / Space。処理したら true。 */
  advance?(): boolean | void;
}

export interface Ctx {
  core: Core;
  host: UiHost;
  settings: HubSettings;
  /** 今の画面を閉じる。 */
  close(): void;
  /** 今の画面を別の画面に置き換える（入力は止めたまま）。 */
  show(screen: Screen): void;
  openHubSettings(): void;
  openInventory(): void;
}
