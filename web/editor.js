// The tile editor: script list, palette, rail with tiles and the live code.
import { tr } from "./i18n.js";
import * as api from "./api.js";
import { allSpecs, blockDialog } from "./blocks.js";
import { createCodePanel } from "./codepanel.js";
import { addDialog, addEntries, nextSlot, walk } from "./devices.js";
import { deviceName, deviceSelect, pickDevices, plain } from "./picker.js";
import { prefs, resizer, savePrefs } from "./prefs.js";
import { confirmDialog, dialog, el, newId, selectBox } from "./ui.js";

const WEEKDAYS = [[1, tr("pn")], [2, tr("wt")], [3, tr("śr")], [4, tr("cz")], [5, tr("pt")], [6, tr("so")], [0, tr("nd")]];
const BODY = ["logic", "action"];
const CATEGORIES = [["logic", tr("Logika"), tr("Steruje przebiegiem skryptu")], ["condition", tr("Warunki"), tr("Sprawdzają, wchodzą do „Jeżeli”")],
  ["action", tr("Polecenia"), tr("Coś robią")]];
const MANY_DEVICES = 12; // from here on a tile also offers the searchable popup

let app;
let scriptId = null;
let selected = null;
let result = null;
let filter = "";
let dragged = null; // { kind } from the palette or { id } of an existing tile
let generateTimer = null;
let generation = 0;
// On a narrow screen one panel is shown at a time; the same width is in style.css.
const PHONE = window.matchMedia("(max-width: 1000px)");
const PANELS = [["tiles", tr("+ Kafelki")], ["script", tr("Skrypt")], ["code", "JavaScript"]];
let panel = "script";
let aim = null; // { owner, name }: the empty place that was tapped, waiting for a tile
let barOpen = false;
const histories = new Map(); // script id -> { undo: [], redo: [], key }
const nodes = {};
let codePanel = null;

const script = () => app.home.scripts.find((s) => s.id === scriptId) || null;
const spec = (kind) => allSpecs(app).find((t) => t.kind === kind);

// ---- history

function history() {
  if (!histories.has(scriptId)) histories.set(scriptId, { undo: [], redo: [], key: null });
  return histories.get(scriptId);
}

// Remember the tiles before a change; repeated typing in one field is one step.
function remember(key = null) {
  const h = history();
  if (key && h.key === key) return;
  h.undo.push(JSON.stringify(script().tiles));
  if (h.undo.length > 100) h.undo.shift();
  h.redo = [];
  h.key = key;
}

function travel(from, to) {
  const h = history();
  if (!h[from].length) return;
  h[to].push(JSON.stringify(script().tiles));
  script().tiles = JSON.parse(h[from].pop());
  h.key = null;
  commit();
}

// ---- tree operations

function findTile(id, list = script().tiles, parent = null) {
  for (let index = 0; index < list.length; index += 1) {
    const tile = list[index];
    if (tile.id === id) return { tile, list, index, parent };
    for (const key of ["conditions", "then", "else"]) {
      const found = tile[key] && findTile(id, tile[key], tile);
      if (found) return found;
    }
  }
  return null;
}

function defaultValue(field) {
  if (field.type === "device") {
    const fitting = app.home.devices.filter((d) => field.deviceTypes.includes(d.type));
    return fitting.length === 1 ? fitting[0].id : "";
  }
  if (field.type === "variable") return app.home.variables.length === 1 ? app.home.variables[0].id : "";
  if (field.type === "place") return app.home.places.length === 1 ? app.home.places[0].id : "";
  if (["floors", "places", "devices"].includes(field.type)) return [];
  return structuredClone(field.default ?? "");
}

function createTile(kind) {
  const definition = spec(kind);
  const tile = { id: newId("t"), kind, params: {} };
  for (const field of definition.fields) tile.params[field.name] = defaultValue(field);
  for (const key of definition.containers) tile[key] = [];
  if (kind === "once_per_day" || kind === "throttle") {
    tile.params.slot = nextSlot(app.home, app.home.settings.slotBase);
  }
  return tile;
}

// Fresh ids (and variable slots) for a copied or inserted subtree.
function renumber(tile) {
  tile.id = newId("t");
  if (tile.params.slot !== undefined) {
    tile.params.slot = undefined;
    tile.params.slot = nextSlot(app.home, app.home.settings.slotBase);
  }
  for (const key of ["conditions", "then", "else"]) for (const child of tile[key] || []) renumber(child);
}

const accepts = (listName, category) => (listName === "conditions" ? category === "condition" : BODY.includes(category));

function insert(list, index, tile) {
  list.splice(index, 0, tile);
  selected = tile.id;
}

