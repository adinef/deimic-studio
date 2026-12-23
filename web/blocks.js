// Blocks written by the user: their tile definitions and the popup that edits them.
import { tr } from "./i18n.js";
import { typeName } from "./picker.js";
import * as api from "./api.js";
import { walk } from "./devices.js";
import { confirmDialog, dialog, el, newId, selectBox } from "./ui.js";

const PREFIX = "user_";
const PLACEHOLDER = /\{\{\s*([\p{L}\p{N}_]+)(?:\.(?:address|number))?\s*\}\}/gu;
const PARAM_TYPES = [["device", tr("urządzenie")], ["number", tr("liczba")], ["text", tr("tekst")], ["variable", tr("zmienna")]];
const CATEGORIES = [["action", tr("instrukcja (coś robi)")], ["condition", tr("warunek (tak albo nie)")]];

const clean = (text) => String(text).replace(/[{}]/g, "");

function field(param) {
  const name = `p_${param.name}`;
  if (param.type === "device") return { name, type: "device", deviceTypes: [param.deviceType || "output"] };
  if (param.type === "number") return { name, type: "number", default: 0, min: -1e9, max: 1e9, integer: false };
  if (param.type === "variable") return { name, type: "variable" };
  return { name, type: "text", default: "" };
}

// Mirrors catalog.user_tile in Python.
function spec(block) {
  const words = [clean(block.name), ...block.params.map((p) => `${clean(p.label || p.name)} {p_${p.name}}`)];
  return {
    kind: PREFIX + block.id, group: tr("Własne"), category: block.category, title: block.name,
    sentence: words.join(", "), fields: block.params.map(field), containers: [], block,
  };
}

export const allSpecs = (app) => [...app.catalog.tiles, ...app.home.customTiles.map(spec)];

function scriptsUsing(app, block) {
  return app.home.scripts.filter((script) => {
    let found = false;
    walk(script.tiles, (tile) => { if (tile.kind === PREFIX + block.id) found = true; });
    return found;
  }).map((script) => script.name);
}

// Keeps the values of tiles that survive an edit and fills in new parameters.
function migrate(app, block) {
  for (const script of app.home.scripts) {
    walk(script.tiles, (tile) => {
      if (tile.kind !== PREFIX + block.id) return;
      const params = {};
      for (const item of spec(block).fields) params[item.name] = tile.params[item.name] ?? item.default ?? "";
      tile.params = params;
    });
  }
}

export function blockDialog(app, existing, done) {
  const draft = existing ? structuredClone(existing) : { id: newId("b"), name: "", category: "action", code: "", params: [] };
  const known = new Map(draft.params.map((p) => [p.name, p]));
  const rows = el("div", {});
  const errors = el("div", {});

  function syncParams() {
    const names = [...new Set([...draft.code.matchAll(PLACEHOLDER)].map((m) => m[1]))];
    draft.params = names.map((name) => {
      if (!known.has(name)) known.set(name, { name, label: name, type: "device", deviceType: "output" });
      return known.get(name);
    });
    rows.replaceChildren(...draft.params.map((param) => el("div", { class: "row" },
      el("code", {}, `{{${param.name}}}`),
      el("input", {
        type: "text", value: param.label, placeholder: tr("etykieta na kafelku"),
        oninput: (e) => { param.label = e.target.value; },
      }),
      selectBox(PARAM_TYPES, param.type, (type) => { param.type = type; syncParams(); }),
      param.type === "device"
        ? selectBox(Object.entries(app.catalog.deviceTypes).map(([key, value]) => [key, typeName(value)]),
          param.deviceType || "output", (type) => { param.deviceType = type; })
        : null)));
  }

  const body = el("div", { class: "form" },
    el("label", {}, tr("Nazwa"), el("input", {
      type: "text", value: draft.name, placeholder: tr("np. Mrugnij lampą"),
      oninput: (e) => { draft.name = e.target.value; },
    })),
    el("label", {}, tr("Rodzaj"), selectBox(CATEGORIES, draft.category, (value) => { draft.category = value; })),
    el("label", {}, tr("Kod JavaScript"), el("textarea", {
      class: "code-input", rows: "7", spellcheck: "false",
      placeholder: tr("set_output_toggle({{lampa}});\nsleep({{sekundy}});\nset_output_toggle({{lampa}});"),
      oninput: (e) => { draft.code = e.target.value; syncParams(); },
    }, draft.code)),
    el("p", { class: "hint" }, tr("Wpisz {{nazwa}} tam, gdzie kafelek ma mieć pole. Urządzenie wstawia się jako „adres, numer”, ")
      + tr("a {{nazwa.address}} i {{nazwa.number}} pojedynczo. Tekst dostaje cudzysłowy sam. ")
      + tr("Warunek to jedno wyrażenie, np. get_hr() > {{godzina}}; błędne odczyty (-1, -100) sprawdź w nim samodzielnie.")),
    rows, errors);
  syncParams();

  const actions = [{ label: tr("Anuluj"), run: () => true }];
  if (existing) {
    actions.push({
      label: tr("Usuń blok"),
      run: () => {
        const users = scriptsUsing(app, existing);
        if (users.length) {
          errors.replaceChildren(el("p", { class: "problem" }, tr`Blok jest używany w skryptach: ${users.join(", ")}.`));
          return false;
        }
        confirmDialog(tr("Usunąć blok?"), tr`„${existing.name}” zniknie z palety.`, tr("Usuń"), () => {
          app.home.customTiles = app.home.customTiles.filter((b) => b.id !== existing.id);
          done();
        });
        return false;
      },
    });
  }
  actions.push({
    label: tr("Zapisz blok"),
    primary: true,
    run: async () => {
      const { messages } = await api.checkBlock(draft);
      if (existing && existing.category !== draft.category && scriptsUsing(app, existing).length) {
        messages.push(tr("Nie można zmienić rodzaju bloku, który jest już użyty w skrypcie."));
      }
      if (messages.length) {
        errors.replaceChildren(...messages.map((m) => el("p", { class: "problem" }, m)));
        return false;
      }
      const at = app.home.customTiles.findIndex((b) => b.id === draft.id);
      if (at < 0) app.home.customTiles.push(draft);
      else app.home.customTiles[at] = draft;
      migrate(app, draft);
      done();
      return true;
    },
  });
  dialog(existing ? tr("Edytuj blok") : tr("Nowy blok"), body, actions);
}
