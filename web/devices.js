// Labels for devices, rooms and variables, plus the import from the configurator.
import { tr } from "./i18n.js";
import * as api from "./api.js";
import { byRoom, matches, roomFilterOptions, typeName } from "./picker.js";
import { confirmDialog, dialog, el, newId, selectBox } from "./ui.js";

export function walk(tiles, visit) {
  for (const tile of tiles || []) {
    visit(tile);
    for (const key of ["conditions", "then", "else"]) walk(tile[key], visit);
  }
}

// Names of scripts that refer to the given id in any tile field.
export function usedIn(app, id) {
  return app.home.scripts.filter((script) => {
    let found = false;
    walk(script.tiles, (tile) => {
      for (const value of Object.values(tile.params)) {
        if (value === id || (Array.isArray(value) && value.includes(id))) found = true;
      }
    });
    return found;
  }).map((script) => script.name);
}

// done: what to redraw afterwards, the whole tab by default.
export function remove(app, section, entry, done = () => app.render()) {
  const users = usedIn(app, entry.id);
  if (users.length) {
    dialog(tr("Nie można usunąć"), el("p", {}, tr`„${entry.label}” jest używane w skryptach: ${users.join(", ")}.`),
      [{ label: tr("Rozumiem"), primary: true, run: () => true }]);
    return;
  }
  confirmDialog(tr("Usunąć?"), tr`„${entry.label || tr("bez nazwy")}” zniknie z listy.`, tr("Usuń"), () => {
    drop(app, section, entry.id);
    app.changed();
    done();
  });
}

const textInput = (app, entry, key, placeholder, after = () => {}) => el("input", {
  type: "text",
  value: entry[key] ?? "",
  placeholder,
  oninput: (event) => { entry[key] = event.target.value; app.changed(); after(); },
});

const numberInput = (app, entry, key, max = 1000000) => el("input", {
  type: "number",
  min: "0",
  max: String(max),
  value: String(entry[key]),
  onchange: (event) => {
    const value = Math.min(max, Math.max(0, Math.trunc(Number(event.target.value) || 0)));
    event.target.value = String(value);
    entry[key] = value;
    app.changed();
  },
});

const TRAVEL_HINT = tr("Ile sekund roleta jedzie od końca do końca. Zmierz stoperem. Potrzebne do otwierania częściowego.");

const travelInput = (app, entry, key) => el("input", {
  type: "number", min: "1", max: "600", step: "any", value: String(entry[key] ?? ""),
  onchange: (event) => {
    const seconds = Number(event.target.value);
    if (event.target.value === "" || !Number.isFinite(seconds)) delete entry[key];
    else entry[key] = Math.min(600, Math.max(1, seconds));
    event.target.value = String(entry[key] ?? "");
    app.changed();
  },
});

const FLOOR_HINT = tr("Zostaw puste, żeby urządzenie było na piętrze swojego pomieszczenia. Piętro ustawia widok w symulacji.");

const floorInput = (app, device) => el("input", {
  type: "number", min: "0", max: "31", value: String(device.floor ?? ""), placeholder: tr("z pokoju"), title: FLOOR_HINT,
  "aria-label": tr("Piętro"),
  onchange: (event) => {
    const floor = Math.trunc(Number(event.target.value));
    if (event.target.value === "" || !Number.isFinite(floor)) delete device.floor;
    else device.floor = Math.min(31, Math.max(0, floor));
    event.target.value = String(device.floor ?? "");
    app.changed();
  },
});

const removeButton = (action) => el("button", { class: "button quiet", onclick: action }, tr("Usuń"));