// Click in the palette: put the tile where the selection is.
function addByClick(kind) {
  const current = script();
  if (!current) return;
  remember();
  const tile = createTile(kind);
  const place = selected && findTile(selected);
  const wanted = aim;
  aim = null;
  const wantedList = wanted && (wanted.owner ? findTile(wanted.owner)?.tile[wanted.name] : current.tiles);
  if (wantedList && accepts(wanted.name, spec(kind).category)) {
    insert(wantedList, wantedList.length, tile);
  } else if (spec(kind).category === "condition") {
    let target = place;
    while (target && !target.tile.conditions) target = target.parent && findTile(target.parent.id);
    if (target) {
      insert(target.tile.conditions, target.tile.conditions.length, tile);
    } else {
      const block = createTile("if");
      block.conditions.push(tile);
      current.tiles.push(block);
      selected = block.id;
    }
  } else if (place && place.tile.then) {
    insert(place.tile.then, place.tile.then.length, tile);
    selected = place.tile.id;
  } else if (place && spec(place.tile.kind).category !== "condition") {
    insert(place.list, place.index + 1, tile);
  } else {
    insert(current.tiles, current.tiles.length, tile);
  }
  if (PHONE.matches) showPanel("script");
  commit(tile.id);
  if (PHONE.matches) nodes.rail.querySelector(`[data-tile="${tile.id}"]`)?.scrollIntoView({ block: "center" });
}

// Dragging needs a mouse. The arrows go through every place the tile may be in, in reading order,
// so they also move it into and out of blocks.
function moveTile(id, step) {
  const from = findTile(id);
  const { category } = spec(from.tile.kind);
  const places = [];
  const visit = (list, name) => {
    for (let i = 0; i <= list.length; i += 1) {
      const same = list === from.list && i === from.index + 1; // right behind itself: nothing would change
      if (accepts(name, category) && !same) places.push({ list, index: i });
      if (list[i] && list[i] !== from.tile) {
        for (const key of ["conditions", "then", "else"]) if (list[i][key]) visit(list[i][key], key);
      }
    }
  };
  visit(script().tiles, "root");
  const next = places[places.findIndex((p) => p.list === from.list && p.index === from.index) + step];
  if (!next) return;
  remember();
  from.list.splice(from.index, 1);
  insert(next.list, next.list === from.list && from.index < next.index ? next.index - 1 : next.index, from.tile);
  commit(id);
  nodes.rail.querySelector(`[data-tile="${id}"]`)?.scrollIntoView({ block: "nearest" });
}

function drop(listOwner, listName, index) {
  const source = dragged;
  dragged = null;
  if (!source) return;
  const list = listOwner ? listOwner[listName] : script().tiles;
  if (source.kind) {
    if (!accepts(listName, spec(source.kind).category)) return;
    remember();
    const tile = createTile(source.kind);
    insert(list, index, tile);
    commit(tile.id);
    return;
  }
  const from = findTile(source.id);
  if (!from || !accepts(listName, spec(from.tile.kind).category)) return;
  let inside = false;
  walk([from.tile], (t) => { if (listOwner && t.id === listOwner.id) inside = true; });
  if (inside) return;
  remember();
  const target = from.list === list && from.index < index ? index - 1 : index;
  from.list.splice(from.index, 1);
  insert(list, target, from.tile);
  commit(from.tile.id);
}

function removeTile(id) {
  remember();
  const found = findTile(id);
  found.list.splice(found.index, 1);
  selected = found.parent?.id ?? null;
  commit();
}

function duplicate(id) {
  remember();
  const found = findTile(id);
  const copy = structuredClone(found.tile);
  found.list.splice(found.index + 1, 0, copy);
  renumber(copy);
  selected = copy.id;
  commit(copy.id);
}

// ---- rendering of tiles

function setParam(tile, name, value, rerender = false) {
  remember(rerender ? null : `${tile.id}.${name}`);
  tile.params[name] = value;
  app.changed();
  scheduleGenerate();
  if (rerender) renderRail();
}

function chips(tile, name, list) {
  const values = tile.params[name];
  return el("span", { class: "chips" }, list.map(([value, label]) => el("button", {
    class: values.includes(value) ? "chip on" : "chip",
    onclick: () => setParam(tile, name,
      values.includes(value) ? values.filter((v) => v !== value) : [...values, value], true),
  }, label)));
}

function choice(tile, field, list, placeholder) {
  return selectBox([["", placeholder], ...list], tile.params[field.name],
    (value) => setParam(tile, field.name, value, true), { "data-field": field.name });
}

