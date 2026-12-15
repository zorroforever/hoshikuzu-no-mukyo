import { REVISE_MAX, tokensText, type Core, type ResultInfo } from "../../core";
import { app, button, chip, clear, h, note } from "../dom";

export interface ReviewHandle {
  el: HTMLElement;
  dispose(): void;
}

/** ResultInfo を読みやすく出す（要約・ブランチ・差分・受け入れ・トークン）。 */
export function resultInfo(r: ResultInfo, round?: number): HTMLElement {
  const kv = h("dl", { class: "hz-kv" });
  if (round) kv.append(h("dt", { text: "回数" }), h("dd", { text: `${round} 回目の納品` }));
  if (r.branch) kv.append(h("dt", { text: "ブランチ" }), h("dd", { text: r.branch }));
  if (r.worktree) kv.append(h("dt", { text: "作業場所" }), h("dd", { text: r.worktree }));
  kv.append(h("dt", { text: "トークン" }), h("dd", { text: tokensText(r.usage) }));
  const out = h("div", null, h("div", { class: "hz-summary", text: r.summary || "（要約はありません）" }), kv);
  if (r.diff_stat) out.append(h("pre", { class: "hz-pre", text: r.diff_stat }));
  if (r.acceptance) {
    app(out, 
      h("div", null, "受け入れ確認：", h("span", { class: r.acceptance.ok ? "hz-badge-ok" : "hz-badge-ng", text: r.acceptance.ok ? "合格" : "不合格" })),
      r.acceptance.tail ? h("pre", { class: "hz-pre", text: r.acceptance.tail }) : null,
    );
  }
  return out;
}

/**
 * 納品のレビュー：承認する／差し戻す（理由つき）／あとで。
 * 状態は commission の changed で描き直す。納品でなくなったら onGone を呼ぶ。
 */
export function reviewView(core: Core, taskId: string, onLater: () => void, onGone: () => void): ReviewHandle {
  const root = h("div");
  let revising = false;
  let draft = "";
  let msg = "";
  const off = core.commission.events.on("changed", () => draw());

  function draw(): void {
    clear(root);
    const t = core.commission.tasks.get(taskId);
    if (!t || t.state !== "awaiting_review" || !t.ready) {
      if (t && t.state !== "awaiting_review") {
        root.append(note(t.state === "running" || t.state === "verifying" ? "差し戻しました。作業が終わるのを待っています。" : "このレビューはもう終わっています。"));
      }
      onGone();
      return;
    }
    root.append(h("div", { class: "hz-row" }, chip("レビュー待ち", "sun"), chip(`${t.round} 回目`)), resultInfo(t.ready));
    if (t.approving) {
      root.append(h("p", { class: "hz-note", text: "✓ 承認しました。Hub の結果を待っています…" }), h("div", { class: "hz-row end" }, button("閉じる", onLater, "ghost")));
      return;
    }
    if (revising) {
      const ta = h("textarea", { class: "hz-input", placeholder: "どこをどう直してほしいか書いてください", maxLength: REVISE_MAX, value: draft });
      const counter = h("div", { class: "hz-counter", text: `${Array.from(draft).length} / ${REVISE_MAX}` });
      ta.addEventListener("input", () => {
        draft = ta.value;
        counter.textContent = `${Array.from(draft).length} / ${REVISE_MAX}`;
      });
      app(root, 
        h("div", { class: "hz-field" }, h("label", { text: "直してほしいこと" }), ta, counter),
        msg ? note(msg, "warn") : null,
        h(
          "div",
          { class: "hz-row end" },
          button("やめる", () => ((revising = false), (msg = ""), draw()), "ghost"),
          button("差し戻す", () => {
            const r = core.commission.review(taskId, "revise", draft);
            if (!r.ok) {
              msg = r.reason ?? "送れませんでした。";
              draw();
            } else {
              draft = "";
              revising = false;
            }
          }, "pink"),
        ),
      );
      setTimeout(() => ta.focus(), 0);
      return;
    }
    app(root, 
      msg ? note(msg, "warn") : null,
      h(
        "div",
        { class: "hz-row end" },
        button("あとで", onLater, "ghost"),
        button("差し戻す…", () => ((revising = true), draw()), ""),
        button("承認する", () => {
          const r = core.commission.review(taskId, "approve");
          msg = r.ok ? "" : r.reason ?? "送れませんでした。";
          draw();
        }, "mint"),
      ),
    );
  }
  draw();
  return { el: root, dispose: off };
}
