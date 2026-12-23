// Small DOM helpers shared by the views.
import { tr } from "./i18n.js";

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "class") node.className = value;
    else if (name in node && typeof value !== "string") node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function options(list, selected) {
  return list.map(([value, label]) => el("option", { value: String(value), selected: value === selected }, label));
}

// A <select> that reports the original (typed) value, not its string form.
export function selectBox(list, selected, onPick, attributes = {}) {
  return el("select", {
    ...attributes,
    onchange: (event) => onPick(event.target.selectedIndex < 0 ? "" : list[event.target.selectedIndex][0]),
  }, options(list, selected));
}

export function newId(prefix) {
  return prefix + Math.random().toString(36).slice(2, 9);
}

export function dialog(title, body, actions) {
  const host = document.getElementById("dialog-host");
  const close = () => host.replaceChildren();
  const buttons = actions.map(({ label, primary, run }) => el("button", {
    class: primary ? "button primary" : "button",
    onclick: async () => { if (await run() !== false) close(); },
  }, label));
  host.replaceChildren(el("div", { class: "veil" },
    el("div", { class: "dialog" }, el("h2", {}, title), body,
      el("div", { class: "dialog-actions" }, buttons))));
}

export const confirmDialog = (title, message, label, run) => dialog(title, el("p", {}, message), [
  { label: tr("Anuluj"), run: () => true },
  { label, primary: true, run },
]);

// The clipboard API exists only on https and localhost; the old way works everywhere.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el("textarea", { class: "off-screen", readonly: true });
    area.value = text;
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    return done;
  }
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
