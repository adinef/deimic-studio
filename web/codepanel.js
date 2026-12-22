// The code side of the editor: three variants, their lengths, copying and saving to files.
import * as api from "./api.js";
import { el, selectBox } from "./ui.js";

const VARIANTS = [["full", "z etykietami"], ["plain", "bez etykiet"], ["min", "zminifikowany"]];
const COMMENT_MODES = [["full", "pełne opisy nad poleceniami"], ["names", "tylko nazwy urządzeń"]];
const TOAST_DELAY = 800;

export function createCodePanel(getApp, lightTile, regenerate, hide) {
  const node = el("aside", { class: "code" });
  const toast = document.getElementById("limit-toast");
  let view = "full";
  let script = null;
  let result = null;
  let toastTimer = null;
  let dismissed = "";
  let savedNote = null;

  // Which message the corner should show, or "" when the script fits as it is.
  function limitMessage() {
    const { variants, limit } = result;
    if (variants.full.length <= limit) return "";
    const over = `Skrypt ma ${variants.full.length} znaków, limit to ${limit}.`;
    if (variants.plain.length <= limit) {
      return `${over} Bez etykiet (${variants.plain.length}) i zminifikowany (${variants.min.length}) się zmieszczą.`;
    }
    if (variants.min.length <= limit) {
      return `${over} Zadziała tylko w wersji zminifikowanej: ${variants.min.length} znaków.`;
    }
    return `${over} Nie zadziała nawet zminifikowany (${variants.min.length} znaków). Podziel go na dwa.`;
  }

  // Shown only after the typing stops, so the number does not flicker.
  function scheduleToast() {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      const message = result && getApp().view === "scripts" ? limitMessage() : "";
      toast.hidden = !message || message === dismissed;
      if (!message) dismissed = "";
      else {
        toast.replaceChildren(el("p", {}, message), el("button", {
          class: "button",
          onclick: () => { dismissed = message; toast.hidden = true; },
        }, "Zamknij"));
      }
    }, TOAST_DELAY);
  }

  async function saveFiles(button) {
    const app = getApp();
    button.disabled = true;
    try {
      const saved = await api.saveScript(script, app.home);
      const tooLong = saved.files.filter((f) => !f.fits).map((f) => f.name);
      savedNote = el("p", { class: "saved" },
        `${saved.folder ? `Zapisano w ${saved.folder}` : "Pobrano"}: ${saved.files.map((f) => f.name).join(", ")}.`,
        tooLong.length ? ` Za długie dla Deimica: ${tooLong.join(", ")}.` : "");
    } catch (error) {
      savedNote = el("p", { class: "problem" }, `Nie zapisano: ${error.message}`);
    }
    draw();
  }

  function folderRow() {
    const app = getApp();
    const settings = app.home.settings;
    const input = el("input", {
      type: "text", value: settings.scriptsDir || "", placeholder: app.catalog.defaultScriptsDir,
      title: "Puste pole: katalog scripts obok aplikacji",
      oninput: (e) => { settings.scriptsDir = e.target.value; app.changed(); },
    });
    return el("div", { class: "folder" }, input, el("button", {
      class: "button",
      onclick: async () => {
        try {
          const { folder } = await api.pickFolder(app.home);
          if (folder) {
            settings.scriptsDir = folder;
            app.changed();
            draw();
          }
        } catch (error) {
          savedNote = el("p", { class: "problem" }, error.message);
          draw();
        }
      },
    }, "Wybierz…"));
  }

  function commentRow() {
    const app = getApp();
    const mode = app.home.settings.commentMode === "names" ? "names" : "full";
    return el("label", { class: "comment-mode", title: "Dotyczy wariantu „z etykietami”" }, "Komentarze:",
      selectBox(COMMENT_MODES, mode, (picked) => {
        app.home.settings.commentMode = picked;
        view = "full";
        app.changed();
        regenerate();
      }));
  }

  function draw() {
    if (!result || !script) return node.replaceChildren();
    const errors = result.problems.filter((p) => p.level === "error");
    const general = result.problems.filter((p) => !p.tileId);
    const current = result.variants[view];
    const { limit } = result;
    const lines = current.code ? current.code.split("\n") : [];
    const blocked = errors.length > 0 || !script.tiles.length;
    const left = limit - current.length;

    const table = VARIANTS.flatMap(([key, name]) => {
      const { code, length } = result.variants[key];
      const copy = el("button", {
        class: "button",
        disabled: blocked || length > limit,
        title: length > limit ? "Za długi dla Deimica" : null,
        onclick: async () => {
          await navigator.clipboard.writeText(code);
          copy.textContent = "Skopiowano";
        },
      }, "Kopiuj");
      return [
        el("button", { class: key === view ? "pick on" : "pick", onclick: () => { view = key; draw(); } }, name),
        el("span", { class: length > limit ? "size over" : "size" }, String(length)),
        copy,
      ];
    });

    const parts = [
      el("div", { class: "code-head" },
        el("h3", {}, "JavaScript"),
        el("span", { class: left < 0 ? "meter over" : "meter" },
          left < 0 ? `${current.length} / ${limit}, o ${-left} za dużo` : `${current.length} / ${limit}, zostało ${left}`),
        el("button", { class: "button", title: "Schowaj podgląd JavaScript", onclick: hide }, "Ukryj ▸")),
      el("div", { class: left < 0 ? "bar over" : "bar" },
        el("i", { style: `width:${Math.min(100, (current.length / limit) * 100)}%` })),
      el("pre", { class: view === "min" ? "wrap" : "" }, lines.map((text, index) => el("div", {
        class: "line",
        "data-tile": current.lineMap[index] || "",
        onmouseover: () => lightTile(current.lineMap[index]),
        onmouseout: () => lightTile(null),
      }, text || " "))),
      general.map((p) => el("p", { class: "problem" }, p.message)),
      errors.length
        ? el("p", { class: "problem" }, `Do poprawienia: ${errors.length}. Kopiowanie i zapis są zablokowane.`)
        : null,
      commentRow(),
      el("div", { class: "variants" }, table),
      getApp().catalog.hosted ? null : folderRow(),
      el("button", { class: "button primary", disabled: blocked, onclick: (e) => saveFiles(e.target) },
        getApp().catalog.hosted ? "Pobierz pliki" : "Zapisz do plików"),
      savedNote,
    ];
    node.replaceChildren(...parts.flat().filter(Boolean));
  }

  return {
    node,
    clear() {
      script = null;
      result = null;
      savedNote = null;
      clearTimeout(toastTimer);
      toast.hidden = true;
      node.replaceChildren();
    },
    update(current, generated) {
      if (savedNote && result?.variants.full.code !== generated.variants.full.code) savedNote = null;
      script = current;
      result = generated;
      // Do not redraw under the cursor while the folder path is being typed.
      if (!node.querySelector(".folder input:focus")) draw();
      scheduleToast();
    },
  };
}
