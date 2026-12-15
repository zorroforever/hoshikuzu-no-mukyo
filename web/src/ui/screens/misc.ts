import { PROMPT_MAX_LENGTH, type InventoryEntry } from "../../core";
import { app, button, chip, clear, h, note, panel } from "../dom";
import type { Ctx, Screen } from "../ctx";
import { resultInfo, reviewView, type ReviewHandle } from "./review";

/** 巻物を書く机。 */
export function scrollDeskScreen(ctx: Ctx): Screen {
  const { core } = ctx;
  let text = "";
  let msg = "";
  const body = h("div", { class: "hz-body" });
  const el = panel("巻物を書く", body, () => ctx.close(), "narrow");

  function draw(): void {
    clear(body);
    const why = core.items.writeReason();
    const ta = h("textarea", { class: "hz-input", placeholder: "お願いしたいことを書いてください（例：READMEに使い方を足して）", maxLength: PROMPT_MAX_LENGTH, value: text });
    const counter = h("div", { class: "hz-counter" });
    const sync = () => {
      counter.textContent = `${Array.from(ta.value).length} / ${PROMPT_MAX_LENGTH}`;
    };
    ta.addEventListener("input", () => {
      text = ta.value;
      sync();
    });
    sync();
    const send = button("書く", () => {
      const r = core.items.writeRequestScroll(text);
      if (r.ok) {
        core.bus.toast(`巻物を書いた：「${r.scroll?.title ?? ""}」`);
        text = "";
        msg = "書き上げました。ヒロインに渡してみよう。";
      } else msg = r.reason;
      draw();
    }, "pink", !!why);
    app(body, 
      h("div", { class: "hz-row" }, chip(`白紙の巻物 ${core.items.countOf("blank_scroll")}`), chip(`筆と墨 ${core.items.countOf("brush_ink")}`, "mint")),
      h("div", { class: "hz-field" }, ta, counter),
      why ? note(why, "warn") : null,
      msg ? note(msg) : null,
      h("div", { class: "hz-row end" }, button("やめる", () => ctx.close(), "ghost"), send),
    );
  }
  draw();
  return { kind: "panel", el };
}

/** 持ち物。帰還の巻物の使用と、完成した巻物のレビュー。 */
export function inventoryScreen(ctx: Ctx): Screen {
  const { core } = ctx;
  const body = h("div", { class: "hz-body" });
  const el = panel("持ち物", body, () => ctx.close(), "narrow");
  let msg = "";
  let viewing: InventoryEntry | null = null;
  let review: ReviewHandle | null = null;
  const off = core.state.events.on("inventoryChanged", () => !viewing && draw());

  async function useReturn(): Promise<void> {
    const r = await core.items.useReturnScroll({ modalOpen: false, busy: false, currentAreaId: ctx.host.currentAreaId() }, (a, s) => ctx.host.teleport(a, s));
    if (r.ok) ctx.close();
    else {
      msg = r.reason;
      draw();
    }
  }

  function drawResult(e: InventoryEntry): void {
    clear(body);
    review?.dispose();
    review = null;
    const s = e.scroll!;
    const taskId = typeof s.task_id === "string" ? s.task_id : "";
    const t = core.commission.tasks.get(taskId);
    body.append(h("h3", { text: e.name }));
    if (t && t.state === "awaiting_review" && t.ready) {
      review = reviewView(core, taskId, () => ctx.close(), () => ((viewing = null), draw()));
      body.append(review.el);
    } else {
      const r = (s as { result?: import("../../core").ResultInfo }).result;
      body.append(r ? resultInfo(r) : h("div", { class: "hz-summary", text: String(s.prompt ?? "") }), note("この納品のレビューはもう終わっています。"), h("div", { class: "hz-row end" }, button("もどる", () => ((viewing = null), draw()), "ghost")));
    }
  }

  function draw(): void {
    if (viewing) return drawResult(viewing);
    clear(body);
    const list = core.items.entries();
    if (!list.length) body.append(h("div", { class: "hz-empty", text: "持ち物はまだありません。" }));
    for (const e of list) {
      let action: HTMLElement | null = null;
      if (e.itemId === "return_scroll") {
        const why = core.items.returnReason({ modalOpen: false, busy: false, currentAreaId: ctx.host.currentAreaId() });
        action = button("使う", () => void useReturn(), "pink small", !!why);
        if (why) e.description = `${e.description}\n${why}`;
      } else if (e.itemId === "result_scroll") {
        action = button("ひらく", () => ((viewing = e), draw()), "mint small");
      }
      const prompt = e.scroll && typeof e.scroll.prompt === "string" && e.itemId === "request_scroll" ? e.scroll.prompt : "";
      body.append(
        h(
          "div",
          { class: "hz-card" },
          h("div", { class: "hz-icon", text: e.itemId === "return_scroll" ? "還" : e.scroll ? "巻" : e.itemId === "brush_ink" ? "筆" : "紙" }),
          h("div", { class: "hz-grow" }, h("h3", { text: e.count > 1 ? `${e.name} × ${e.count}` : e.name }), h("p", { text: e.description }), prompt ? h("p", { text: prompt.length > 80 ? prompt.slice(0, 80) + "…" : prompt }) : null),
          action,
        ),
      );
    }
    if (msg) body.append(note(msg, "warn"));
  }
  draw();
  return {
    kind: "panel",
    el,
    dispose: () => {
      off();
      review?.dispose();
    },
  };
}
