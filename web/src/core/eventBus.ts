import { Emitter } from "./emitter";

export interface BusEvents {
  /** 画面上部に出す短いお知らせ。 */
  toast: [text: string];
  /** 発話などを HUD のログへ。 */
  log: [speaker: string, text: string];
  /** フラグが変わった。 */
  flagChanged: [flag: string, value: FlagValue];
}

export type FlagValue = boolean | number | string;

/** グローバルな通知の中継所（Godot の EventBus 相当。モーダルの管理は描画側の仕事）。 */
export class EventBus extends Emitter<BusEvents> {
  toast(text: string): void {
    this.emit("toast", text);
  }
  logLine(speaker: string, text: string): void {
    this.emit("log", speaker, text);
  }
}