function deviceRow(app, device) {
  const types = app.catalog.deviceTypes;
  const spec = types[device.type];
  const assigned = app.home.places.some((p) => p.id === device.placeId);

  let extra = null;
  if (device.type === "modbus") {
    extra = selectBox(app.catalog.registerTypes, device.registerType,
      (value) => { device.registerType = value; app.changed(); });
  } else if (device.type === "sonos") {
    extra = textInput(app, device, "zone", tr("nazwa strefy w Sonos"));
  } else if (device.type === "roller") {
    extra = el("div", { class: "travel", title: TRAVEL_HINT },
      el("label", {}, el("small", {}, tr("w górę, s")), travelInput(app, device, "travelUp")),
      el("label", {}, el("small", {}, tr("w dół, s")), travelInput(app, device, "travelDown")));
  }

  return el("tr", { "data-device": device.id },
    el("td", { class: "tick" }, el("input", {
      type: "checkbox", checked: ticked.has(device.id), "aria-label": tr("Zaznacz"),
      onchange: (e) => { if (e.target.checked) ticked.add(device.id); else ticked.delete(device.id); redrawBulk(); },
    })),
    el("td", {}, textInput(app, device, "label", tr("np. Lampa w salonie"))),
    el("td", {}, selectBox(Object.entries(types).map(([key, value]) => [key, typeName(value)]), device.type,
      (type) => {
        device.type = type;
        if (type === "modbus") device.registerType ??= 3;
        if (type === "sonos") device.zone ??= "";
        app.changed();
        app.render();
      })),
    el("td", { class: "narrow" }, spec.address ? [el("small", {}, spec.address), numberInput(app, device, "address")] : null),
    el("td", { class: "narrow" }, spec.number ? [el("small", {}, spec.number), numberInput(app, device, "number")] : null),
    el("td", {}, extra),
    el("td", {}, selectBox(roomOptions(app), assigned ? device.placeId : "", (value) => {
      device.placeId = value;
      app.changed();
      app.render();
    })),
    el("td", { class: "narrow" }, el("small", {}, tr("Piętro")), floorInput(app, device)),
    el("td", {}, removeButton(() => remove(app, "devices", device))));
}

// ---- filtering, shared by the read-only view and the editor

const filter = { text: "", room: "", type: "" };
const ticked = new Set(); // ids of devices marked for a bulk move
let redrawBulk = () => {};
let redrawDevices = () => {}; // the list of devices shows names of rooms

const roomOptions = (app) => [["", tr("bez pomieszczenia")], ...app.home.places.map((p) => [p.id, p.label || tr("bez nazwy")])];

// The filter bar with the table under it. Typing redraws only the table, so the cursor stays put.
function deviceList(app, columns, row, empty) {
  if (filter.room && !roomFilterOptions(app.home).some(([id]) => id === filter.room)) filter.room = "";
  const { devices } = app.home;
  if (!devices.length) return el("p", { class: "empty" }, empty);
  const holder = el("div", {});
  const count = el("small", {});
  const bulk = el("div", { class: "bulk" });
  const used = new Set(devices.map((d) => d.type));
  const types = Object.entries(app.catalog.deviceTypes).filter(([key]) => used.has(key) || key === filter.type);
  let visible = [];

  function draw() {
    visible = devices.filter((d) => matches(app, d, filter));
    count.textContent = visible.length === devices.length ? tr`Urządzeń: ${devices.length}`
      : tr`Pokazane: ${visible.length} z ${devices.length}`;
    holder.replaceChildren(visible.length
      ? el("table", {}, el("tbody", {}, byRoom(app.home, visible).flatMap((room) => [
        el("tr", { class: "group" }, el("th", { colspan: String(columns) }, `${room.label} (${room.devices.length})`)),
        ...room.devices.map(row)])))
      : el("p", { class: "empty" }, tr("Nic nie pasuje do filtra.")));
    redrawBulk();
  }
  redrawBulk = () => {
    if (app !== editor) return;
    for (const id of ticked) if (!devices.some((d) => d.id === id)) ticked.delete(id);
    const all = visible.length > 0 && visible.every((d) => ticked.has(d.id));
    bulk.replaceChildren(
      el("button", { class: "button", disabled: !visible.length, onclick: () => {
        for (const d of visible) { if (all) ticked.delete(d.id); else ticked.add(d.id); }
        draw();
      } }, all ? tr("Odznacz pokazane") : tr("Zaznacz pokazane")),
      ...(ticked.size ? [el("span", {}, tr`Zaznaczone: ${ticked.size}`),
        selectBox([[null, tr("Przenieś do…")], ...roomOptions(app)], null, (room) => {
          if (room === null) return;
          for (const d of devices) if (ticked.has(d.id)) d.placeId = room;
          ticked.clear();
          app.changed();
          app.render();
        })] : []));
  };
  const node = el("div", {},
    el("div", { class: "filters" },
      el("input", { type: "search", value: filter.text, placeholder: tr("Szukaj po nazwie, pokoju, typie, adresie (np. 41,16)"),
        oninput: (e) => { filter.text = e.target.value; draw(); } }),
      selectBox(roomFilterOptions(app.home), filter.room, (room) => { filter.room = room; draw(); }),
      selectBox([["", tr("wszystkie typy")], ...types.map(([key, value]) => [key, typeName(value)])], filter.type,
        (type) => { filter.type = type; draw(); }),
      count),
    bulk, holder);
  draw();
  return node;
}

