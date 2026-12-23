// How the page is laid out: kept per browser, apart from the data of the home.
import { tr } from "./i18n.js";
import { el } from "./ui.js";

const KEY = "deimic-studio-ui";

function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

export const prefs = { codeHidden: false, groups: [], folded: [], sizes: {}, ...read() };

export function savePrefs() {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // The layout is not worth an error message.
  }
}

// A bar that resizes a panel through a CSS variable on the target element.
// direction: 1 when dragging right or down makes the panel bigger, -1 otherwise.
export function resizer({ target, name, axis, direction, min, max, title }) {
  const vertical = axis === "y";
  const limit = () => Math.max(min, max());
  const apply = (size) => {
    if (size) target.style.setProperty(`--${name}`, `${Math.round(Math.min(limit(), Math.max(min, size)))}px`);
    else target.style.removeProperty(`--${name}`);
  };
  const remember = (size) => {
    if (size) prefs.sizes[name] = Math.round(Math.min(limit(), Math.max(min, size)));
    else delete prefs.sizes[name];
    apply(prefs.sizes[name]);
    savePrefs();
  };
  const bar = el("div", {
    class: `resizer ${vertical ? "horizontal" : "vertical"}`,
    role: "separator",
    tabindex: "0",
    "aria-label": title,
    "aria-orientation": vertical ? "horizontal" : "vertical",
    title: tr`${title}. Podwójne kliknięcie przywraca rozmiar.`,
    ondblclick: () => remember(null),
    onkeydown: (event) => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      remember(panelSize() + step * direction * 20);
    },
    onpointerdown: (event) => {
      event.preventDefault();
      bar.setPointerCapture(event.pointerId);
      const start = vertical ? event.clientY : event.clientX;
      const before = panelSize();
      let size = null;
      const move = (e) => {
        size = before + ((vertical ? e.clientY : e.clientX) - start) * direction;
        apply(size);
      };
      const end = () => {
        bar.removeEventListener("pointermove", move);
        bar.classList.remove("active");
        if (size !== null) remember(size);
      };
      bar.classList.add("active");
      bar.addEventListener("pointermove", move);
      bar.addEventListener("lostpointercapture", end, { once: true });
    },
  });
  // The panel sits right before the bar when it grows with the pointer, right after it otherwise.
  function panelSize() {
    const box = (direction > 0 ? bar.previousElementSibling : bar.nextElementSibling).getBoundingClientRect();
    return vertical ? box.height : box.width;
  }
  apply(prefs.sizes[name]);
  return bar;
}