function fieldControl(tile, field) {
  const value = tile.params[field.name];
  const common = { "data-field": field.name };
  switch (field.type) {
    case "device": {
      const fitting = app.home.devices.filter((d) => field.deviceTypes.includes(d.type));
      const addOne = () => addDialog(app, { types: field.deviceTypes,
        done: (device) => setParam(tile, field.name, device.id, true) });
      const list = deviceSelect(app, fitting, value,
        tr`wybierz: ${field.deviceTypes.map((t) => app.catalog.deviceTypes[t].label.toLowerCase()).join(tr(" lub "))}`,
        (id) => setParam(tile, field.name, id, true), common, addOne);
      if (fitting.length < MANY_DEVICES) return list;
      return el("span", { class: "device-choice" }, list, el("button", {
        class: "tool", title: tr("Szukaj urządzenia"),
        onclick: () => pickDevices(app, { devices: fitting, selected: [value], multiple: false, add: addOne,
          done: ([id]) => { if (id) setParam(tile, field.name, id, true); } }),
      }, "⌕"));
    }
    case "devices": {
      const fitting = app.home.devices.filter((d) => field.deviceTypes.includes(d.type));
      const names = fitting.filter((d) => value.includes(d.id)).map(deviceName);
      return el("button", {
        ...common, class: "button many", title: names.join(", ") || null,
        onclick: () => pickMany(tile, field, value),
      }, names.length ? `${names.slice(0, 3).join(", ")}${names.length > 3 ? tr` i ${names.length - 3} więcej` : ""}`
        : tr("wybierz urządzenia"));
    }
    case "variable":
      return choice(tile, field, app.home.variables.map((v) => [v.id, v.label || tr`nr ${v.slot}`]), tr("wybierz zmienną"));
    case "place":
      return choice(tile, field, app.home.places.map((p) => [p.id, p.label]), tr("wybierz pokój"));
    case "places":
      return app.home.places.length
        ? chips(tile, field.name, app.home.places.map((p) => [p.id, p.label]))
        : el("em", {}, tr("wszystkie"));
    case "floors": {
      const floors = [...new Set(app.home.places.map((p) => p.levelId))].sort((a, b) => a - b);
      return floors.length ? chips(tile, field.name, floors.map((f) => [f, String(f)])) : el("em", {}, tr("wszystkie"));
    }
    case "multi":
      return chips(tile, field.name, field.options);
    case "weekdays":
      return chips(tile, field.name, WEEKDAYS);
    case "select":
      // With one condition "all" and "any" mean the same, so the choice waits for the second one.
      if (field.name === "match" && tile.conditions?.length < 2) {
        return selectBox(field.options, value, () => {}, { ...common, disabled: true,
          title: tr("Wybór ma znaczenie od dwóch warunków. Dodaj drugi, aby go odblokować.") });
      }
      return selectBox(field.options, value, (picked) => setParam(tile, field.name, picked, true), common);
    case "number":
      return el("input", {
        ...common, type: "number", class: "num", min: String(field.min), max: String(field.max),
        step: field.integer ? "1" : "any", value: String(value),
        oninput: (e) => setParam(tile, field.name, e.target.value === "" ? "" : Number(e.target.value)),
      });
    case "time":
    case "color":
      return el("input", { ...common, type: field.type, value, oninput: (e) => setParam(tile, field.name, e.target.value) });
    case "flag":
      return el("label", { class: "check" }, el("input", {
        ...common, type: "checkbox", checked: value,
        onchange: (e) => setParam(tile, field.name, e.target.checked),
      }), field.label);
    case "code":
      return el("textarea", {
        ...common, class: "code-input", rows: "4", spellcheck: "false",
        oninput: (e) => setParam(tile, field.name, e.target.value),
      }, value);
    default:
      return el("input", {
        ...common, type: "text", value, placeholder: field.placeholder || "",
        oninput: (e) => setParam(tile, field.name, e.target.value),
      });
  }
}

// Adding a device goes back to the list, with the earlier choice and the new device marked.
function pickMany(tile, field, selected) {
  const again = (ids) => { pickMany(tile, field, ids); return false; };
  pickDevices(app, {
    devices: app.home.devices.filter((d) => field.deviceTypes.includes(d.type)), selected, multiple: true,
    done: (ids) => setParam(tile, field.name, ids, true),
    add: (ids) => addDialog(app, { types: field.deviceTypes, back: () => again(ids), done: (device) => again([...ids, device.id]) }),
  });
}

