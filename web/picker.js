// Finding devices among many: shared matching, a list grouped by room and a searchable popup.
import { tr } from "./i18n.js";
import { dialog, el, selectBox } from "./ui.js";

export const NO_ROOM = "-";

export const roomOf = (home, device) => home.places.find((p) => p.id === device.placeId) || null;
export const deviceName = (device) => device.label || tr`bez nazwy (${device.address}, ${device.number})`;

// "Wyjście (światło, gniazdko)": the name alone says little to people new to Deimic.
export const typeName = (spec) => (spec.example ? `${spec.label} (${spec.example})` : spec.label);

export const plain = (text) => String(text).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l");

// Every word has to be found in the name, room, type or address ("41,16").
export function matches(app, device, { text = "", room = "", type = "" }) {
  const place = roomOf(app.home, device);
  if (room && (place ? place.id : NO_ROOM) !== room) return false;
  if (type && device.type !== type) return false;
  const hay = plain([device.label, place?.label || "", typeName(app.catalog.deviceTypes[device.type]),
    `${device.address},${device.number}`, device.zone || ""].join(" "));
  return plain(text).split(/\s+/).every((word) => hay.includes(word));
}

// [{ id, label, devices }] in the order of rooms, those without a room last, empty ones left out.
export function byRoom(home, devices) {
  const rooms = [...home.places.map((p) => ({ id: p.id, label: p.label || tr("bez nazwy") })),
    { id: NO_ROOM, label: tr("Bez pomieszczenia") }];
  return rooms.map((room) => ({
    ...room, devices: devices.filter((d) => (roomOf(home, d)?.id ?? NO_ROOM) === room.id),
  })).filter((room) => room.devices.length);
}

// The floor set for the device itself comes before the floor of its room; null when neither is known.
export const floorOf = (home, device) => device.floor ?? roomOf(home, device)?.levelId ?? null;

export const roomFilterOptions = (home) => [["", tr("wszystkie pomieszczenia")],
  ...home.places.map((p) => [p.id, p.label || tr("bez nazwy")]), [NO_ROOM, tr("bez pomieszczenia")]];

// onAdd: when given, the last item of the list adds a new device.
export function deviceSelect(app, devices, selected, placeholder, onPick, attributes, onAdd = null) {
  const rooms = byRoom(app.home, devices);
  const ids = ["", ...rooms.flatMap((room) => room.devices.map((d) => d.id))];
  const option = (d) => el("option", { value: d.id, selected: d.id === selected }, deviceName(d));
  return el("select", {
    ...attributes,
    onchange: (e) => {
      if (e.target.selectedIndex < ids.length) return onPick(ids[e.target.selectedIndex]);
      e.target.selectedIndex = Math.max(0, ids.indexOf(selected));
      return onAdd();
    },
  },
  el("option", { value: "" }, placeholder),
  rooms.map((room) => el("optgroup", { label: room.label }, room.devices.map(option))),
  onAdd ? el("option", { value: "+" }, tr("+ Dodaj urządzenie…")) : null);
}

// Popup with a search box and a room filter. Calls done with a list of ids;
// add, when given, gets the ids chosen so far and takes over to add a new device.
export function pickDevices(app, { devices, selected, multiple, done, add = null }) {
  const chosen = new Set(selected);
  const filter = { text: "", room: "" };
  const list = el("div", { class: "scroll pick-list" });
  const count = el("small", {});

  function draw() {
    const visible = devices.filter((d) => matches(app, d, filter));
    const shown = byRoom(app.home, visible);
    const row = (device) => el("label", { class: "pick-row" },
      el("input", {
        type: multiple ? "checkbox" : "radio", name: "picked", checked: chosen.has(device.id), value: device.id,
        onchange: (e) => {
          if (!multiple) chosen.clear();
          if (e.target.checked) chosen.add(device.id);
          else chosen.delete(device.id);
          tell();
        },
      }),
      el("span", {}, deviceName(device)),
      el("small", {}, typeName(app.catalog.deviceTypes[device.type])));
    list.replaceChildren(...(shown.length ? shown.map((room) => el("section", {},
      el("div", { class: "pick-room" }, el("h4", {}, room.label), multiple ? el("button", {
        class: "button quiet",
        onclick: () => {
          const all = room.devices.every((d) => chosen.has(d.id));
          for (const d of room.devices) { if (all) chosen.delete(d.id); else chosen.add(d.id); }
          draw();
        },
      }, tr("Zaznacz lub odznacz pokój")) : null),
      room.devices.map(row))) : [el("p", { class: "empty" }, tr("Nic nie pasuje do filtra."))]));
    tell();
  }
  function tell() {
    count.textContent = multiple ? tr`Wybrane: ${chosen.size}` : "";
  }

  const search = el("input", { type: "search", placeholder: tr("Szukaj po nazwie, pokoju, typie, adresie"),
    oninput: (e) => { filter.text = e.target.value; draw(); } });
  draw();
  dialog(multiple ? tr("Wybierz urządzenia") : tr("Wybierz urządzenie"), el("div", { class: "form" },
    el("div", { class: "filters" }, search,
      selectBox(roomFilterOptions(app.home), "", (room) => { filter.room = room; draw(); })), list, count), [
    ...(add ? [{ label: tr("+ Dodaj urządzenie"), run: () => { add([...chosen]); return false; } }] : []),
    { label: tr("Anuluj"), run: () => true },
    // In the order of the list, so the script does not depend on the order of clicking.
    { label: tr("Wybierz"), primary: true, run: () => { done(devices.filter((d) => chosen.has(d.id)).map((d) => d.id)); } },
  ]);
  search.focus();
}
