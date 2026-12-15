import { tokensText, type CommissionTask, type HubQuestion } from "../../core";
import { app, button, chip, clear, h, note } from "../dom";
import type { Ctx, Screen } from "../ctx";
import { reviewView, type ReviewHandle } from "./review";

export interface TalkOptions {
  speaker: string;
  /** 最初に読む台詞。空なら会話を飛ばして用件から。 */
  lines: string[];
  /** 画面を閉じるとき（1回だけ）。npc.endTalk か npc.finishInteraction。 */
  end: () => void;
}

const DETAIL_LABEL: Record<string, string> = { project_name: "作業場", branch: "ブランチ", context: "状況", path: "ファイル", command: "コマンド", tool: "道具" };
const DETAIL_HIDE = new Set(["prompt", "worktree", "base", "agent", "project", "acceptance", "permission_mode"]);

/** 確認・質問の detail のうち、読んで役に立つものだけを並べる。 */
function fillDetail(dl: HTMLElement, detail: Record<string, unknown> | undefined): void {
  for (const [k, v] of Object.entries(detail ?? {})) {
    if (DETAIL_HIDE.has(k) || (typeof v !== "string" && typeof v !== "number") || String(v) === "") continue;
    dl.append(h("dt", { text: DETAIL_LABEL[k] ?? k }), h("dd", { text: String(v) }));
  }
}

type View = "lines" | "menu" | "handover" | "waiting" | "approval" | "question" | "delivery" | "review" | "status";