const deviceTable = (app) => deviceList(app, 9, (device) => deviceRow(app, device),
  tr("Nie ma jeszcze urządzeń. Kliknij w konfiguratorze kilka urządzeń i wklej tutaj powstały kod."));

const problemList = (messages) => messages.map((m) => el("p", { class: "problem" }, m));

// New devices land in the room that is being looked at.
const roomInFilter = (app) => (app.home.places.some((p) => p.id === filter.room) ? filter.room : "");

// types: which ones to offer, all by default. preset: values to start with. done gets the new device; without it the view is redrawn.
export function addDialog(app, { types = Object.keys(app.catalog.deviceTypes), done = () => app.render(), back = () => true, preset = {} } = {}) {
  const draft = { label: "", type: types[0], address: 0, number: 0, placeId: roomInFilter(app), ...preset };
  const fields = el("div", { class: "form" });
  const errors = el("div", {});
  const number = (key, caption) => el("label", {}, caption, el("input", {
    type: "number", min: "0", value: String(draft[key]),
    oninput: (e) => { draft[key] = Number(e.target.value); },
  }));
  const text = (key, caption, placeholder) => el("label", {}, caption, el("input", {
    type: "text", value: draft[key] ?? "", placeholder, oninput: (e) => { draft[key] = e.target.value; },
  }));

  function draw() {
    const spec = app.catalog.deviceTypes[draft.type];
    if (draft.type === "modbus") draft.registerType ??= 3;
    fields.replaceChildren(...[
      text("label", tr("Etykieta"), tr("np. Lampa w salonie")),
      el("label", {}, tr("Pomieszczenie"), selectBox(roomOptions(app), draft.placeId, (v) => { draft.placeId = v; })),
      el("label", { title: FLOOR_HINT }, tr("Piętro (nieobowiązkowo, domyślnie z pomieszczenia)"),
        floorInput({ changed() {} }, draft)),
      el("label", {}, tr("Typ"), selectBox(types.map((type) => [type, typeName(app.catalog.deviceTypes[type])]),
        draft.type, (type) => { draft.type = type; draw(); })),
      spec.about ? el("p", { class: "hint" }, spec.about) : null,
      spec.address ? number("address", spec.address) : null,
      spec.number ? number("number", spec.number) : null,
      draft.type === "modbus" ? el("label", {}, tr("Rodzaj rejestru"),
        selectBox(app.catalog.registerTypes, draft.registerType, (v) => { draft.registerType = v; })) : null,
      draft.type === "sonos" ? text("zone", tr("Nazwa strefy w Sonos"), "") : null,
      ...(draft.type === "roller" ? [["travelUp", tr("Czas przejazdu w górę, s (nieobowiązkowo)")],
        ["travelDown", tr("Czas przejazdu w dół, s (nieobowiązkowo)")]].map(([key, caption]) =>
        el("label", { title: TRAVEL_HINT }, caption, travelInput({ changed() {} }, draft, key))) : []),
    ].filter(Boolean));
  }
  draw();

  dialog(tr("Dodaj urządzenie"), el("div", {}, fields, errors), [
    { label: tr("Anuluj"), run: back },
    {
      label: tr("Dodaj urządzenie"),
      primary: true,
      run: () => {
        const spec = app.catalog.deviceTypes[draft.type];
        const wrong = [];
        if (!draft.label.trim()) wrong.push(tr("Wpisz etykietę"));
        for (const key of ["address", "number"]) {
          if (!spec[key]) draft[key] = 0;
          else if (!Number.isInteger(draft[key]) || draft[key] < 0) wrong.push(tr`${spec[key]}: podaj liczbę od 0`);
        }
        if (draft.type === "sonos" && !draft.zone?.trim()) wrong.push(tr("Wpisz nazwę strefy"));
        if (wrong.length) {
          errors.replaceChildren(...problemList(wrong));
          return false;
        }
        const device = { id: newId("d"), ...draft };
        if (device.type !== "modbus") delete device.registerType;
        if (device.type !== "sonos") delete device.zone;
        if (device.type !== "roller") {
          delete device.travelUp;
          delete device.travelDown;
        }
        addEntries(app, { devices: [device] });
        app.changed();
        return done(device) ?? true;
      },
    },
  ]);
}