// "Włącz {device}" -> text and controls in reading order.
function sentence(tile, definition) {
  return definition.sentence.split(/(\{\w+\})/).map((part) => {
    const match = part.match(/^\{(\w+)\}$/);
    if (!match) return el("span", {}, part);
    return fieldControl(tile, definition.fields.find((f) => f.name === match[1]));
  });
}

function conditionsTitle(tile) {
  if (tile.conditions.length < 2) return tr("warunki");
  return tile.params.match === "any" ? tr("warunki: wystarczy jeden z nich (LUB)") : tr("warunki: muszą być spełnione wszystkie (ORAZ)");
}

function tileNode(tile) {
  const definition = spec(tile.kind);
  const tool = (label, title, action, kind = "") => el("button", { class: `tool ${kind}`, title, "aria-label": title, onclick: action }, label);
  const node = el("div", {
    class: `module ${definition.category}${selected === tile.id ? " selected" : ""}`,
    "data-tile": tile.id,
    onclick: (event) => {
      event.stopPropagation();
      if (event.target.closest("input, select, textarea, button, label")) {
        selected = tile.id;
        markSelected();
        return;
      }
      selected = selected === tile.id ? null : tile.id;
      markSelected();
    },
    onmouseover: (event) => { event.stopPropagation(); highlight(tile.id); },
    onmouseout: () => highlight(null),
  },
  el("div", { class: "face" },
    el("span", {
      class: "grip", title: tr("Przeciągnij"), draggable: "true",
      ondragstart: (event) => {
        dragged = { id: tile.id };
        event.dataTransfer.setData("text/plain", tile.id);
        event.dataTransfer.setDragImage(event.target.closest(".module"), 10, 10);
      },
    }),
    el("div", { class: "sentence" }, sentence(tile, definition)),
    el("div", { class: "tools" },
      tool("↑", tr("Przesuń w górę"), () => moveTile(tile.id, -1), "move"),
      tool("↓", tr("Przesuń w dół"), () => moveTile(tile.id, 1), "move"),
      tool("⧉", tr("Duplikuj"), () => duplicate(tile.id)),
      tool("✕", tr("Usuń"), () => removeTile(tile.id)))),
  definition.hint ? el("p", { class: "hint tile-hint" }, definition.hint) : "",
  el("div", { class: "messages" }));

  if (definition.containers.includes("conditions")) {
    node.append(el("div", { class: "branch conditions" }, el("h4", {}, conditionsTitle(tile)),
      listNode(tile, "conditions", tr("Przeciągnij tu warunek"))));
  }
  if (definition.containers.includes("then")) {
    node.append(el("div", { class: "branch" },
      tile.conditions ? el("h4", {}, tile.kind === "if" ? "to" : tr("powtarzaj")) : null, listNode(tile, "then", tr("Przeciągnij tu działanie"))));
  }
  if (definition.containers.includes("else")) {
    node.append(el("div", { class: "branch" },
      el("h4", {}, tr("w przeciwnym razie")), listNode(tile, "else", tr("nic (możesz coś tu przeciągnąć)"))));
  }
  return node;
}

function listNode(owner, name, placeholder) {
  const tiles = owner ? owner[name] : script().tiles;
  const indexAt = (list, y) => {
    const children = [...list.querySelectorAll(":scope > .module")];
    const index = children.findIndex((child) => {
      const box = child.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    return { index: index < 0 ? children.length : index, children };
  };
  const clear = (list) => {
    list.classList.remove("over", "at-end");
    for (const child of list.querySelectorAll(":scope > .drop-before")) child.classList.remove("drop-before");
  };
  const fits = () => {
    if (!dragged) return false;
    const kind = dragged.kind || findTile(dragged.id)?.tile.kind;
    return Boolean(kind) && accepts(name, spec(kind).category);
  };
  return el("div", {
    class: "list",
    ondragover: (event) => {
      if (!fits()) return;
      event.preventDefault();
      event.stopPropagation();
      const list = event.currentTarget;
      for (const other of nodes.rail.querySelectorAll(".list.over")) clear(other);
      const { index, children } = indexAt(list, event.clientY);
      list.classList.add("over");
      if (children[index]) children[index].classList.add("drop-before");
      else list.classList.add("at-end");
    },
    ondragleave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) clear(event.currentTarget); },
    ondrop: (event) => {
      if (!fits()) return;
      event.preventDefault();
      event.stopPropagation();
      drop(owner, name, indexAt(event.currentTarget, event.clientY).index);
    },
  }, tiles.length ? tiles.map(tileNode) : el("p", {
    class: "placeholder",
    onclick: (event) => {
      if (!PHONE.matches) return;
      event.stopPropagation();
      selected = owner?.id ?? null;
      aim = { owner: selected, name };
      showPanel("tiles");
    },
  }, PHONE.matches ? tr`Dotknij, aby dodać ${name === "conditions" ? tr("warunek") : tr("kafelek")}` : placeholder));
}

