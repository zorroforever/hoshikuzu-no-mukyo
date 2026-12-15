import { KITCHEN_SCROLLS, STUDY_GOLD } from "../../core";
import { button, h, note, panel } from "../dom";
import type { Ctx, Screen } from "../ctx";

const WAKE_PAGES = [
  "……ん。\nまぶたの向こうが、ほんのり明るい。",
  "ここは、星屑のあいだに浮かぶ小さな家。\nだれかが、ずっと待っていてくれたような気がする。",
  "机をのぞいてみよう。\n黒猫も、きっと何か知っている。",
];

/** 目覚めの場面。クリック／Enter で次へ、最後で markWakeupSeen。 */
export function wakeupScreen(ctx: Ctx): Screen {
  let page = 0;
  const text = h("div", { class: "hz-wake-text" });
  const tip = h("div", { class: "hz-wake-tip" });
  const el = h("div", { class: "hz-wake", onclick: () => next() }, h("div", { class: "hz-wake-inner" }, h("div", { class: "hz-wake-title", text: "星屑夢境" }), text, tip));
  function draw(): void {
    text.textContent = WAKE_PAGES[page];
    tip.textContent = page < WAKE_PAGES.length - 1 ? "クリック / Enter で進む" : "クリック / Enter ではじめる";
  }
  function next(): void {
    if (page < WAKE_PAGES.length - 1) {
      page++;
      draw();
    } else {
      ctx.core.house.markWakeupSeen();
      ctx.close();
    }
  }
  draw();
  return {
    kind: "panel",
    el,
    // Esc では閉じず（見逃し防止）、次へ進める
    escape: () => (next(), true),
    advance: () => (next(), true),
  };
}

/** 書斎・台所の机。最初の1回だけ中身がもらえる。 */
export function deskScreen(ctx: Ctx, desk: "study" | "kitchen"): Screen {
  const got = ctx.core.house.takeDesk(desk);
  const title = desk === "study" ? "書斎の机" : "台所の机";
  const body = h("div", { class: "hz-body" });
  if (got) {
    const reward = desk === "study" ? `${STUDY_GOLD} G` : `白紙の巻物 × ${KITCHEN_SCROLLS}`;
    body.append(
      h("div", { class: "hz-desk-msg", text: desk === "study" ? "引き出しの奥から、小さな袋が出てきた。" : "棚のすみに、きれいな巻物がしまってあった。" }),
      h("div", { class: "hz-desk-reward", text: `✦ ${reward} を手に入れた！` }),
    );
    ctx.core.bus.toast(`${reward} を手に入れた。`);
  } else {
    body.append(h("div", { class: "hz-desk-msg", text: "もう何も残っていない。\n使い込まれた机だ。" }));
  }
  body.append(h("div", { class: "hz-row end" }, button("とじる", () => ctx.close(), "pink")));
  return { kind: "panel", el: panel(title, body, () => ctx.close(), "narrow") };
}

/** 黒猫：名前の登録。 */
export function catScreen(ctx: Ctx): Screen {
  const { core } = ctx;
  const body = h("div", { class: "hz-body" });
  const el = panel("黒猫", body, () => ctx.close(), "narrow");
  if (core.house.isRegistered()) {
    body.append(
      h("div", { class: "hz-desk-msg", text: `にゃあ。\n${core.state.playerName}、今日もいい夢を。` }),
      h("div", { class: "hz-row end" }, button("なでてあげる", () => ctx.close(), "pink")),
    );
    return { kind: "panel", el };
  }
  const input = h("input", { class: "hz-input", type: "text", maxLength: 12, placeholder: "あなたの名前", autocomplete: "off" });
  const err = note("", "warn");
  const submit = () => {
    const e = core.house.registerName(input.value);
    if (e === "") {
      core.bus.toast(`「${core.state.playerName}」として登録した。`);
      ctx.close();
    } else err.textContent = e;
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) submit();
  });
  body.append(
    h("div", { class: "hz-desk-msg", text: "黒猫がじっとこちらを見ている。\n「……おまえの名は？」" }),
    h("div", { class: "hz-field" }, input, err),
    h("div", { class: "hz-row end" }, button("あとで", () => ctx.close(), "ghost"), button("名前を伝える", submit, "pink")),
  );
  setTimeout(() => input.focus(), 30);
  return { kind: "panel", el };
}