// Second step of the import: every found device gets a label and a room.
function labelDialog(app, found, room) {
  const drafts = found.map((device) => ({ ...device, label: "", placeId: room }));
  const errors = el("div", {});
  const rows = drafts.map((draft) => {
    const spec = app.catalog.deviceTypes[draft.type];
    const where = [spec.address ? draft.address : null, spec.number ? draft.number : null].filter((v) => v !== null);
    return el("div", { class: "row" },
      el("span", { class: "found" }, `${spec.label} ${where.join(", ")}`),
      el("input", { type: "text", placeholder: tr("etykieta"), oninput: (e) => { draft.label = e.target.value; } }),
      selectBox(roomOptions(app), draft.placeId, (v) => { draft.placeId = v; }));
  });
  dialog(tr("Nazwij urządzenia"), el("div", {}, el("div", { class: "scroll" }, rows), errors), [
    { label: tr("Anuluj"), run: () => true },
    {
      label: tr("Dodaj urządzenia"),
      primary: true,
      run: () => {
        if (drafts.some((d) => !d.label.trim())) {
          errors.replaceChildren(...problemList([tr("Każde urządzenie potrzebuje etykiety")]));
          return false;
        }
        app.home.devices.push(...drafts.map((draft) => ({ id: newId("d"), ...draft })));
        app.changed();
        app.render();
        return true;
      },
    },
  ]);
}

function importDialog(app) {
  let room = roomInFilter(app);
  const area = el("textarea", { class: "code-input", rows: "8", placeholder: "set_output_on(41, 16);\nset_roller_down(11, 1);" });
  const note = el("p", { class: "hint" }, tr("W następnym kroku nadasz etykiety."));
  const body = el("div", { class: "form" }, area,
    el("label", {}, tr("Pomieszczenie"), selectBox(roomOptions(app), room, (v) => { room = v; })), note);
  dialog(tr("Wklej z konfiguratora"), body, [
    { label: tr("Anuluj"), run: () => true },
    {
      label: tr("Dalej"),
      primary: true,
      run: async () => {
        const { devices } = await api.importDevices(area.value, app.home.devices);
        if (!devices.length) {
          note.textContent = tr("Nie znalazłem tu nowych urządzeń. Kod powinien zawierać wywołania typu set_output_on(41, 16).");
          return false;
        }
        labelDialog(app, devices, room);
        return false;
      },
    },
  ]);
}

export function removeRoom(app, place, done = () => app.render()) {
  const inside = app.home.devices.filter((d) => d.placeId === place.id).length;
  if (!inside || usedIn(app, place.id).length) return remove(app, "places", place, done);
  return confirmDialog(tr("Usunąć pomieszczenie?"),
    tr`„${place.label || tr("bez nazwy")}” zniknie z listy, a jego urządzenia (${inside}) zostaną bez pomieszczenia.`,
    tr("Usuń"), () => {
      for (const device of app.home.devices) if (device.placeId === place.id) changeDevice(app, device, { placeId: "" });
      drop(app, "places", place.id);
      app.changed();
      done();
    });
}

function placesPanel(app) {
  return el("section", { class: "card" },
    el("h2", {}, tr("Pomieszczenia")),
    el("p", { class: "hint" }, tr("ID piętra i pokoju są widoczne po prawej stronie konfiguratora. Potrzebne dla grup, temperatury pokoju i pięter w symulacji.")),
    app.home.places.map((place) => el("div", { class: "row" },
      textInput(app, place, "label", tr("np. Salon"), () => redrawDevices()),
      el("small", {}, tr("piętro")), numberInput(app, place, "levelId", 31),
      el("small", {}, tr("pokój")), numberInput(app, place, "roomId", 31),
      removeButton(() => removeRoom(app, place)))),
    el("button", {
      class: "button",
      onclick: () => {
        app.home.places.push({ id: newId("p"), label: "", levelId: 1, roomId: 1 });
        app.changed();
        app.render();
      },
    }, tr("Dodaj pomieszczenie")));
}

export function nextSlot(home, start) {
  const used = new Set(home.variables.map((v) => v.slot));
  for (const script of home.scripts) {
    walk(script.tiles, (tile) => { if (tile.params.slot !== undefined) used.add(tile.params.slot); });
  }
  let slot = start;
  while (used.has(slot)) slot += 1;
  return slot;
}