function markSelected() {
  for (const node of nodes.rail.querySelectorAll(".module")) {
    node.classList.toggle("selected", node.dataset.tile === selected);
  }
}

function highlight(tileId) {
  for (const line of nodes.code.querySelectorAll(".line")) {
    line.classList.toggle("lit", line.dataset.tile === tileId && Boolean(tileId));
  }
}

function lightTile(tileId) {
  for (const node of nodes.rail.querySelectorAll(".module")) {
    node.classList.toggle("lit", node.dataset.tile === tileId);
  }
}

// ---- code panel

function scheduleGenerate() {
  clearTimeout(generateTimer);
  generateTimer = setTimeout(generate, 150);
}

async function generate() {
  const current = script();
  const mine = (generation += 1);
  if (!current) return;
  try {
    const answer = await api.generate(current, app.home);
    if (mine !== generation) return;
    result = answer;
  } catch (error) {
    if (mine !== generation) return;
    const empty = { code: "", lineMap: [], length: 0 };
    result = { variants: { full: empty, plain: empty, min: empty }, limit: app.catalog.limit,
      problems: [{ tileId: null, field: null, level: "error", message: error.message }] };
  }
  codePanel.update(current, result);
  showProblems();
}

function showProblems() {
  for (const node of nodes.rail.querySelectorAll(".module")) {
    const own = result.problems.filter((p) => p.tileId === node.dataset.tile);
    node.classList.toggle("faulty", own.some((p) => p.level === "error"));
    node.querySelector(":scope > .messages").replaceChildren(...own.map((p) =>
      el("p", { class: p.level === "error" ? "problem" : "warning" }, p.message)));
    for (const control of node.querySelectorAll(":scope > .face [data-field]")) {
      control.classList.toggle("invalid", own.some((p) => p.field === control.dataset.field));
    }
  }
}

// ---- page

function renderRail() {
  if (!script()) return;
  const scroll = nodes.rail.scrollTop;
  nodes.rail.replaceChildren(el("div", { class: "din" }, listNode(null, "root",
    tr("Pusta szyna. Przeciągnij kafelek z lewej albo kliknij go."))));
  nodes.rail.scrollTop = scroll;
  if (result) showProblems();
}

function editBlock(block) {
  blockDialog(app, block, () => {
    app.changed();
    renderPalette();
    renderRail();
    scheduleGenerate();
  });
}

function renderPalette() {
  const wanted = filter.trim().toLowerCase();
  const all = allSpecs(app);
  const categories = new Map([[tr("Własne"), ""], ...all.filter((t) => !t.block).map((t) => [t.group, t.category])]);
  const names = [...categories.keys()];
  const picked = prefs.groups.filter((name) => names.includes(name));
  const toggle = (next) => { prefs.groups = next; savePrefs(); renderPalette(); };
  nodes.groups.replaceChildren(
    el("button", { class: picked.length ? "chip" : "chip on", onclick: () => toggle([]) }, tr("Wszystkie")),
    ...names.map((name) => el("button", {
      class: `chip ${categories.get(name)}${picked.includes(name) ? " on" : ""}`,
      "aria-pressed": String(picked.includes(name)),
      onclick: () => toggle(picked.includes(name) ? picked.filter((n) => n !== name) : [...picked, name]),
    }, name)));

  const visible = all.filter((tile) => (!picked.length || picked.includes(tile.group))
    && (!wanted || `${tile.title} ${tile.group} ${tile.sentence} ${tile.hint || ""}`.toLowerCase().includes(wanted)));
  const stock = (tile) => el("button", {
    class: `stock ${tile.category}`,
    draggable: "true",
    title: tile.hint || null,
    ondragstart: (event) => { dragged = { kind: tile.kind }; event.dataTransfer.setData("text/plain", tile.kind); },
    onclick: () => addByClick(tile.kind),
  }, tile.title);
  const entry = (tile) => (tile.block
    ? el("div", { class: "own" }, stock(tile),
      el("button", { class: "tool", title: tr("Edytuj blok"), onclick: () => editBlock(tile.block) }, "✎"))
    : stock(tile));

  const sections = CATEGORIES.map(([category, title, about]) => {
    const tiles = visible.filter((tile) => tile.category === category);
    if (!tiles.length) return null;
    // What was asked for is always shown, folded or not.
    const open = Boolean(wanted) || picked.length > 0 || !prefs.folded.includes(category);
    const groups = [...new Set(tiles.map((tile) => tile.group))];
    return el("section", { class: `category ${category}` },
      el("button", {
        class: "category-head", "aria-expanded": String(open), title: about,
        onclick: () => {
          prefs.folded = open ? [...prefs.folded, category] : prefs.folded.filter((c) => c !== category);
          savePrefs();
          renderPalette();
        },
      }, el("span", {}, open ? "▾" : "▸"), el("h3", {}, title), el("small", {}, String(tiles.length))),
      open ? groups.map((group) => [
        groups.length > 1 || category === "action" ? el("h4", {}, group) : null,
        ...tiles.filter((tile) => tile.group === group).map(entry)]).flat() : null);
  }).filter(Boolean);
  nodes.tiles.replaceChildren(
    ...(sections.length ? sections : [el("p", { class: "empty" }, tr("Nic nie pasuje do filtra."))]),
    el("button", { class: "button new-block", onclick: () => editBlock(null) }, tr("Nowy własny blok")));
}

