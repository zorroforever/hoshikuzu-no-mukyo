import { DEFAULT_HUB_URL } from "../../core";
import { button, h, note, panel } from "../dom";
import type { Ctx, Screen } from "../ctx";

/** Hub 設定：url・token（貼り付けたら二度と見せない）・有効。 */
export function hubSettingsScreen(ctx: Ctx): Screen {
  const { core, settings } = ctx;
  const body = h("div", { class: "hz-body" });
  const el = panel("Hub の設定", body, () => ctx.close(), "narrow");
  const url = h("input", { class: "hz-input", type: "text", value: settings.url, placeholder: DEFAULT_HUB_URL, autocomplete: "off", spellcheck: false });
  const token = h("input", { class: "hz-input", type: "password", placeholder: "", autocomplete: "new-password", spellcheck: false });
  const enabled = h("input", { type: "checkbox", checked: settings.enabled });
  const status = h("div", { class: "hz-note" });
  const tokenState = h("div", { class: "hz-note" });
  const tokenReset = h("span");

  const sync = () => {
    status.textContent = core.hub.statusText();
    const has = settings.token !== "";
    token.placeholder = has ? "保存済み（変えるときだけ貼り付け）" : "Hub が作った token を貼り付け";
    tokenState.textContent = has ? "token は保存済みです。画面には表示しません。" : "token はまだありません。Hub の data-dir の token ファイルの中身を貼り付けてください。";
  };
  const off = core.hub.events.on("stateChanged", sync);

  const save = () => {
    settings.update(url.value, token.value, enabled.checked);
    token.value = "";
    settings.applyTo(core.hub);
    core.bus.toast(settings.enabled ? "Hub の設定を保存して接続します。" : "Hub の設定を保存した（接続しない）。");
    sync();
  };
  const clearToken = button("token を消す", () => {
    settings.clearToken();
    settings.applyTo(core.hub);
    sync();
  }, "ghost small");
  tokenReset.append(clearToken);

  body.append(
    note("Agent Hub に接続すると、ヒロインに開発の依頼を渡せます。"),
    h("div", { class: "hz-field" }, h("label", { text: "Hub の URL" }), url),
    h("div", { class: "hz-field" }, h("label", { text: "token" }), token, tokenState, tokenReset),
    h("label", { class: "hz-check" }, enabled, "Hub につなぐ"),
    h("div", { class: "hz-field" }, status, note("つながらないときは、Hub の設定ファイルの allowed_origins に、このゲームのページのアドレス（例 http://127.0.0.1:5173）が入っているか確かめてください。")),
    h("div", { class: "hz-row end" }, button("つなぎ直す", () => core.hub.reconnect(), "ghost"), button("閉じる", () => ctx.close(), "ghost"), button("保存", save, "pink")),
  );
  sync();
  return { kind: "panel", el, dispose: off };
}