function variablesPanel(app) {
  return el("section", { class: "card" },
    el("h2", {}, tr("Zmienne")),
    el("p", { class: "hint" }, tr("Numer musi być wolny w istniejących skryptach. Trwała zmienna przeżywa restart systemu.")),
    app.home.variables.map((variable) => el("div", { class: "row" },
      textInput(app, variable, "label", tr("np. Tryb urlop")),
      el("small", {}, "numer"), numberInput(app, variable, "slot"),
      el("label", { class: "check" }, el("input", {
        type: "checkbox",
        checked: variable.persistent,
        onchange: (event) => { variable.persistent = event.target.checked; app.changed(); },
      }), tr("trwała")),
      removeButton(() => remove(app, "variables", variable)))),
    el("button", {
      class: "button",
      onclick: () => {
        app.home.variables.push({ id: newId("v"), label: "", slot: nextSlot(app.home, 1), persistent: true });
        app.changed();
        app.render();
      },
    }, tr("Dodaj zmienną")));
}

// ---- read-only view, editing on a copy, saving after a summary

const SECTIONS = [["devices", tr("Urządzenia")], ["places", tr("Pomieszczenia")], ["variables", tr("Zmienne")]];

let editor = null; // the edited copy; null means read-only

// Changes and removes the same way: in the data and in the copy that is being edited.
const copies = (app) => (editor && app !== editor ? [app.home, editor.home] : [app.home]);
function drop(app, section, id) {
  for (const home of copies(app)) home[section] = home[section].filter((entry) => entry.id !== id);
}
export function changeDevice(app, { id }, change) {
  for (const home of copies(app)) Object.assign(home.devices.find((d) => d.id === id) || {}, structuredClone(change));
}

// Adds to the data. When the list is being edited, its copy gets the same, or saving it would delete them.
export function addEntries(app, added) {
  for (const [section, entries] of Object.entries(added)) {
    app.home[section].push(...entries);
    if (editor && app !== editor) editor.home[section].push(...structuredClone(entries));
  }
}

const signature = (entry) => JSON.stringify(Object.keys(entry).sort().map((key) => [key, entry[key]]));
const nameOf = (entry) => entry.label || tr("bez nazwy");

// What differs between the saved data and the copy being edited.
function differences(app) {
  return SECTIONS.map(([section, title]) => {
    const before = new Map(app.home[section].map((entry) => [entry.id, entry]));
    const after = editor.home[section];
    const kept = new Set(after.map((entry) => entry.id));
    return {
      section,
      title,
      added: after.filter((entry) => !before.has(entry.id)),
      removed: app.home[section].filter((entry) => !kept.has(entry.id)),
      changed: after.filter((entry) => before.has(entry.id) && signature(entry) !== signature(before.get(entry.id))),
    };
  }).filter((d) => d.added.length || d.removed.length || d.changed.length);
}

const describe = (difference) => [[tr("dodane"), difference.added], [tr("usunięte"), difference.removed],
  [tr("zmienione"), difference.changed]]
  .filter(([, list]) => list.length)
  .map(([word, list]) => `${word}: ${list.map(nameOf).join(", ")}`);

function pendingText(app) {
  const all = differences(app);
  if (!all.length) return tr("Tryb edycji, bez zmian.");
  const count = (key) => all.reduce((sum, d) => sum + d[key].length, 0);
  return tr`Niezapisane: dodane ${count("added")}, usunięte ${count("removed")}, zmienione ${count("changed")}.`;
}

function startEditing(app) {
  const copy = Object.fromEntries(SECTIONS.map(([section]) => [section, structuredClone(app.home[section])]));
  editor = {
    catalog: app.catalog,
    home: {
      ...copy,
      settings: app.home.settings,
      // Scripts stay live, so "is it used?" is always answered from the current ones.
      get scripts() { return app.home.scripts; },
    },
    status: null,
    changed() { if (this.status) this.status.textContent = pendingText(app); },
    hasChanges: () => differences(app).length > 0,
    render: app.render,
  };
  app.render();
}

function stopEditing(app) {
  editor = null;
  ticked.clear();
  app.render();
}

function cancelEditing(app) {
  if (!differences(app).length) return stopEditing(app);
  return confirmDialog(tr("Porzucić zmiany?"), tr("Niezapisane zmiany w urządzeniach, pomieszczeniach i zmiennych przepadną."),
    tr("Porzuć zmiany"), () => stopEditing(app));
}