// Redraw after a structural change.
function commit(plugged) {
  app.changed();
  renderRail();
  if (plugged) nodes.rail.querySelector(`[data-tile="${plugged}"]`)?.classList.add("plugged");
  scheduleGenerate();
}

function addScript(name, template) {
  const created = { id: newId("s"), name, runNote: template?.runNote || "", tiles: [] };
  app.home.scripts.push(created);
  if (template) {
    for (const source of template.tiles) {
      const tile = structuredClone(source);
      walk([tile], (t) => { if (t.kind === "once_per_day" || t.kind === "throttle") t.params.slot = -1; });
      created.tiles.push(tile);
      renumber(tile);
      // Preselect fields that have exactly one possible value.
      walk([tile], (t) => {
        for (const field of spec(t.kind).fields) {
          if (["device", "variable", "place"].includes(field.type) && !t.params[field.name]) {
            t.params[field.name] = defaultValue(field);
          }
        }
      });
    }
  }
  scriptId = created.id;
  selected = null;
  app.changed();
  app.render();
}

// ---- code into tiles

const pieces = (count, one, few, many) => `${count} ${count === 1 ? one
  : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? few : many}`;

// Asks for the names of new things first, then replaces the tiles. "Cofnij" brings the old ones back.
function applyCode(read) {
  const current = script();
  const { devices, variables, places } = read.added;
  const fresh = [...devices, ...variables, ...places];
  const put = () => {
    remember();
    addEntries(app, read.added);
    current.tiles = read.tiles;
    selected = null;
    const count = [];
    walk(read.tiles, (tile) => count.push(tile));
    const parts = [tr`Odtworzono ${pieces(count.length, tr("kafelek"), tr("kafelki"), tr("kafelków"))}.`];
    if (fresh.length) parts.push(tr`Dodano: ${fresh.map((entry) => entry.label).join(", ")}.`);
    if (read.own.length) {
      parts.push(tr`Bez odpowiednika, więc zostały jako „Własny kod”: linia ${read.own.map((own) => own.line).join(", ")}.`);
    }
    if (!read.exact) {
      parts.push(tr("Kafelki dają trochę inny kod niż wklejony, np. sprawdzają, czy odczyt się udał. Przejrzyj go przed użyciem."));
    }
    codePanel.finishEditing(parts);
    commit();
    if (PHONE.matches) showPanel("script");
  };
  if (!fresh.length) return put();
  const roomChoice = [["", tr("bez pomieszczenia")], ...app.home.places.map((p) => [p.id, p.label || tr("bez nazwy")])];
  const error = el("p", { class: "problem", hidden: true }, tr("Każda pozycja potrzebuje nazwy."));
  const kind = (entry) => (entry.type ? app.catalog.deviceTypes[entry.type].label
    : entry.slot !== undefined ? tr("Zmienna") : tr("Pomieszczenie"));
  const where = (entry) => (entry.type ? [app.catalog.deviceTypes[entry.type].address && entry.address,
    app.catalog.deviceTypes[entry.type].number && entry.number].filter((v) => v !== null).join(", ")
    : entry.slot ?? `${entry.levelId}, ${entry.roomId}`);
  return dialog(tr("Nazwij nowe pozycje"), el("div", {},
    el("p", { class: "hint" }, tr("Tych rzeczy z kodu nie ma jeszcze w zakładce Urządzenia. Dodam je tam.")),
    el("div", { class: "scroll" }, fresh.map((entry) => el("div", { class: "row" },
      el("span", { class: "found" }, `${kind(entry)} ${where(entry)}`),
      el("input", { type: "text", value: entry.label, oninput: (e) => { entry.label = e.target.value; } }),
      entry.type ? selectBox(roomChoice, entry.placeId, (room) => { entry.placeId = room; }) : null))), error), [
    { label: tr("Anuluj"), run: () => true },
    { label: tr("Dodaj i odtwórz kafelki"), primary: true, run: () => {
      error.hidden = fresh.every((entry) => entry.label.trim());
      if (error.hidden) put();
      return error.hidden;
    } },
  ]);
}

