import { formatTime, rewardText, stateLabel, typeLabel, type QuestInstance } from "../../core";
import { button, chip, clear, h, note, panel } from "../dom";
import type { Ctx, Screen } from "../ctx";

type Tab = "offers" | "active" | "history";
const TYPE_ICON: Record<string, string> = { search: "捜", commission: "依", star: "★" };

/** 掲示板：募集・進行中・履歴・クエストのログ。 */
export function boardScreen(ctx: Ctx, startTab: Tab = "offers"): Screen {
  const { core } = ctx;
  let tab: Tab = startTab;
  let logOf = "";
  let confirmAbandon = "";
  const body = h("div");
  const offs: (() => void)[] = [];
  const redraw = () => draw();
  offs.push(core.quests.events.on("changed", redraw), core.commission.events.on("changed", redraw), core.commission.events.on("logChanged", redraw));

  const el = panel("掲示板", body, () => ctx.close());

  function draw(): void {
    clear(body);
    if (logOf) return void drawLog();
    const tabs = h("div", { class: "hz-tabs" });
    const labels: [Tab, string][] = [
      ["offers", "募集"],
      ["active", `進行中（${core.quests.activeCount()}）`],
      ["history", "履歴"],
    ];
    for (const [t, label] of labels) {
      tabs.append(h("button", { class: "hz-tab" + (t === tab ? " on" : ""), type: "button", onclick: () => ((tab = t), (confirmAbandon = ""), draw()) }, label));
    }
    const inner = h("div", { class: "hz-body hz-tabbody" });
    body.append(tabs, h("div", { class: "hz-tabbody" }, inner));
    if (tab === "offers") drawOffers(inner);
    else if (tab === "active") drawActive(inner);
    else drawHistory(inner);
  }

  function rewardChip(r: Record<string, number>): string {
    const parts: string[] = [];
    if (r.exp) parts.push(`EXP ${r.exp}`);
    if (r.gold) parts.push(`${r.gold} G`);
    return parts.length ? parts.join("・") : "報酬は成果しだい";
  }

  function drawOffers(into: HTMLElement): void {
    const offers = core.quests.getOffers();
    if (!offers.length) into.append(h("div", { class: "hz-empty", text: "いまは募集がありません。" }));
    for (const o of offers) {
      const why = core.quests.canAcceptOffer(o.offerId);
      const btn = button(o.accepted ? "受注済み" : "受ける", () => {
        const id = core.quests.acceptOffer(o.offerId);
        if (id) core.bus.toast(`「${o.title}」を受けた。`);
        draw();
      }, "pink", !!why || o.accepted);
      into.append(
        h(
          "div",
          { class: "hz-card" },
          h("div", { class: "hz-icon", text: TYPE_ICON[o.type] ?? "✦" }),
          h(
            "div",
            { class: "hz-grow" },
            h("h3", null, chip(typeLabel(o.type)), " ", o.title),
            h("p", { text: o.description }),
            o.hint ? h("p", { text: o.hint }) : null,
            h("div", { class: "hz-rewards", text: rewardChip(o.rewards) }),
            why && !o.accepted ? note(why, "warn") : null,
          ),
          btn,
        ),
      );
    }
  }

  function questCard(q: QuestInstance, active: boolean): HTMLElement {
    const label = stateLabel(q, (id) => core.commission.stateText(id));
    const actions = h("div", { class: "hz-row" });
    const hasLog = q.log.length > 0 || core.commission.hasFullLog(q.id) || q.type === "commission";
    if (hasLog) actions.append(button("ログ", () => ((logOf = q.id), draw()), "small"));
    if (active) {
      if (confirmAbandon === q.id) {
        actions.append(
          button("本当にやめる", () => ((confirmAbandon = ""), core.quests.abandon(q.id), draw()), "pink small"),
          button("やめない", () => ((confirmAbandon = ""), draw()), "ghost small"),
        );
      } else {
        actions.append(button("あきらめる", () => ((confirmAbandon = q.id), draw()), "ghost small"));
      }
    }
    return h(
      "div",
      { class: "hz-card" },
      h("div", { class: "hz-icon", text: TYPE_ICON[q.type] ?? "✦" }),
      h(
        "div",
        { class: "hz-grow" },
        h("h3", null, chip(typeLabel(q.type), q.state === "abandoned" ? "gray" : ""), " ", q.title),
        h("p", { text: `${label}　受注 ${formatTime(q.acceptedAt)}${q.finishedAt ? `　終了 ${formatTime(q.finishedAt)}` : ""}` }),
        h("div", { class: "hz-rewards", text: q.state === "completed" ? rewardText(q) : rewardChip(q.rewards) }),
      ),
      actions,
    );
  }

  function drawActive(into: HTMLElement): void {
    const list = core.quests.getActiveQuests();
    if (!list.length) into.append(h("div", { class: "hz-empty", text: "進行中の依頼はありません。「募集」から受けてみよう。" }));
    for (const q of list) into.append(questCard(q, true));
  }

  function drawHistory(into: HTMLElement): void {
    const list = [...core.quests.getHistory()].reverse();
    if (!list.length) into.append(h("div", { class: "hz-empty", text: "まだ履歴はありません。" }));
    for (const q of list) into.append(questCard(q, false));
  }

  function drawLog(): void {
    const q = core.quests.getInstance(logOf);
    const entries = core.commission.displayLog(logOf);
    const log = h("div", { class: "hz-log" });
    if (!entries.length) log.append(h("div", { class: "hz-empty", text: "ログはまだありません。" }));
    for (const e of entries) {
      log.append(
        h("div", { class: `hz-log-line ${e.kind}` }, h("span", { class: "who", text: e.who }), h("span", { class: "txt", text: e.text }), h("span", { class: "t", text: formatTime(e.t) })),
      );
    }
    const row = h("div", { class: "hz-row between" }, button("← もどる", () => ((logOf = ""), draw()), "ghost small"));
    const right = h("div", { class: "hz-row" });
    if (q && q.taskId && core.hub.isReady() && !core.commission.hasFullLog(logOf)) right.append(button("Hub から全文を読み込む", () => core.commission.requestHistory(q.taskId), "small"));
    row.append(right);
    body.append(h("div", { class: "hz-body" }, h("h3", { text: q?.title ?? "ログ" }), log, row));
  }

  draw();
  return { kind: "panel", el, dispose: () => offs.forEach((f) => f()), escape: () => (logOf ? ((logOf = ""), draw(), true) : false) };
}