/** ヒロインとの会話：台詞 → 用件（依頼を渡す／質問に答える／納品を受け取りレビュー）。 */
export function talkScreen(ctx: Ctx, heroineId: string, opts: TalkOptions): Screen {
  const { core } = ctx;
  let view: View = opts.lines.length ? "lines" : "menu";
  let lineIdx = 0;
  let alive = true;
  let ended = false;
  let msg = "";
  let pickScroll = "";
  let pickProject = "";
  let approval: { taskId: string; question: HubQuestion | null } | null = null;
  let rev: ReviewHandle | null = null;
  let qText = "";

  const line = h("div", { class: "hz-line", onclick: () => nextLine() });
  const more = h("span", { class: "hz-more", text: "▼" });
  const main = h("div", { class: "hz-talk-main" });
  const el = h("div", { class: "hz-talk" }, h("div", { class: "hz-plate", text: opts.speaker }), main);
  const offs = [
    core.commission.events.on("changed", () => {
      if (view === "status") view = "menu"; // 質問や納品が届いたかもしれないので、用件を選び直す
      if (view === "menu" || view === "question") draw();
    }),
  ];

  function finish(): void {
    if (ended) return;
    ended = true;
    opts.end();
  }

  function nextLine(): void {
    if (view !== "lines") return;
    if (lineIdx < opts.lines.length - 1) lineIdx++;
    else view = "menu";
    draw();
  }

  function task(): CommissionTask | null {
    return core.commission.taskOf(heroineId);
  }

  function draw(): void {
    rev?.dispose();
    rev = null;
    clear(main);
    if (view === "lines") {
      line.textContent = opts.lines[lineIdx] ?? "";
      main.append(line, more);
      return;
    }
    if (view === "menu") return drawMenu();
    if (view === "handover") return drawHandover();
    if (view === "waiting") return void main.append(say(`Hub に依頼を伝えています… `), h("span", { class: "hz-spin", text: "✦" }));
    if (view === "approval") return drawApproval();
    if (view === "question") return drawQuestion();
    if (view === "delivery") return drawDelivery();
    if (view === "review") return drawReview();
    drawStatus();
  }

  const say = (text: string) => h("div", { class: "hz-line", style: "min-height:0;cursor:default", text });
  const leave = () => ctx.close();
  const leaveBtn = (label = "話を終える") => button(label, leave, "ghost");

  function drawMenu(): void {
    const t = task();
    if (t) {
      if (t.state === "waiting_input" && t.question && !t.answered) {
        view = "question";
        return draw();
      }
      if (t.state === "awaiting_review" && t.ready) {
        view = core.commission.hasResultScroll(t.id, t.round) || t.approving ? "review" : "delivery";
        return draw();
      }
      view = "status";
      return draw();
    }
    const scrolls = core.state.scrolls.filter((s) => s.item_id === "request_scroll");
    const why = core.commission.handoverReason(heroineId);
    const menu = h("div", { class: "hz-menu" });
    main.append(say(opts.lines.length || msg ? msg || "なにか用事かな？" : "どうしたの？"));
    if (!scrolls.length) {
      main.append(note("渡せる依頼の巻物がありません。「巻物を書く」机で書いてみよう。"));
    } else if (why) {
      main.append(note(why, "warn"));
      if (why.includes("Hub")) menu.append(button("Hub の設定を開く", () => ctx.openHubSettings(), ""));
    }
    if (scrolls.length) menu.append(button("依頼の巻物を渡す", () => ((view = "handover"), (msg = ""), draw()), "pink", !!why));
    menu.append(leaveBtn());
    main.append(menu);
  }

  function drawHandover(): void {
    const scrolls = core.state.scrolls.filter((s) => s.item_id === "request_scroll");
    if (!scrolls.some((s) => s.id === pickScroll)) pickScroll = scrolls[0]?.id ?? "";
    const projects = core.hub.projects;
    if (!projects.some((p) => p.id === pickProject)) pickProject = projects[0]?.id ?? "";
    const scrollSel = h("select", { class: "hz-input", onchange: (e: Event) => (pickScroll = (e.target as HTMLSelectElement).value) });
    for (const s of scrolls) scrollSel.append(h("option", { value: s.id, selected: s.id === pickScroll }, String(s.title ?? "巻物")));
    const projSel = h("select", { class: "hz-input", onchange: (e: Event) => (pickProject = (e.target as HTMLSelectElement).value) });
    for (const p of projects) projSel.append(h("option", { value: p.id, selected: p.id === pickProject }, p.name));
    const prompt = scrolls.find((s) => s.id === pickScroll)?.prompt;
    app(main, 
      say("どの依頼を、どの作業場でやればいい？"),
      h("div", { class: "hz-row" }, h("div", { class: "hz-grow" }, h("div", { class: "hz-note", text: "依頼の巻物" }), scrollSel), h("div", { class: "hz-grow" }, h("div", { class: "hz-note", text: "作業場" }), projSel)),
      typeof prompt === "string" ? h("pre", { class: "hz-pre", text: prompt }) : null,
      msg ? note(msg, "warn") : null,
      h("div", { class: "hz-menu" }, button("渡す", () => void doSubmit(), "pink"), button("もどる", () => ((view = "menu"), (msg = ""), draw()), "ghost")),
    );
    scrollSel.addEventListener("change", () => draw());
  }

  async function doSubmit(): Promise<void> {
    view = "waiting";
    draw();
    const r = await core.commission.submit(pickScroll, heroineId, pickProject, () => alive);
    if (!alive) return;
    if (!r.ok) {
      msg = r.reason;
      view = "handover";
      return draw();
    }
    approval = { taskId: r.taskId, question: r.question };
    view = "approval";
    draw();
  }

  function drawApproval(): void {
    if (!approval) return;
    const a = approval;
    const q = a.question;
    const detail = h("dl", { class: "hz-kv" });
    fillDetail(detail, q?.detail);
    const decide = async (allow: boolean) => {
      approval = null;
      const r = await core.commission.decideStart(a.taskId, allow);
      if (!alive) return;
      if (!r.ok) msg = r.reason ?? "うまくいきませんでした。";
      else if (r.allowed) {
        msg = "";
        core.bus.toast(`${opts.speaker}が依頼を受け取った。`);
      } else msg = "依頼はやめておいた。巻物は手元にある。";
      view = "menu";
      draw();
    };
    main.append(
      h("div", { class: "hz-ask" }, h("div", { class: "hz-row" }, chip("はじめる前の確認", "sun")), h("div", { class: "q", text: q?.text || "この依頼を始めてもいい？" }), detail),
      h("div", { class: "hz-menu" }, button("許可する", () => void decide(true), "mint"), button("やめる", () => void decide(false), "ghost")),
    );
  }

  function drawQuestion(): void {
    const t = task();
    if (!t || !t.question || t.answered) {
      view = "menu";
      return draw();
    }
    const q = t.question;
    const detail = h("dl", { class: "hz-kv" });
    fillDetail(detail, q.detail);
    const errEl = note(msg, "warn");
    const opts2 = h("div", { class: "hz-menu" });
    for (const o of q.options) {
      opts2.append(button(o.label, () => reply(o.id, ""), o.kind === "deny" || o.id === "deny" ? "ghost" : "pink"));
    }
    const ask = h("div", { class: "hz-ask" }, h("div", { class: "hz-row" }, chip(q.kind === "approval" || q.kind === "permission" ? "確認" : "質問", "pink"), chip(`${t.round} 回目`, "gray")), h("div", { class: "q", text: q.text }), detail);
    main.append(ask, opts2);
    if (q.allow_text) {
      const ta = h("textarea", { class: "hz-input", placeholder: q.options.length ? "または自分の言葉で答える" : "答えを書いてください", value: qText, style: "min-height:70px" });
      ta.addEventListener("input", () => (qText = ta.value));
      main.append(h("div", { class: "hz-field" }, ta), h("div", { class: "hz-menu" }, button("この言葉で答える", () => reply("", qText), "mint")));
    }
    main.append(errEl, h("div", { class: "hz-menu" }, button("あとで", leave, "ghost")));
    function reply(optionId: string, text: string): void {
      const r = core.commission.answer(t!.id, optionId, text);
      if (!r.ok) {
        msg = r.reason ?? "送れませんでした。";
        return draw();
      }
      msg = "";
      qText = "";
      view = "status";
      draw();
    }
  }

  function drawDelivery(): void {
    const t = task();
    if (!t || !t.ready) {
      view = "menu";
      return draw();
    }
    const brief = t.ready.summary.length > 160 ? t.ready.summary.slice(0, 160) + "…" : t.ready.summary;
    app(main, 
      say(`できたよ！ ${t.round > 1 ? `（${t.round} 回目の納品）` : ""}\n${brief}`),
      msg ? note(msg, "warn") : null,
      h(
        "div",
        { class: "hz-menu" },
        button("巻物を受け取る", () => {
          const r = core.commission.receiveResult(t.id);
          if (!r.ok) msg = r.reason ?? "";
          else {
            msg = "";
            view = "review";
          }
          draw();
        }, "mint"),
        leaveBtn("あとで"),
      ),
    );
  }

  function drawReview(): void {
    const t = task();
    if (!t) {
      view = "menu";
      return draw();
    }
    main.append(say("確認してみて。"));
    rev = reviewView(core, t.id, leave, () => {
      // 差し戻し／承認の結果で納品でなくなった
      queueMicrotask(() => {
        if (view === "review") {
          view = "menu";
          draw();
        }
      });
    });
    main.append(rev.el);
  }

  function drawStatus(): void {
    const t = task();
    if (!t) {
      view = "menu";
      return draw();
    }
    const state = core.commission.stateText(t.id);
    main.append(
      say(t.approving ? "承認ありがとう。結果を待っているところ。" : "いま取りかかってるよ。待っててね。"),
      h("div", { class: "hz-row" }, chip(state, "sun"), chip(`${t.round} 回目`, "gray"), chip(`トークン ${tokensText(t.usage)}`, "gray"), t.step ? h("span", { class: "hz-note", text: t.step }) : null),
      h("div", { class: "hz-menu" }, leaveBtn()),
    );
  }

  draw();
  return {
    kind: "dialog",
    el,
    advance: () => (view === "lines" ? (nextLine(), true) : false),
    dispose: () => {
      alive = false;
      offs.forEach((f) => f());
      rev?.dispose();
      if (approval) {
        // 確認の途中で閉じた：許可を出さずに断る（巻物は残る）
        const taskId = approval.taskId;
        approval = null;
        void core.commission.decideStart(taskId, false);
      }
      finish();
    },
  };
}

