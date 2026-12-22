// Labels for devices, rooms and variables, plus the import from the configurator.
import * as api from "./api.js";
import { confirmDialog, dialog, el, newId, selectBox } from "./ui.js";

export function walk(tiles, visit) {
  for (const tile of tiles || []) {
    visit(tile);
    for (const key of ["conditions", "then", "else"]) walk(tile[key], visit);
  }
}

// Names of scripts that refer to the given id in any tile field.
function usedIn(app, id) {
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

function remove(app, section, entry, after) {
  const users = usedIn(app, entry.id);
  if (users.length) {
    dialog("Nie można usunąć", el("p", {}, `„${entry.label}” jest używane w skryptach: ${users.join(", ")}.`),
      [{ label: "Rozumiem", primary: true, run: () => true }]);
    return;
  }
  confirmDialog("Usunąć?", `„${entry.label || "bez nazwy"}” zniknie z listy.`, "Usuń", () => {
    app.home[section] = app.home[section].filter((item) => item !== entry);
    after?.();
    app.changed();
    app.render();
  });
}

const textInput = (app, entry, key, placeholder) => el("input", {
  type: "text",
  value: entry[key] ?? "",
  placeholder,
  oninput: (event) => { entry[key] = event.target.value; app.changed(); },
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

const removeButton = (action) => el("button", { class: "button quiet", onclick: action }, "Usuń");

function deviceRow(app, device) {
  const types = app.catalog.deviceTypes;
  const spec = types[device.type];
  const assigned = app.home.places.some((p) => p.id === device.placeId);
  const places = [...(assigned ? [] : [["", "przypisz pomieszczenie"]]), ...roomOptions(app)];

  let extra = null;
  if (device.type === "modbus") {
    extra = selectBox(app.catalog.registerTypes, device.registerType,
      (value) => { device.registerType = value; app.changed(); });
  } else if (device.type === "sonos") {
    extra = textInput(app, device, "zone", "nazwa strefy w Sonos");
  }

  return el("tr", {},
    el("td", {}, textInput(app, device, "label", "np. Lampa w salonie")),
    el("td", {}, selectBox(Object.entries(types).map(([key, value]) => [key, value.label]), device.type,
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
    el("td", {}, selectBox(places, assigned ? device.placeId : "", (value) => {
      device.placeId = value;
      app.changed();
      app.render();
    }, { class: assigned ? "" : "invalid" })),
    el("td", {}, removeButton(() => remove(app, "devices", device))));
}

function deviceTable(app) {
  const groups = [...app.home.places, { id: "", label: "Do przypisania" }];
  const known = new Set(app.home.places.map((p) => p.id));
  const rows = [];
  for (const place of groups) {
    const inside = app.home.devices.filter((d) => (known.has(d.placeId) ? d.placeId : "") === place.id);
    if (!inside.length) continue;
    rows.push(el("tr", { class: "group" }, el("th", { colspan: "7" }, place.label || "bez nazwy")));
    rows.push(...inside.map((device) => deviceRow(app, device)));
  }
  return rows.length
    ? el("table", {}, el("tbody", {}, rows))
    : el("p", { class: "empty" }, app.home.places.length
      ? "Nie ma jeszcze urządzeń. Kliknij w konfiguratorze kilka urządzeń i wklej tutaj powstały kod."
      : "Zacznij od pomieszczenia. Każde urządzenie musi być do któregoś przypisane.");
}

const roomOptions = (app) => app.home.places.map((p) => [p.id, p.label || "bez nazwy"]);

const problemList = (messages) => messages.map((m) => el("p", { class: "problem" }, m));

function addDialog(app) {
  const draft = { label: "", type: "output", address: 0, number: 0, placeId: app.home.places[0].id };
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
      text("label", "Etykieta", "np. Lampa w salonie"),
      el("label", {}, "Pomieszczenie", selectBox(roomOptions(app), draft.placeId, (v) => { draft.placeId = v; })),
      el("label", {}, "Typ", selectBox(Object.entries(app.catalog.deviceTypes).map(([k, v]) => [k, v.label]),
        draft.type, (type) => { draft.type = type; draw(); })),
      spec.address ? number("address", spec.address) : null,
      spec.number ? number("number", spec.number) : null,
      draft.type === "modbus" ? el("label", {}, "Rodzaj rejestru",
        selectBox(app.catalog.registerTypes, draft.registerType, (v) => { draft.registerType = v; })) : null,
      draft.type === "sonos" ? text("zone", "Nazwa strefy w Sonos", "") : null,
    ].filter(Boolean));
  }
  draw();

  dialog("Dodaj urządzenie", el("div", {}, fields, errors), [
    { label: "Anuluj", run: () => true },
    {
      label: "Dodaj urządzenie",
      primary: true,
      run: () => {
        const spec = app.catalog.deviceTypes[draft.type];
        const wrong = [];
        if (!draft.label.trim()) wrong.push("Wpisz etykietę");
        for (const key of ["address", "number"]) {
          if (!spec[key]) draft[key] = 0;
          else if (!Number.isInteger(draft[key]) || draft[key] < 0) wrong.push(`${spec[key]}: podaj liczbę od 0`);
        }
        if (draft.type === "sonos" && !draft.zone?.trim()) wrong.push("Wpisz nazwę strefy");
        if (wrong.length) {
          errors.replaceChildren(...problemList(wrong));
          return false;
        }
        const device = { id: newId("d"), ...draft };
        if (device.type !== "modbus") delete device.registerType;
        if (device.type !== "sonos") delete device.zone;
        app.home.devices.push(device);
        app.changed();
        app.render();
        return true;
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
      el("input", { type: "text", placeholder: "etykieta", oninput: (e) => { draft.label = e.target.value; } }),
      selectBox(roomOptions(app), draft.placeId, (v) => { draft.placeId = v; }));
  });
  dialog("Nazwij urządzenia", el("div", {}, el("div", { class: "scroll" }, rows), errors), [
    { label: "Anuluj", run: () => true },
    {
      label: "Dodaj urządzenia",
      primary: true,
      run: () => {
        if (drafts.some((d) => !d.label.trim())) {
          errors.replaceChildren(...problemList(["Każde urządzenie potrzebuje etykiety"]));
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
  let room = app.home.places[0].id;
  const area = el("textarea", { class: "code-input", rows: "8", placeholder: "set_output_on(41, 16);\nset_roller_down(11, 1);" });
  const note = el("p", { class: "hint" }, "W następnym kroku nadasz etykiety.");
  const body = el("div", { class: "form" }, area,
    el("label", {}, "Pomieszczenie", selectBox(roomOptions(app), room, (v) => { room = v; })), note);
  dialog("Wklej z konfiguratora", body, [
    { label: "Anuluj", run: () => true },
    {
      label: "Dalej",
      primary: true,
      run: async () => {
        const { devices } = await api.importDevices(area.value, app.home.devices);
        if (!devices.length) {
          note.textContent = "Nie znalazłem tu nowych urządzeń. Kod powinien zawierać wywołania typu set_output_on(41, 16).";
          return false;
        }
        labelDialog(app, devices, room);
        return false;
      },
    },
  ]);
}

function removeRoom(app, place) {
  const inside = app.home.devices.filter((d) => d.placeId === place.id).length;
  if (!inside) return remove(app, "places", place);
  return dialog("Nie można usunąć",
    el("p", {}, `W „${place.label || "bez nazwy"}” są urządzenia (${inside}). Najpierw przenieś je albo usuń.`),
    [{ label: "Rozumiem", primary: true, run: () => true }]);
}

function placesPanel(app) {
  return el("section", { class: "card" },
    el("h2", {}, "Pomieszczenia"),
    el("p", { class: "hint" }, "ID piętra i pokoju są widoczne po prawej stronie konfiguratora. Potrzebne tylko dla grup i temperatury pokoju."),
    app.home.places.map((place) => el("div", { class: "row" },
      textInput(app, place, "label", "np. Salon"),
      el("small", {}, "piętro"), numberInput(app, place, "levelId", 31),
      el("small", {}, "pokój"), numberInput(app, place, "roomId", 31),
      removeButton(() => removeRoom(app, place)))),
    el("button", {
      class: "button",
      onclick: () => {
        app.home.places.push({ id: newId("p"), label: "", levelId: 1, roomId: 1 });
        app.changed();
        app.render();
      },
    }, "Dodaj pomieszczenie"));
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
    el("h2", {}, "Zmienne"),
    el("p", { class: "hint" }, "Numer musi być wolny w istniejących skryptach. Trwała zmienna przeżywa restart systemu."),
    app.home.variables.map((variable) => el("div", { class: "row" },
      textInput(app, variable, "label", "np. Tryb urlop"),
      el("small", {}, "numer"), numberInput(app, variable, "slot"),
      el("label", { class: "check" }, el("input", {
        type: "checkbox",
        checked: variable.persistent,
        onchange: (event) => { variable.persistent = event.target.checked; app.changed(); },
      }), "trwała"),
      removeButton(() => remove(app, "variables", variable)))),
    el("button", {
      class: "button",
      onclick: () => {
        app.home.variables.push({ id: newId("v"), label: "", slot: nextSlot(app.home, 1), persistent: true });
        app.changed();
        app.render();
      },
    }, "Dodaj zmienną"));
}

// ---- read-only view, editing on a copy, saving after a summary

const SECTIONS = [["devices", "Urządzenia"], ["places", "Pomieszczenia"], ["variables", "Zmienne"]];

let editor = null; // the edited copy; null means read-only

const signature = (entry) => JSON.stringify(Object.keys(entry).sort().map((key) => [key, entry[key]]));
const nameOf = (entry) => entry.label || "bez nazwy";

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

const describe = (difference) => [["dodane", difference.added], ["usunięte", difference.removed],
  ["zmienione", difference.changed]]
  .filter(([, list]) => list.length)
  .map(([word, list]) => `${word}: ${list.map(nameOf).join(", ")}`);

function pendingText(app) {
  const all = differences(app);
  if (!all.length) return "Tryb edycji, bez zmian.";
  const count = (key) => all.reduce((sum, d) => sum + d[key].length, 0);
  return `Niezapisane: dodane ${count("added")}, usunięte ${count("removed")}, zmienione ${count("changed")}.`;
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
  app.render();
}

function cancelEditing(app) {
  if (!differences(app).length) return stopEditing(app);
  return confirmDialog("Porzucić zmiany?", "Niezapisane zmiany w urządzeniach, pomieszczeniach i zmiennych przepadną.",
    "Porzuć zmiany", () => stopEditing(app));
}

function problemsOnSave(app, all) {
  const messages = [];
  const rooms = new Set(editor.home.places.map((p) => p.id));
  if (editor.home.devices.some((d) => !d.label.trim())) messages.push("Każde urządzenie potrzebuje etykiety.");
  const homeless = editor.home.devices.filter((d) => !rooms.has(d.placeId));
  if (homeless.length) messages.push(`Przypisz pomieszczenie: ${homeless.map(nameOf).join(", ")}.`);
  // A script may have started using something after it was deleted here.
  for (const difference of all) {
    for (const entry of difference.removed) {
      const users = usedIn(app, entry.id);
      if (users.length) messages.push(`„${nameOf(entry)}” jest używane w skryptach: ${users.join(", ")}.`);
    }
  }
  return messages;
}

function saveEditing(app) {
  const all = differences(app);
  if (!all.length) return stopEditing(app);
  const messages = problemsOnSave(app, all);
  if (messages.length) {
    return dialog("Nie można zapisać", el("div", {}, problemList(messages)),
      [{ label: "Wróć do edycji", primary: true, run: () => true }]);
  }
  const summary = el("div", { class: "scroll" }, all.map((difference) => el("div", {},
    el("h3", {}, difference.title), describe(difference).map((line) => el("p", {}, line)))));
  return dialog("Zapisać zmiany?", summary, [
    { label: "Wróć do edycji", run: () => true },
    {
      label: "Zapisz zmiany",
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
  const { places, devices, variables } = app.home;
  const types = app.catalog.deviceTypes;
  const known = new Set(places.map((p) => p.id));
  const table = (rows) => el("table", {}, el("tbody", {}, rows));
  const cells = (...values) => el("tr", {}, values.map((value) => el("td", {}, value)));

  const deviceRows = [...places, { id: "", label: "Do przypisania" }].flatMap((place) => {
    const inside = devices.filter((d) => (known.has(d.placeId) ? d.placeId : "") === place.id);
    if (!inside.length) return [];
    return [el("tr", { class: "group" }, el("th", { colspan: "4" }, nameOf(place))), ...inside.map((device) => {
      const spec = types[device.type];
      const where = [["address", device.address], ["number", device.number]]
        .filter(([key]) => spec[key]).map(([key, value]) => `${spec[key].toLowerCase()} ${value}`).join(", ");
      return cells(nameOf(device), spec.label, where, device.zone || "");
    })];
  });

  return [
    el("div", { class: "columns" },
      el("section", { class: "card" }, el("h2", {}, "Pomieszczenia"), places.length
        ? table(places.map((p) => cells(nameOf(p), `piętro ${p.levelId}`, `pokój ${p.roomId}`)))
        : el("p", { class: "empty" }, "Brak. Kliknij „Edytuj”, żeby dodać.")),
      el("section", { class: "card" }, el("h2", {}, "Zmienne"), variables.length
        ? table(variables.map((v) => cells(nameOf(v), `numer ${v.slot}`, v.persistent ? "trwała" : "do restartu")))
        : el("p", { class: "empty" }, "Brak."))),
    el("section", { class: "card wide" }, el("h2", {}, "Urządzenia"), deviceRows.length
      ? table(deviceRows)
      : el("p", { class: "empty" }, "Brak. Kliknij „Edytuj”, żeby dodać.")),
  ];
}

function editable(app) {
  const noRooms = app.home.places.length === 0;
  const why = noRooms ? "Najpierw dodaj pomieszczenie" : null;
  return [
    el("div", { class: "columns" }, placesPanel(app), variablesPanel(app)),
    el("section", { class: "card wide" },
      el("div", { class: "card-head" },
        el("h2", {}, "Urządzenia"),
        noRooms ? el("small", {}, why) : null,
        el("button", { class: "button primary", disabled: noRooms, title: why, onclick: () => importDialog(app) },
          "Wklej z konfiguratora"),
        el("button", { class: "button", disabled: noRooms, title: why, onclick: () => addDialog(app) },
          "Dodaj urządzenie")),
      deviceTable(app)),
  ];
}

export function renderDevices(root, app) {
  if (!editor) {
    root.replaceChildren(el("div", { class: "mode-bar" },
      el("span", {}, "Podgląd. Nic tu nie zmienisz przypadkiem."),
      el("button", { class: "button primary", onclick: () => startEditing(app) }, "Edytuj")), ...readOnly(app));
    return;
  }
  editor.status = el("span", {}, pendingText(app));
  root.replaceChildren(el("div", { class: "mode-bar editing" },
    editor.status,
    el("button", { class: "button", onclick: () => cancelEditing(app) }, "Anuluj"),
    el("button", { class: "button primary", onclick: () => saveEditing(app) }, "Zapisz zmiany")),
  ...editable(editor));
}

window.addEventListener("beforeunload", (event) => {
  if (editor?.hasChanges()) event.preventDefault();
});
