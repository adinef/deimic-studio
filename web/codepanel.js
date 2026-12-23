// The code side of the editor: three variants, their lengths, copying and saving to files.
import { tr } from "./i18n.js";
import * as api from "./api.js";
import { shareScript } from "./share.js";
import { copyText, dialog, el, selectBox } from "./ui.js";

const VARIANTS = [["full", tr("z etykietami")], ["plain", tr("bez etykiet")], ["min", tr("zminifikowany")]];
const SHORT = { full: "opis", plain: "bez", min: "min" }; // captions under the icons of the narrow strip
const COMMENT_MODES = [["full", tr("pełne opisy nad poleceniami")], ["names", tr("tylko nazwy urządzeń")]];
const TOAST_DELAY = 800;

// read: turns typed code into tiles, throws when the code is wrong.
export function createCodePanel(getApp, lightTile, regenerate, hide, read) {
  const node = el("aside", { class: "code" });
  const strip = el("div", { class: "copy-strip" }); // copying while the panel is hidden
  const toast = document.getElementById("limit-toast");
  let view = "full";
  let script = null;
  let result = null;
  let toastTimer = null;
  let dismissed = "";
  let savedNote = null;
  let keepNote = false; // the note is about the code that is just coming
  let editor = null; // the text field, while code is being pasted

  // Which message the corner should show, or "" when the script fits as it is.
  function limitMessage() {
    const { variants, limit } = result;
    if (variants.full.length <= limit) return "";
    const over = tr`Skrypt ma ${variants.full.length} znaków, limit to ${limit}.`;
    if (variants.plain.length <= limit) {
      return tr`${over} Bez etykiet (${variants.plain.length}) i zminifikowany (${variants.min.length}) się zmieszczą.`;
    }
    if (variants.min.length <= limit) {
      return tr`${over} Zadziała tylko w wersji zminifikowanej: ${variants.min.length} znaków.`;
    }
    return tr`${over} Nie zadziała nawet zminifikowany (${variants.min.length} znaków). Podziel go na dwa.`;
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
        }, tr("Zamknij")));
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
        `${saved.folder ? tr`Zapisano w ${saved.folder}` : tr("Pobrano")}: ${saved.files.map((f) => f.name).join(", ")}.`,
        tooLong.length ? tr` Za długie dla Deimica: ${tooLong.join(", ")}.` : "");
    } catch (error) {
      savedNote = el("p", { class: "problem" }, tr`Nie zapisano: ${error.message}`);
    }
    draw();
  }

  function folderRow() {
    const app = getApp();
    const settings = app.home.settings;
    const input = el("input", {
      type: "text", value: settings.scriptsDir || "", placeholder: app.catalog.defaultScriptsDir,
      title: tr("Puste pole: katalog scripts obok aplikacji"),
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
    }, tr("Wybierz…")));
  }

  function commentRow() {
    const app = getApp();
    const mode = app.home.settings.commentMode === "names" ? "names" : "full";
    return el("label", { class: "comment-mode", title: tr("Dotyczy wariantu „z etykietami”") }, tr("Komentarze:"),
      selectBox(COMMENT_MODES, mode, (picked) => {
        app.home.settings.commentMode = picked;
        view = "full";
        app.changed();
        regenerate();
      }));
  }

  // Why a variant cannot be copied, or "" when it can.
  function obstacle(key) {
    if (!script.tiles.length) return tr("Skrypt jest pusty");
    if (result.problems.some((p) => p.level === "error")) return tr("Najpierw popraw błędy w kafelkach");
    if (result.variants[key].length > result.limit) return tr`Za długi dla Deimica: ${result.variants[key].length} / ${result.limit}`;
    return "";
  }

  async function copyTo(key, show) {
    show(await copyText(result.variants[key].code));
  }

  // The variant on the screen, or the first one that fits.
  function share() {
    if (!result) return;
    const key = [view, ...VARIANTS.map(([name]) => name)].find((name) => !obstacle(name));
    if (key) shareScript(script.name || tr("Skrypt"), result.variants[key].code);
    else dialog(tr("Nie można udostępnić"), el("p", {}, `${obstacle("min")}.`), [{ label: tr("Zamknij"), run: () => true }]);
  }

  function drawStrip() {
    strip.replaceChildren(...VARIANTS.map(([key, name]) => {
      const why = obstacle(key);
      const title = tr`Kopiuj ${name} (${result.variants[key].length} znaków)`;
      const icon = el("span", { class: "icon" }, "⧉");
      const button = el("button", {
        class: "copy-icon", disabled: Boolean(why), title: why ? `${title}. ${why}.` : title, "aria-label": title,
        onclick: () => copyTo(key, (done) => {
          icon.textContent = done ? "✓" : "✕";
          button.title = done ? tr("Skopiowano") : tr("Przeglądarka nie pozwoliła skopiować");
          setTimeout(() => { icon.textContent = "⧉"; button.title = title; }, 2000);
        }),
      }, icon, el("small", {}, SHORT[key]));
      return button;
    }));
  }

  function startEditing() {
    const problem = el("p", { class: "problem", hidden: true });
    const area = el("textarea", { class: "code-input code-editor", spellcheck: "false", autocapitalize: "off",
      "aria-label": tr("Kod skryptu"), placeholder: tr("Wklej tu skrypt, np.\nif (get_weather_temp() > 25) {\n  set_roller_down(11, 1);\n}") });
    area.value = script.tiles.length ? result.variants[view].code : "";
    const go = el("button", { class: "button primary", onclick: async () => {
      go.disabled = true;
      problem.hidden = true;
      try {
        await read(area.value);
      } catch (error) {
        problem.textContent = error.message;
        problem.hidden = false;
        const line = Number(error.message.match(/^Linia (\d+)/)?.[1]);
        if (line) { // show the place
          const lines = area.value.split("\n");
          const start = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
          area.focus();
          area.setSelectionRange(start, start + (lines[line - 1] ?? "").length);
        }
      } finally {
        go.disabled = false;
      }
    } }, tr("Odtwórz kafelki"));
    editor = [
      el("div", { class: "code-head" }, el("h3", {}, tr("Wklej lub zmień kod"))),
      el("p", { class: "hint" }, tr("Kafelki tego skryptu zostaną zastąpione. „Cofnij” przywróci poprzednie.")),
      area, problem,
      el("div", { class: "code-actions" }, el("button", { class: "button", onclick: () => { editor = null; draw(); } }, tr("Anuluj")), go),
    ];
    draw();
    area.focus();
    area.select();
  }

  function draw() {
    if (!result || !script) {
      strip.replaceChildren();
      return node.replaceChildren();
    }
    drawStrip();
    if (editor) {
      if (!node.contains(editor[2])) node.replaceChildren(...editor);
      return undefined;
    }
    const errors = result.problems.filter((p) => p.level === "error");
    const general = result.problems.filter((p) => !p.tileId);
    const current = result.variants[view];
    const { limit } = result;
    const lines = current.code ? current.code.split("\n") : [];
    const blocked = errors.length > 0 || !script.tiles.length;
    const left = limit - current.length;

    const table = VARIANTS.flatMap(([key, name]) => {
      const { length } = result.variants[key];
      const copy = el("button", {
        class: "button",
        disabled: Boolean(obstacle(key)),
        title: obstacle(key) || null,
        onclick: () => copyTo(key, (done) => { copy.textContent = done ? tr("Skopiowano") : tr("Nie udało się"); }),
      }, tr("Kopiuj"));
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
          left < 0 ? tr`${current.length} / ${limit}, o ${-left} za dużo` : tr`${current.length} / ${limit}, zostało ${left}`),
        el("button", { class: "button", title: tr("Wklej skrypt i zamień go na kafelki"), onclick: startEditing }, tr("Wklej kod")),
        el("button", { class: "button hide-code", title: tr("Schowaj podgląd JavaScript"), onclick: hide }, tr("Ukryj ▸"))),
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
        ? el("p", { class: "problem" }, tr`Do poprawienia: ${errors.length}. Kopiowanie i zapis są zablokowane.`)
        : null,
      commentRow(),
      el("div", { class: "variants" }, table),
      getApp().catalog.hosted ? null : folderRow(),
      el("button", { class: "button primary", disabled: blocked, onclick: (e) => saveFiles(e.target) },
        getApp().catalog.hosted ? tr("Pobierz pliki") : tr("Zapisz do plików")),
      savedNote,
    ];
    node.replaceChildren(...parts.flat().filter(Boolean));
  }

  return {
    node,
    strip,
    share,
    finishEditing(messages) {
      editor = null;
      savedNote = el("div", { class: "read-note" }, messages.map((text) => el("p", { class: "saved" }, text)));
      keepNote = true;
    },
    clear() {
      script = null;
      result = null;
      savedNote = null;
      editor = null;
      clearTimeout(toastTimer);
      toast.hidden = true;
      strip.replaceChildren();
      node.replaceChildren();
    },
    update(current, generated) {
      if (!keepNote && savedNote && result?.variants.full.code !== generated.variants.full.code) savedNote = null;
      keepNote = false;
      script = current;
      result = generated;
      // Do not redraw under the cursor while the folder path is being typed.
      if (!node.querySelector(".folder input:focus")) draw();
      scheduleToast();
    },
  };
}
