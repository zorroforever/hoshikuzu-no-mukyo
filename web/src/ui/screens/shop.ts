import { h, button, panel, note, clear } from "../dom";
import type { Ctx, Screen } from "../ctx";

/** 道具屋：初対面のあいさつ（meetShopkeeper）と買い物。 */
export function shopScreen(ctx: Ctx): Screen {
  const { core } = ctx;
  const items = core.items;
  const first = core.house.meetShopkeeper();
  let said = first
    ? `はじめまして！ ${items.shopName}の${items.keeperName}です。\n巻物を書くための道具から、帰還の巻物まで、そろえてありますよ。`
    : `いらっしゃいませ、${core.state.playerName || "お客"}さん。\nなにをお探しですか？`;
  const body = h("div", { class: "hz-body" });
  const el = panel(`${items.shopName}`, body, () => ctx.close(), "narrow");
  const offs = [core.state.events.on("statsChanged", () => draw()), core.state.events.on("inventoryChanged", () => draw())];

  function draw(): void {
    clear(body);
    body.append(
      h("div", { class: "hz-ask" }, h("div", { class: "hz-chip pink", text: items.keeperName }), h("div", { class: "hz-line", style: "min-height:0;cursor:default;font-size:17px;margin-top:4px", text: said })),
      h("div", { class: "hz-row between" }, h("b", { text: "品ぞろえ" }), h("span", { class: "hz-hud-gold", text: `${core.state.gold} G` })),
    );
    for (const id of items.shopStock) {
      const why = items.buyReason(id);
      const def = items.defs.get(id);
      body.append(
        h(
          "div",
          { class: "hz-card" },
          h("div", { class: "hz-icon", text: id === "brush_ink" ? "筆" : id === "return_scroll" ? "還" : "紙" }),
          h(
            "div",
            { class: "hz-grow" },
            h("h3", { text: items.itemName(id) }),
            h("p", { text: def?.description ?? "" }),
            h("div", { class: "hz-rewards", text: `${items.priceOf(id)} G　持っている数：${items.countOf(id)}` }),
            why ? note(why, "warn") : null,
          ),
          button("買う", () => {
            const r = items.buy(id);
            said = r.ok ? `${items.itemName(id)}、まいどあり！` : r.reason;
            core.bus.toast(r.ok ? `${items.itemName(id)}を買った。` : r.reason);
            draw();
          }, "pink", !!why),
        ),
      );
    }
    body.append(h("div", { class: "hz-row end" }, button("店を出る", () => ctx.close(), "ghost")));
  }
  draw();
  return { kind: "panel", el, dispose: () => offs.forEach((f) => f()) };
}
