import { HubSettings, type Core } from "../core";
import "./ui.css";
import type { Ctx, Screen } from "./ctx";
import { h } from "./dom";
import { Hud } from "./hud";
import { boardScreen } from "./screens/board";
import { shopScreen } from "./screens/shop";
import { catScreen, deskScreen, wakeupScreen } from "./screens/house";
import { hubSettingsScreen } from "./screens/hubSettings";
import { inventoryScreen, scrollDeskScreen } from "./screens/misc";
import { talkScreen } from "./screens/talk";
import type { MountUi, Spot, Ui, UiHost } from "./types";

export type { Spot, Ui, UiHost, MountUi } from "./types";

interface QueuedConversation {
  heroineId: string;
  taskId: string;
  kind: string;
}

/**
 * 画面 UI を root（既定は document.body）に DOM のオーバーレイとして載せる。
 * 画面は同時に1つ。開いている間は host.setInputEnabled(false)。
 */
export const mountUi: MountUi = (core: Core, host: UiHost, root: HTMLElement = document.body): Ui => {
  const settings = new HubSettings();
  const layer = h("div", { class: "hz-ui" });
  const modalHost = h("div");
  let current: { screen: Screen; wrap: HTMLElement } | null = null;
  const queue: QueuedConversation[] = [];

  const ctx: Ctx = {
    core,
    host,
    settings,
    close: () => close(),
    show: (s) => show(s),
    openHubSettings: () => show(hubSettingsScreen(ctx)),
    openInventory: () => {
      if (!current) show(inventoryScreen(ctx));
    },
  };
  const hud = new Hud(core, host, () => (current ? undefined : ctx.openHubSettings()), () => ctx.openInventory());
  layer.append(hud.el, modalHost);
  root.append(layer);

  function dropCurrent(): void {
    const c = current;
    if (!c) return;
    current = null;
    try {
      c.screen.dispose?.();
    } finally {
      c.wrap.remove();
    }
  }

  function show(screen: Screen): void {
    const wasOpen = current !== null;
    dropCurrent();
    const isWake = screen.el.classList.contains("hz-wake");
    const wrap = isWake ? screen.el : h("div", { class: "hz-modal" + (screen.kind === "dialog" ? " dialog" : "") }, screen.el);
    if (!isWake && screen.kind === "panel") {
      wrap.addEventListener("mousedown", (e) => {
        if (e.target === wrap) close();
      });
    }
    modalHost.append(wrap);
    current = { screen, wrap };
    if (!wasOpen) host.setInputEnabled(false);
  }

  function close(): void {
    if (!current) return;
    dropCurrent();
    const next = queue.shift();
    if (next) {
      startConversation(next);
      if (current) return;
      // 古くなった知らせは捨てて次へ
      return close();
    }
    host.setInputEnabled(true);
  }

  function startConversation(c: QueuedConversation): void {
    const t = core.commission.tasks.get(c.taskId);
    const stale = !t || (c.kind === "ask" ? !(t.state === "waiting_input" && t.question && !t.answered) : !(t.state === "awaiting_review" && t.ready));
    if (stale) {
      core.npc.finishInteraction(c.heroineId);
      return;
    }
    show(talkScreen(ctx, c.heroineId, { speaker: core.npc.heroineName(c.heroineId), lines: [], end: () => core.npc.finishInteraction(c.heroineId) }));
  }

  function conversation(heroineId: string, taskId: string, kind: string): void {
    const c = { heroineId, taskId, kind };
    if (current) queue.push(c);
    else {
      startConversation(c);
      if (!current) return;
    }
  }

  core.commission.attachUi();
  const offConv = core.commission.events.on("conversation", conversation);
  const prevCan = core.npc.canStartInteraction;
  core.npc.canStartInteraction = () => current === null && prevCan();
  if (settings.enabled) settings.applyTo(core.hub);

  const onKey = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
    if (e.key === "Escape" && current) {
      if (!current.screen.escape?.()) close();
      e.preventDefault();
      return;
    }
    if (typing || e.isComposing) return;
    if ((e.key === "Enter" || e.key === " ") && current && target?.tagName !== "BUTTON") {
      if (current.screen.advance?.()) e.preventDefault();
      return;
    }
    if ((e.key === "i" || e.key === "I") && !current && !e.ctrlKey && !e.metaKey && !e.altKey) ctx.openInventory();
  };
  window.addEventListener("keydown", onKey);
  void offConv;

  if (core.house.shouldShowWakeup()) show(wakeupScreen(ctx));

  const ui: Ui = {
    hint: (text) => hud.hint(current ? null : text),
    open(spot: Spot): void {
      if (current) return;
      switch (spot) {
        case "board":
          return show(boardScreen(ctx));
        case "shop":
          return show(shopScreen(ctx));
        case "desk_study":
          return show(deskScreen(ctx, "study"));
        case "desk_kitchen":
          return show(deskScreen(ctx, "kitchen"));
        case "cat":
          return show(catScreen(ctx));
        case "scroll_desk":
          return show(scrollDeskScreen(ctx));
      }
    },
    talk(heroineId: string): void {
      if (current) return;
      const r = core.npc.talk(heroineId);
      if (!r) return;
      show(talkScreen(ctx, heroineId, { speaker: r.speaker, lines: r.lines, end: () => core.npc.endTalk(heroineId) }));
    },
    isOpen: () => current !== null,
    update: (dt) => hud.update(dt),
  };
  return ui;
};
