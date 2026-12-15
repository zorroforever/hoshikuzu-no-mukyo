import { expRequired, MAX_LEVEL } from "../core";
import type { Core } from "../core";
import { h } from "./dom";
import type { UiHost } from "./types";

const TOAST_SEC = 3.6;
const FADE_SEC = 0.4;

/** 常に出ている HUD（名前・Lv・所持金・場所・Hub・案内・トースト）。 */
export class Hud {
  readonly el: HTMLElement;
  private readonly name = h("span", { text: "" });
  private readonly lv = h("span", { class: "hz-hud-lv", text: "" });
  private readonly bar = h("i");
  private readonly exp = h("span", { text: "" });
  private readonly gold = h("span", { class: "hz-hud-gold", text: "" });
  private readonly area = h("div", { class: "hz-hud-area", text: "" });
  private readonly hub: HTMLButtonElement;
  private readonly hintEl = h("div", { class: "hz-hint", hidden: true });
  private readonly toasts = h("div", { class: "hz-toasts" });
  private live: { el: HTMLElement; age: number }[] = [];
  private off: (() => void)[] = [];
  private last = "";

  constructor(
    private readonly core: Core,
    private readonly host: UiHost,
    openHub: () => void,
    openInventory: () => void,
  ) {
    this.hub = h("button", { class: "hz-hubchip", type: "button", title: "Hub の設定", onclick: openHub });
    const inv = h("button", { class: "hz-roundbtn", type: "button", title: "持ち物（I）", onclick: openInventory }, "持ち物 [I]");
    this.el = h(
      "div",
      { class: "hz-hud" },
      h(
        "div",
        { class: "hz-hud-status" },
        h("div", { class: "hz-hud-name" }, this.name, this.lv),
        h("div", { class: "hz-hud-bar" }, this.bar),
        h("div", { class: "hz-hud-sub" }, this.exp, this.gold),
      ),
      h("div", { class: "hz-hud-right" }, this.area, h("div", { class: "hz-hud-row" }, this.hub, inv)),
      this.hintEl,
      this.toasts,
    );
    this.off.push(core.bus.on("toast", (t) => this.toast(t)));
    this.refresh();
  }

  dispose(): void {
    for (const f of this.off) f();
    this.off = [];
    this.el.remove();
  }

  hint(text: string | null): void {
    this.hintEl.hidden = !text;
    this.hintEl.textContent = text ?? "";
  }

  toast(text: string): void {
    if (!text) return;
    const el = h("div", { class: "hz-toast", text });
    this.toasts.append(el);
    this.live.push({ el, age: 0 });
    while (this.live.length > 4) this.live.shift()?.el.remove();
  }

  update(dt: number): void {
    for (const t of this.live) {
      t.age += dt;
      if (t.age > TOAST_SEC) t.el.classList.add("out");
    }
    this.live = this.live.filter((t) => {
      if (t.age > TOAST_SEC + FADE_SEC) {
        t.el.remove();
        return false;
      }
      return true;
    });
    this.refresh();
  }

  /** 値が変わったときだけ DOM を触る。 */
  private refresh(): void {
    const s = this.core.state;
    const areaId = this.host.currentAreaId();
    const hubText = this.core.hub.statusText();
    const key = [s.playerName, s.level, s.exp, s.gold, areaId, hubText, this.core.hub.state].join("|");
    if (key === this.last) return;
    this.last = key;
    this.name.textContent = s.playerName || "名もなき旅人";
    this.lv.textContent = `Lv ${s.level}`;
    const need = expRequired(s.level);
    const maxed = s.level >= MAX_LEVEL;
    this.exp.textContent = maxed ? "EXP MAX" : `EXP ${s.exp} / ${need}`;
    this.bar.style.width = `${maxed ? 100 : Math.max(0, Math.min(100, (s.exp / need) * 100))}%`;
    this.gold.textContent = `${s.gold} G`;
    this.area.textContent = areaId ? this.core.graph.areaName(areaId) || areaId : "";
    this.area.hidden = !areaId;
    this.hub.textContent = hubText;
    const st = this.core.hub.state;
    this.hub.classList.toggle("on", this.core.hub.isReady());
    this.hub.classList.toggle("warn", st === "CONNECTING" || st === "AUTHENTICATING" || st === "AUTH_FAILED");
  }
}