async function readCode(code) {
  const current = script();
  const used = [];
  walk(current.tiles, (tile) => used.push(...Object.values(tile.params).flat()));
  const read = await api.readScript(code, app.home, used.filter((value) => typeof value === "string"));
  if (script() === current) applyCode(read);
}

function togglePanel(key) {
  prefs[key] = !prefs[key];
  savePrefs();
  layout();
}

function layout() {
  const hidden = prefs.codeHidden && !PHONE.matches;
  nodes.workbench.classList.toggle("no-code", hidden);
  nodes.code.hidden = hidden;
  nodes.codeBar.hidden = hidden;
  nodes.codeTab.hidden = !hidden;
  nodes.workbench.dataset.panel = panel;
  for (const tab of nodes.panels.children) tab.classList.toggle("on", tab.dataset.panel === panel);
}

function showPanel(name) {
  panel = name;
  layout();
}

// The list of scripts, opened by a button: any number of them takes the same place in the bar.
function scriptPicker() {
  const list = el("div", { class: "script-list", role: "listbox", "aria-label": tr("Skrypty") });
  const choose = (id) => { scriptId = id; selected = null; app.render(); };
  const draw = () => {
    const parts = plain(search.value).split(/\s+/);
    const found = app.home.scripts.filter((s) => parts.every((word) => plain(`${s.name} ${s.runNote || ""}`).includes(word)));
    list.replaceChildren(...found.length ? found.map((s) => el("button", {
      class: "script-row", role: "option", "aria-selected": String(s.id === scriptId), onclick: () => choose(s.id),
    }, s.name || tr("bez nazwy"), s.runNote ? el("small", {}, s.runNote) : null)) : [el("p", { class: "empty" }, tr("Nic nie pasuje."))]);
  };
  const search = el("input", { type: "search", placeholder: tr("Szukaj skryptu"), "aria-label": tr("Szukaj skryptu"), oninput: () => draw() });
  const panel = el("div", { class: "script-menu", hidden: true }, search, list);
  const open = (shown) => {
    panel.hidden = !shown;
    button.setAttribute("aria-expanded", String(shown));
    if (!shown) return;
    search.value = "";
    draw();
    if (!PHONE.matches) search.focus(); // on a phone the keyboard would cover the list
    list.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  };
  const button = el("button", { class: "button script-open", title: tr("Wybierz skrypt"), "aria-expanded": "false",
    onclick: () => open(panel.hidden) }, `${tr("Skrypty")} (${app.home.scripts.length}) ▾`);
  return el("div", {
    class: "script-picker",
    onfocusout: (event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) open(false); },
    onkeydown: (event) => {
      if (panel.hidden) return;
      const rows = [...list.querySelectorAll(".script-row")];
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (event.key === "Escape") { open(false); button.focus(); }
      if (event.key === "Enter" && event.target === search) rows[0]?.click();
      if (!step) return;
      event.preventDefault();
      (rows[rows.indexOf(document.activeElement) + step] || search).focus();
    },
  }, button, panel);
}

document.addEventListener("click", (event) => {
  const menu = document.querySelector(".script-menu:not([hidden])");
  if (menu && !event.target.closest(".script-picker")) menu.previousElementSibling.click();
});

