/**
 * UI 開発ページ。本物の createCore() と見せかけの UiHost の上に mountUi を載せる。
 * URL：?fresh（最初から）/ ?open=board|shop|desk_study|desk_kitchen|cat|scroll_desk|inventory|hub|wake
 *      ?talk=<heroineId> / ?hub=ws://…&token=…（Hub につなぐ）/ ?dev=0（開発ボタンを隠す）
 *      ?scroll=1（依頼の巻物と委託を用意）/ ?gold=500 / ?scrolls=2（白紙の巻物）/ ?area=town
 */
import { HubSettings, createCore } from "../core";
import { mountUi } from "./index";

const q = new URLSearchParams(location.search);
const SAVE_KEY = "hoshikuzu.ui-dev.save";
const core = createCore({ saveKey: SAVE_KEY });

if (q.has("fresh") || !core.state.load()) core.state.newGame();
if (!core.state.hasName()) core.state.setPlayerName("ハル");
if (!core.state.getFlag("tutorial_done") && !q.has("wake")) core.state.setFlag("tutorial_done", true);
if (!q.has("wake")) core.house.markWakeupSeen();
if (q.has("gold")) core.state.addGold(Number(q.get("gold")) || 0);
if (q.has("scrolls")) core.state.addItem("blank_scroll", Number(q.get("scrolls")) || 0, 99);

// Hub：token は URL に一度だけ載せ、読んだら URL から消す。ログには出さない。
if (q.has("hub")) {
  const s = new HubSettings();
  s.update(q.get("hub") ?? "", q.get("token") ?? "", true);
  const clean = new URLSearchParams(location.search);
  clean.delete("token");
  history.replaceState(null, "", `${location.pathname}${clean.toString() ? "?" + clean.toString() : ""}`);
}

// ?scroll=1：依頼の巻物を1本書き、開発の委託を受けておく
if (q.has("scroll")) {
  core.state.addItem("blank_scroll", 1, 99);
  core.state.addItem("brush_ink", 1, 99);
  core.items.writeRequestScroll("README に、このゲームの遊び方を日本語で短く書き足してください。");
  core.quests.acceptOffer("commission");
}

let area = q.get("area") ?? "town";
const host = {
  setInputEnabled: (on: boolean) => {
    status.textContent = `入力：${on ? "ON" : "OFF（画面を開いている）"}　場所：${area}`;
  },
  currentAreaId: () => area,
  teleport: (a: string, _spawn: string) => {
    area = a;
    core.npc.setPlayerArea(a);
    return true;
  },
};

const dev = document.getElementById("dev")!;
if (q.get("dev") === "0") dev.style.display = "none";
const status = document.createElement("div");
status.className = "st";
dev.append(status);
host.setInputEnabled(true);

core.npc.setPlayerArea(area);
core.npc.nearPlayer = () => true;
const ui = mountUi(core, host);

function btn(label: string, fn: () => void): void {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = fn;
  dev.append(b);
}
btn("掲示板", () => ui.open("board"));
btn("道具屋", () => ui.open("shop"));
btn("書斎の机", () => ui.open("desk_study"));
btn("台所の机", () => ui.open("desk_kitchen"));
btn("黒猫", () => ui.open("cat"));
btn("巻物を書く", () => ui.open("scroll_desk"));
btn("持ち物 (I)", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "i" })));
for (const id of core.npc.heroineIds()) {
  btn(`${core.npc.heroineName(id)}に話す`, () => {
    core.npc.place(id, area);
    ui.talk(id);
  });
}
btn("+500G", () => core.state.addGold(500));
btn("+白紙×3・筆と墨", () => {
  core.state.addItem("blank_scroll", 3, 99);
  core.state.addItem("brush_ink", 1, 99);
});
btn("+帰還の巻物", () => core.state.addItem("return_scroll", 1, 99));
btn("巻物を1本書く", () => {
  core.state.addItem("blank_scroll", 1, 99);
  core.state.addItem("brush_ink", 1, 99);
  const r = core.items.writeRequestScroll("README に、このゲームの遊び方を日本語で短く書き足してください。");
  core.bus.toast(r.ok ? "巻物を書いた" : r.reason);
});
btn("トースト", () => core.bus.toast("星屑がきらりと光った。"));
btn("ヒント", () => ui.hint("E：掲示板を見る"));
btn("最初から", () => {
  localStorage.removeItem(SAVE_KEY);
  location.search = "?fresh";
});

// 掲示板の全部の種類を受けられるよう、ヒロインに「会った」状態を用意しておく
for (const id of core.npc.heroineIds()) core.npc.place(id, area);

const win = window as unknown as { __core: unknown; __ui: unknown };
win.__core = core;
win.__ui = ui;

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  core.npc.advance(dt);
  ui.update(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

const open = q.get("open");
const talk = q.get("talk");
setTimeout(() => {
  if (open === "inventory") window.dispatchEvent(new KeyboardEvent("keydown", { key: "i" }));
  else if (open === "hub") (document.querySelector(".hz-hubchip") as HTMLElement | null)?.click();
  else if (open && open !== "wake") ui.open(open as Parameters<typeof ui.open>[0]);
  if (talk) ui.talk(talk);
}, 50);
