/** 小さな DOM ヘルパー（フレームワークなし）。 */
export type Child = Node | string | number | null | undefined | false;
export interface Props {
  class?: string;
  text?: string;
  [key: string]: unknown;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = String(v);
      else if (k === "text") el.textContent = String(v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
      else if (k in el && k !== "list") (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el: HTMLElement, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function button(label: string, onclick: () => void, cls = "", disabled = false): HTMLButtonElement {
  return h("button", { class: `hz-btn ${cls}`.trim(), type: "button", onclick, disabled }, label);
}

/** 画面の枠（見出し＋閉じるボタン付きの角丸カード）。 */
export function panel(title: string, body: HTMLElement, onClose: () => void, cls = ""): HTMLElement {
  return h(
    "section",
    { class: `hz-panel ${cls}`.trim(), role: "dialog", "aria-label": title },
    h("header", { class: "hz-panel-head" }, h("h2", { text: title }), h("button", { class: "hz-x", type: "button", "aria-label": "閉じる", onclick: onClose }, "×")),
    body,
  );
}

export function chip(text: string, cls = ""): HTMLElement {
  return h("span", { class: `hz-chip ${cls}`.trim(), text });
}

export function note(text: string, cls = ""): HTMLElement {
  return h("p", { class: `hz-note ${cls}`.trim(), text });
}

/** el.append の null を許す版。 */
export function app(el: HTMLElement, ...children: Child[]): void {
  append(el, children);
}