function scriptBar() {
  const current = script();
  const templates = [["", tr("Z szablonu…")], ...app.catalog.templates.map((t, i) => [i, t.name])];
  const bar = el("div", { class: `script-bar${barOpen ? " open" : ""}` },
    app.home.scripts.length ? scriptPicker() : null,
    el("button", { class: "button", onclick: () => addScript(tr`Skrypt ${app.home.scripts.length + 1}`) }, tr("Nowy skrypt")),
    selectBox(templates, "", (index) => {
      if (index !== "") addScript(app.catalog.templates[index].name, app.catalog.templates[index]);
    }, { class: current ? "more" : "" }),
    current ? [
      el("input", {
        type: "text", class: "name", value: current.name, placeholder: tr("nazwa skryptu"),
        oninput: (e) => { current.name = e.target.value; app.changed(); scheduleGenerate(); },
        onchange: () => app.render(),
      }),
      el("input", {
        type: "text", class: "note more", value: current.runNote, placeholder: tr("kiedy uruchamiać (notatka dla Ciebie)"),
        oninput: (e) => { current.runNote = e.target.value; app.changed(); },
      }),
      el("button", { class: "button", title: tr("Wyślij kod skryptu do innej aplikacji"), onclick: () => codePanel.share() }, tr("Udostępnij")),
      el("button", { class: "button quiet", title: "Ctrl+Z", onclick: () => travel("undo", "redo") }, tr("Cofnij")),
      el("button", { class: "button quiet more", title: "Ctrl+Y", onclick: () => travel("redo", "undo") }, tr("Ponów")),
      el("button", {
        class: "button quiet more",
        onclick: () => confirmDialog(tr("Usunąć skrypt?"), tr`„${current.name}” zniknie razem z kafelkami.`, tr("Usuń skrypt"), () => {
          app.home.scripts = app.home.scripts.filter((s) => s !== current);
          histories.delete(current.id);
          scriptId = null;
          app.changed();
          app.render();
        }),
      }, tr("Usuń skrypt")),
      el("button", {
        class: "button quiet phone-only", title: tr("Więcej"), "aria-label": tr("Więcej"),
        onclick: () => { barOpen = !barOpen; bar.classList.toggle("open", barOpen); },
      }, "⋯"),
    ] : null);
  return bar;
}

export function renderEditor(root, application) {
  app = application;
  if (!script()) scriptId = app.home.scripts[0]?.id ?? null;
  result = null;
  clearTimeout(generateTimer);

  if (!script()) {
    codePanel?.clear();
    root.replaceChildren(scriptBar(), el("div", { class: "welcome" },
      el("h1", {}, tr("Zacznij od urządzeń, potem złóż skrypt")),
      el("p", {}, app.home.devices.length
        ? tr("Utwórz nowy skrypt albo wybierz gotowy szablon z listy powyżej.")
        : tr("Najpierw dodaj urządzenia w zakładce Urządzenia, żeby kafelki miały czym sterować."))));
    return;
  }

  nodes.tiles = el("div", { class: "stock-list" });
  nodes.groups = el("div", { class: "chips group-filter" });
  nodes.rail = el("div", { class: "rail", onclick: () => { selected = null; markSelected(); } });
  codePanel ??= createCodePanel(() => app, lightTile, scheduleGenerate, () => togglePanel("codeHidden"), readCode);
  nodes.code = codePanel.node;
  codePanel.clear();
  const palette = el("aside", { class: "palette" },
    el("input", {
      type: "search", placeholder: tr("Szukaj kafelka"), value: filter,
      oninput: (e) => { filter = e.target.value; renderPalette(); },
    }),
    nodes.groups, nodes.tiles);
  nodes.workbench = el("div", { class: "workbench" });
  const paletteBar = resizer({ target: nodes.workbench, name: "palette", axis: "x", direction: 1, min: 160,
    max: () => window.innerWidth * 0.4, title: tr("Szerokość listy kafelków") });
  nodes.codeBar = resizer({ target: nodes.workbench, name: "code", axis: "x", direction: -1, min: 260,
    max: () => window.innerWidth * 0.6, title: tr("Szerokość podglądu kodu") });
  nodes.codeTab = el("div", { class: "side-tab" }, codePanel.strip,
    el("button", { class: "side-open", title: tr("Pokaż podgląd JavaScript"), onclick: () => togglePanel("codeHidden") },
      tr("◂ Pokaż JavaScript")));
  nodes.workbench.append(palette, paletteBar, nodes.rail, nodes.codeBar, nodes.code, nodes.codeTab);
  nodes.panels = el("nav", { class: "panel-tabs phone-only" }, PANELS.map(([name, label]) => el("button", {
    "data-panel": name, onclick: () => { aim = null; showPanel(name); },
  }, label)));
  root.replaceChildren(scriptBar(), nodes.workbench, nodes.panels);
  layout();
  renderPalette();
  renderRail();
  generate();
}

document.addEventListener("keydown", (event) => {
  if (!app || app.view !== "scripts" || !script() || !event.ctrlKey) return;
  if (event.target.closest("input, textarea")) return;
  const key = event.key.toLowerCase();
  if (key === "z") { event.preventDefault(); travel("undo", "redo"); }
  if (key === "y") { event.preventDefault(); travel("redo", "undo"); }
});

PHONE.addEventListener("change", () => { if (app?.view === "scripts" && script()) app.render(); });

document.addEventListener("dragend", () => {
  dragged = null;
  for (const node of document.querySelectorAll(".list.over, .drop-before")) {
    node.classList.remove("over", "at-end", "drop-before");
  }
});