function problemsOnSave(app, all) {
  const messages = [];
  if (editor.home.devices.some((d) => !d.label.trim())) messages.push(tr("Każde urządzenie potrzebuje etykiety."));
  // A script may have started using something after it was deleted here.
  for (const difference of all) {
    for (const entry of difference.removed) {
      const users = usedIn(app, entry.id);
      if (users.length) messages.push(tr`„${nameOf(entry)}” jest używane w skryptach: ${users.join(", ")}.`);
    }
  }
  return messages;
}

function saveEditing(app) {
  const all = differences(app);
  if (!all.length) return stopEditing(app);
  const messages = problemsOnSave(app, all);
  if (messages.length) {
    return dialog(tr("Nie można zapisać"), el("div", {}, problemList(messages)),
      [{ label: tr("Wróć do edycji"), primary: true, run: () => true }]);
  }
  const summary = el("div", { class: "scroll" }, all.map((difference) => el("div", {},
    el("h3", {}, difference.title), describe(difference).map((line) => el("p", {}, line)))));
  return dialog(tr("Zapisać zmiany?"), summary, [
    { label: tr("Wróć do edycji"), run: () => true },
    {
      label: tr("Zapisz zmiany"),
      primary: true,
      run: () => {
        for (const [section] of SECTIONS) app.home[section] = editor.home[section];
        app.changed();
        stopEditing(app);
      },
    },
  ]);
}

function readOnly(app) {
  const { places, variables } = app.home;
  const types = app.catalog.deviceTypes;
  const table = (rows) => el("table", {}, el("tbody", {}, rows));
  const cells = (...values) => el("tr", {}, values.map((value) => el("td", {}, value)));

  const deviceCells = (device) => {
    const spec = types[device.type];
    const where = [["address", device.address], ["number", device.number]]
      .filter(([key]) => spec[key]).map(([key, value]) => `${spec[key].toLowerCase()} ${value}`).join(", ");
    const travel = device.type === "roller" && device.travelUp && device.travelDown
      ? tr`góra ${device.travelUp} s, dół ${device.travelDown} s` : "";
    return cells(nameOf(device), typeName(spec), where, device.zone || travel,
      device.floor === undefined ? "" : tr`piętro ${device.floor}`);
  };

  return [
    el("div", { class: "columns" },
      el("section", { class: "card" }, el("h2", {}, tr("Pomieszczenia")), places.length
        ? table(places.map((p) => cells(nameOf(p), tr`piętro ${p.levelId}`, tr`pokój ${p.roomId}`)))
        : el("p", { class: "empty" }, tr("Brak. Kliknij „Edytuj”, żeby dodać."))),
      el("section", { class: "card" }, el("h2", {}, tr("Zmienne")), variables.length
        ? table(variables.map((v) => cells(nameOf(v), tr`numer ${v.slot}`, v.persistent ? tr("trwała") : tr("do restartu"))))
        : el("p", { class: "empty" }, tr("Brak.")))),
    el("section", { class: "card wide" }, el("h2", {}, tr("Urządzenia")),
      deviceList(app, 5, deviceCells, tr("Brak. Kliknij „Edytuj”, żeby dodać."))),
  ];
}

function editable(app) {
  const list = el("div", {}, deviceTable(app));
  redrawDevices = () => list.replaceChildren(deviceTable(app));
  return [
    el("div", { class: "columns" }, placesPanel(app), variablesPanel(app)),
    el("section", { class: "card wide" },
      el("div", { class: "card-head" },
        el("h2", {}, tr("Urządzenia")),
        el("button", { class: "button primary", onclick: () => importDialog(app) },
          tr("Wklej z konfiguratora")),
        el("button", { class: "button", onclick: () => addDialog(app) },
          tr("Dodaj urządzenie"))),
      list),
  ];
}

export function renderDevices(root, app) {
  if (!editor) {
    root.replaceChildren(el("div", { class: "mode-bar" },
      el("span", {}, tr("Podgląd. Nic tu nie zmienisz przypadkiem.")),
      el("button", { class: "button primary", onclick: () => startEditing(app) }, tr("Edytuj"))), ...readOnly(app));
    return;
  }
  editor.status = el("span", {}, pendingText(app));
  root.replaceChildren(el("div", { class: "mode-bar editing" },
    editor.status,
    el("button", { class: "button", onclick: () => cancelEditing(app) }, tr("Anuluj")),
    el("button", { class: "button primary", onclick: () => saveEditing(app) }, tr("Zapisz zmiany"))),
  ...editable(editor));
}

window.addEventListener("beforeunload", (event) => {
  if (editor?.hasChanges()) event.preventDefault();
});
