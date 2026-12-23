// The "Symulacja" tab: scripts run over a chosen period and the house shows what they do.
import * as api from "./api.js";
import { allSpecs } from "./blocks.js";
import { addDialog, addEntries, walk } from "./devices.js";
import { NO_ROOM, byRoom, deviceName, deviceSelect, floorOf } from "./picker.js";
import { prefs, savePrefs } from "./prefs.js";
import { dialog, el, newId, selectBox } from "./ui.js";

const WEATHER = [["temp", "temp. °C", 25], ["raining", "deszcz 0/1", 0], ["wind", "wiatr m/s", 2],
  ["cloud", "chmury %", 30], ["humidity", "wilgotność %", 50], ["temp_min", "min °C", 15],
  ["temp_max", "maks °C", 27], ["wind_dir", "kierunek °", 180], ["pressure", "ciśnienie", 1013]];

// The call that means the script reads this value.
const weatherCall = (key) => ({ raining: "get_weather_raining", wind: "get_weather_wind_speed", temp: "get_weather_temp()" }[key]
  || `get_weather_${key}`);

const TRIGGERS = [["every", "co ile minut"], ["daily", "codziennie o"], ["start", "raz, na początku"],
  ["on", "gdy włączy się"], ["off", "gdy wyłączy się"]];
const SPEEDS = [[1, "czas rzeczywisty"], [10, "10 s na sekundę"], [60, "1 min na sekundę"],
  [600, "10 min na sekundę"], [3600, "1 h na sekundę"]];
const TOUCHABLE = ["output", "dimmer", "rgb", "input", "roller", "heating", "watering", "climate"];
const MOONS = ["🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘"];
const LONGEST = 7 * 24 * 3600 * 1000;
const LOG_LINES = 400;

const pad = (n) => String(n).padStart(2, "0");
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const utc = (text) => Date.parse(`${text}:00Z`); // wall clock of the house, free of summer time jumps

const settings = {
  from: `${localDay()}T06:00`, to: `${localDay()}T23:00`, sunrise: "06:30", sunset: "18:30",
  weather: Object.fromEntries(WEATHER.map(([key, , value]) => [key, [value, value]])),
  rooms: {}, readings: {}, speed: 10, skip: true, onlyUsed: false,
};
let app = null;
let touches = []; // changes made by hand: { at, device, value }
let result = null;
let position = 0;
let playing = false;
let worker = null;
let timer = null;
let round = 0;
let nodes = {};
let house = null; // the 3D model, null while it loads or when the simple view is on
let houseShape = "";
let arranging = false; // the user is moving things around the house
let earlier = []; // layouts to go back to
let floor = null; // the one that is shown, null for all
let calmSince = 0; // when playing: the moment since which nothing has been happening
let tiles = []; // [{ device, paint, describe }]

// ---- how a script is started

function guess(script) {
  const note = script.runNote || "";
  const every = note.match(/co (\d+) ?min/i);
  const daily = note.match(/\bo (\d{1,2}):(\d\d)/);
  if (every) return { kind: "every", minutes: Number(every[1]) };
  if (/co godzin/i.test(note)) return { kind: "every", minutes: 60 };
  if (daily) return { kind: "daily", time: `${pad(daily[1])}:${daily[2]}` };
  return { kind: "start" };
}

function planOf(script) {
  prefs.simulation ??= {};
  return (prefs.simulation[script.id] ??= { off: false, minutes: 15, time: "20:00", device: "", ...guess(script) });
}

// ---- what a device shows at a moment

function segment(id, at) {
  const track = result?.tracks[id];
  if (!track || !track.length || track[0].at > at) return null;
  let low = 0;
  let high = track.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (track[middle].at <= at) low = middle; else high = middle - 1;
  }
  return low;
}

function look(device, at) {
  const track = result?.tracks[device.id];
  const index = segment(device.id, at);
  if (index === null) return { value: device.type === "roller" ? 100 : 0, moving: 0, color: null, wave: false };
  const now = track[index];
  const share = now.until > now.at ? Math.min(1, (at - now.at) / (now.until - now.at)) : 1;
  let color = null;
  for (let i = index; i >= 0 && !color; i -= 1) color = track[i].color || null;
  if (now.color && share < 1) {
    let before = null;
    for (let i = index - 1; i >= 0 && !before; i -= 1) before = track[i].color || null;
    if (!before || !now.from) before = [0, 0, 0];
    color = now.color.map((channel, i) => before[i] + (channel - before[i]) * share);
  }
  return {
    value: now.from + (now.to - now.from) * share,
    moving: share < 1 ? Math.sign(now.to - now.from) : 0,
    color, wave: Boolean(now.wave),
  };
}

const moving = (at) => Object.keys(result.tracks).some((id) => {
  const index = segment(id, at);
  return index !== null && result.tracks[id][index].until > at;
});

// ---- pictures

const PICTURES = {
  output: () => lamp((state) => (state.value ? [100, 84, 45] : null), (state) => (state.value ? "włączone" : "wyłączone")),
  dimmer: () => lamp((state) => (state.value > 0 ? [100, 84, 45] : null), (state) => `${Math.round(state.value)} %`),
  rgb: () => lamp((state) => (state.value > 0 || state.wave ? state.color || [100, 100, 100] : null),
    (state) => (state.wave ? "fala kolorów" : state.value > 0 ? hex(state.color || [100, 100, 100]) : "wyłączone")),
  roller() {
    const blind = el("div", { class: "blind" });
    const arrow = el("div", { class: "arrow" });
    return {
      node: el("div", { class: "picture window" }, blind, arrow),
      paint(state) {
        blind.style.height = `${100 - state.value}%`;
        arrow.textContent = { 1: "▲", 0: "", [-1]: "▼" }[state.moving];
        const open = Math.round(state.value);
        if (state.moving) return `jedzie w ${state.moving > 0 ? "górę" : "dół"}, ${open} %`;
        return open === 100 ? "otwarta" : open === 0 ? "zamknięta" : `otwarta w ${open} %`;
      },
    };
  },
  watering: () => symbol("water", "💧", (state) => (state.value ? "podlewa" : "wyłączone")),
  climate: () => symbol("spin", "❄", (state) => (state.value ? "włączona" : "wyłączona")),
  recuperator: () => symbol("spin", "✣", (state) => `bieg ${Math.round(state.value)}`),
  heating: () => symbol("heat", "♨", (state) => (state.value ? "grzeje" : "nie grzeje")),
  input: () => symbol("press", "◉", (state) => ["brak sygnału", "wciśnięty", "długo wciśnięty"][state.value] || ""),
};

const hex = (color) => `#${color.map((c) => pad(Math.round(c * 2.55).toString(16))).join("")}`;

function lamp(colorOf, text) {
  const bulb = el("div", { class: "bulb" });
  return {
    node: el("div", { class: "picture lamp" }, bulb),
    paint(state, device) {
      const color = colorOf(state);
      const power = device.type === "output" ? 1 : Math.min(1, (state.color && device.type === "rgb" ? Math.max(...state.color) : state.value) / 100);
      bulb.classList.toggle("wave", state.wave);
      // A coloured strip shows its real colour, a white lamp dims through transparency.
      const css = color ? color.map((c) => Math.round(c * 2.55)).join(",") : "";
      bulb.style.background = color ? `rgba(${css},${device.type === "rgb" ? 1 : 0.25 + 0.75 * power})` : "";
      bulb.style.boxShadow = color ? `0 0 ${Math.round(6 + 24 * power)}px ${Math.round(8 * power)}px rgba(${css},.75)` : "";
      return text(state);
    },
  };
}

function symbol(kind, sign, text) {
  const icon = el("span", {}, sign);
  return {
    node: el("div", { class: `picture sign ${kind}` }, icon),
    paint(state) {
      icon.classList.toggle("live", state.value > 0);
      return text(state);
    },
  };
}

// ---- the house

function usedDevices(scripts) {
  const used = new Set(Object.keys(result?.tracks || {}));
  for (const script of scripts) {
    used.add(planOf(script).device);
    walk(script.tiles, (tile) => {
      const spec = allSpecs(app).find((t) => t.kind === tile.kind);
      for (const field of spec?.fields || []) {
        if (field.type === "device") used.add(tile.params[field.name]);
        if (field.type === "devices") for (const id of tile.params[field.name]) used.add(id);
      }
    });
  }
  return app.home.devices.filter((d) => PICTURES[d.type] && (!settings.onlyUsed || arranging || used.has(d.id)));
}

const chosen = () => app.home.scripts.filter((script) => !planOf(script).off && script.tiles.length);

function touch(device) {
  const { value } = look(device, position);
  const next = { roller: value > 50 ? 0 : 100, dimmer: value > 0 ? 0 : 100, rgb: value > 0 ? 0 : 100 }[device.type]
    ?? (value > 0 ? 0 : 1);
  const at = Math.round(position);
  touches = [...touches.filter((t) => t.device !== device.id || t.at !== at), { at, device: device.id, value: next }]
    .sort((a, b) => a.at - b.at);
  simulate();
}

// [{ label, level, devices }]: a room whose devices are on two floors appears on both.
// Devices without any floor are on the lowest one.
function roomsOf(devices) {
  const known = devices.map((d) => floorOf(app.home, d)).filter((level) => level !== null);
  const lowest = known.length ? Math.min(...known) : 0;
  return byRoom(app.home, devices).flatMap((room) => {
    const level = (d) => floorOf(app.home, d) ?? lowest;
    return [...new Set(room.devices.map(level))].map((own) => ({
      key: `${room.id}@${own}`, label: room.label, level: own, devices: room.devices.filter((d) => level(d) === own) }));
  }).sort((a, b) => a.level - b.level);
}

// Every room, also an empty one and with the devices that are not shown, so that the house keeps its shape.
function wholeHouse(shown) {
  const visible = new Set(shown);
  const rooms = roomsOf(app.home.devices.filter((d) => PICTURES[d.type]));
  for (const place of app.home.places) {
    if (rooms.some((room) => room.key.startsWith(`${place.id}@`))) continue;
    rooms.push({ key: `${place.id}@${place.levelId}`, label: place.label || "bez nazwy", level: place.levelId, devices: [] });
  }
  const order = (room) => app.home.places.findIndex((p) => room.key.startsWith(`${p.id}@`)) >>> 0; // no room: last
  return rooms.filter((room) => !room.key.startsWith(`${NO_ROOM}@`) || room.devices.some((d) => visible.has(d)))
    .sort((a, b) => a.level - b.level || order(a) - order(b));
}

function drawFloors(levels) {
  if (!levels.includes(floor)) floor = null;
  nodes.floors.hidden = levels.length < 2;
  nodes.floors.replaceChildren(...[[null, "Wszystkie piętra"], ...levels.map((level) => [level, `Piętro ${level}`])]
    .map(([level, label]) => el("button", {
      class: `chip${level === floor ? " on" : ""}`, "aria-pressed": String(level === floor),
      onclick: () => { floor = level; drawHouse(); },
    }, label)));
}

function drawHouse() {
  const devices = usedDevices(chosen());
  const everything = wholeHouse(devices);
  drawFloors([...new Set(everything.map((room) => room.level))]);
  const standing = everything.filter((room) => floor === null || room.level === floor);
  const rooms = standing.map((room) => ({ ...room, devices: room.devices.filter((d) => devices.includes(d)) }))
    .filter((room) => room.devices.length);
  const many = !nodes.floors.hidden && floor === null;
  tiles = [];
  nodes.house.replaceChildren(...(rooms.length ? rooms.map((room) => el("section", { class: "room" },
    el("h3", {}, room.label, many ? el("small", {}, ` piętro ${room.level}`) : null), el("div", { class: "room-devices" }, room.devices.map((device) => {
      const picture = PICTURES[device.type]();
      const text = el("small", {});
      const describe = () => picture.paint(look(device, position), device);
      tiles.push({ device, describe, paint: () => { text.textContent = describe(); } });
      const can = TOUCHABLE.includes(device.type);
      return el("button", {
        class: "thing", disabled: !can, "data-device": device.id,
        title: can ? "Kliknij, aby przełączyć od tej chwili" : null, onclick: () => touch(device),
      }, picture.node, el("span", {}, deviceName(device)), text);
    }))))
    : [el("p", { class: "empty" }, "Nie ma tu jeszcze urządzeń. Dodasz je w widoku 3D przyciskiem „Urządź dom” albo w zakładce Urządzenia.")]));
  nodes.house.prepend(el("div", { class: "sky-strip" }, nodes.body));
  buildModel(standing, new Set(devices));
  paint();
}

// ---- the 3D model

const wants3d = () => prefs.simpleHouse !== true;

function buildModel(standing, visible) {
  if (!house) return;
  const rooms = standing.map((room) => ({
    ...room,
    outside: room.key.startsWith(`${NO_ROOM}@`) && room.devices.every((d) => d.type === "watering"),
    devices: room.devices.map((d) => ({ id: d.id, type: d.type, name: deviceName(d), touch: TOUCHABLE.includes(d.type), hidden: !visible.has(d) })),
  }));
  const { layout } = app.home.settings;
  const shape = JSON.stringify([rooms, layout]);
  if (shape === houseShape) return;
  houseShape = shape;
  house.build(rooms, layout, arranging);
}

// ---- arranging the house. The layout is a part of the data of the home, so it is exported with it.

function saveLayout(layout) {
  // what is gone from the house leaves the layout as well
  const known = [...app.home.devices.map((d) => d.id), ...app.home.places.map((p) => p.id), NO_ROOM];
  const alive = (entries) => Object.fromEntries(Object.entries(entries || {}).filter(([key]) => known.includes(key.split(/[@/]/)[0])));
  app.home.settings.layout = { rooms: alive(layout.rooms), items: alive(layout.items) };
  app.changed();
  drawHouse();
  nodes.undo.disabled = !earlier.length;
}

function arrangeHouse({ rooms = {}, items = {} }) {
  const layout = app.home.settings.layout || {};
  earlier.push(JSON.stringify(layout));
  saveLayout({ rooms: { ...layout.rooms, ...rooms }, items: { ...layout.items, ...items } });
}

function resetLayout() {
  earlier.push(JSON.stringify(app.home.settings.layout || {}));
  saveLayout({});
}

// Something from the catalogue was put down: ask what it is, then add it to the data.
function placeNew({ type, room, level, x, z, rooms }) {
  if (!type) return nameRoom(level, (place) => arrangeHouse({ rooms: { ...rooms, [`${place.id}@${place.levelId}`]: [x, z] } }));
  const placeId = room ? room.split("@")[0] : NO_ROOM;
  const place = app.home.places.find((p) => p.id === placeId);
  const preset = { placeId: place?.id ?? "" };
  if (level !== null && level !== place?.levelId) preset.floor = level;
  return addDialog(app, { types: [type], preset, done: (device) => {
    // The user could have chosen another room in the dialog; then it stands where it fits there.
    if ((device.placeId || NO_ROOM) === placeId || type === "watering") arrangeHouse({ items: { [device.id]: [x, z] } });
    else drawHouse();
    simulate();
  } });
}

function nameRoom(level, done) {
  const used = new Set(app.home.places.filter((p) => p.levelId === level).map((p) => p.roomId));
  const draft = { label: "", levelId: level, roomId: Array.from({ length: 32 }, (_, i) => i).find((i) => i && !used.has(i)) ?? 0 };
  const error = el("p", { class: "problem", hidden: true });
  const number = (key, caption) => el("label", {}, caption, el("input", { type: "number", min: "0", max: "31", value: String(draft[key]),
    oninput: (e) => { draft[key] = e.target.value === "" ? NaN : Number(e.target.value); } }));
  dialog("Nowe pomieszczenie", el("div", { class: "form" },
    el("label", {}, "Nazwa", el("input", { type: "text", placeholder: "np. Kuchnia", oninput: (e) => { draft.label = e.target.value; } })),
    el("p", { class: "hint" }, "Od nazwy zależą meble i podłoga. Oba ID są po prawej stronie konfiguratora."),
    number("levelId", "ID piętra"), number("roomId", "ID pokoju"), error), [
    { label: "Anuluj", run: () => true },
    { label: "Dodaj pomieszczenie", primary: true, run: () => {
      const wrong = !draft.label.trim() ? "Wpisz nazwę."
        : [draft.levelId, draft.roomId].some((id) => !Number.isInteger(id) || id < 0 || id > 31) ? "ID piętra i pokoju: podaj liczby od 0 do 31." : "";
      error.textContent = wrong;
      error.hidden = !wrong;
      if (wrong) return false;
      const place = { id: newId("p"), ...draft, label: draft.label.trim() };
      addEntries(app, { places: [place] });
      done(place);
      return true;
    } },
  ]);
}

const CATALOGUE = [
  ["Dom", "logic", [[null, "Pomieszczenie", "🚪"]]],
  ["Światła i wyjścia", "action", [["output", "Lampa (wyjście)", "💡"], ["dimmer", "Ściemniacz", "🔆"], ["rgb", "Taśma RGB", "🌈"]]],
  ["Okna", "action", [["roller", "Roleta", "🪟"]]],
  ["Klimat", "action", [["heating", "Ogrzewanie", "♨️"], ["climate", "Klimakonwektor", "❄️"], ["recuperator", "Rekuperator", "🌀"]]],
  ["Inne", "condition", [["input", "Przycisk (wejście)", "🔘"], ["watering", "Podlewanie", "💧"]]],
];

// Click a thing and then a place in the house, or drag it there with the mouse.
function catalogue() {
  const release = () => { for (const node of nodes.catalogue.querySelectorAll(".on")) node.classList.remove("on"); };
  const take = (type, node) => {
    const same = node.classList.contains("on");
    release();
    house?.arm(same ? null : type ? { type } : { room: true });
    if (!same) node.classList.add("on");
  };
  nodes.release = release;
  return CATALOGUE.map(([title, tone, things]) => el("section", { class: `category ${tone}` },
    el("h4", {}, title), things.map(([type, name, icon]) => el("button", {
      class: `stock ${tone}`, "data-type": type ?? "room",
      onclick: (e) => { if (!e.currentTarget.dragged) take(type, e.currentTarget); },
      onpointerdown: (e) => {
        const node = e.currentTarget;
        node.dragged = false;
        if (e.pointerType !== "mouse" || e.button) return;
        const start = [e.clientX, e.clientY];
        const move = (m) => {
          if (!node.dragged && Math.hypot(m.clientX - start[0], m.clientY - start[1]) > 6) {
            node.dragged = true;
            node.classList.remove("on");
            take(type, node);
          }
          if (node.dragged) house?.aim(m);
        };
        const up = (m) => {
          window.removeEventListener("pointermove", move);
          if (!node.dragged) return;
          if (!house?.drop(m)) house?.arm(null);
          release();
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up, { once: true });
      },
    }, el("span", { class: "icon" }, icon), name))));
}

function arrangeMode(on) {
  arranging = on;
  if (on) play(false);
  house?.edit(on);
  nodes.release?.();
  nodes.stage.parentElement.classList.toggle("arranging", on);
  nodes.catalogue.hidden = nodes.tools.hidden = !on;
  nodes.arrange.textContent = on ? "✓ Gotowe" : "🛠 Urządź dom";
  nodes.arrange.classList.toggle("primary", on);
  nodes.undo.disabled = !earlier.length;
  drawHouse();
}

async function chooseView() {
  const mine = nodes;
  const wanted = wants3d();
  nodes.model.hidden = !wanted;
  nodes.house.hidden = wanted;
  nodes.view.textContent = wanted ? "Widok prosty" : "Widok 3D";
  nodes.arrange.hidden = nodes.centre.hidden = !wanted;
  if (!wanted) {
    if (arranging) arrangeMode(false);
    house?.dispose();
    house = null;
    return;
  }
  nodes.model.replaceChildren(el("p", { class: "empty" }, "Wczytuję model domu…"));
  try {
    const { createHouse } = await import("./house3d.js"); // large, so only for those who look at it
    if (mine !== nodes || !nodes.model.isConnected || !wants3d()) return;
    house?.dispose();
    houseShape = "";
    house = createHouse(nodes.model, { 
      onTouch: (id) => touch(app.home.devices.find((d) => d.id === id)),
      onArrange: arrangeHouse,
      onPlace: (thing) => { nodes.release(); placeNew(thing); },
    });
    if (new URLSearchParams(location.search).has("stats")) window.houseStats = house.stats; // for measuring
    drawHouse();
  } catch (error) {
    if (mine !== nodes) return;
    console.warn(error);
    house = null;
    nodes.model.hidden = true;
    nodes.house.hidden = false;
    nodes.view.hidden = nodes.arrange.hidden = nodes.centre.hidden = true;
    nodes.viewNote.hidden = false;
  }
}

// Where the sun or the moon is: { day, night }, each from 0 to 1 or null.
function heavens(hour) {
  const [rise, set] = [settings.sunrise, settings.sunset].map((text) => {
    const [h, m] = text.split(":").map(Number);
    return h + m / 60;
  });
  if (!(set > rise)) return { day: null, night: 0.5 };
  if (hour >= rise && hour < set) return { day: (hour - rise) / (set - rise), night: null };
  return { day: null, night: ((hour - set + 24) % 24) / (24 - (set - rise)) };
}

const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
const MONTH = 29.530588 * 86400000;
const moonPhase = (time) => Math.round(((((time - NEW_MOON) / MONTH) % 1 + 1) % 1) * 60) / 60;

function weatherNow(key) {
  const [from, to] = settings.weather[key].map((value) => Number(value) || 0);
  return from + (to - from) * Math.min(1, position / Math.max(1, span()));
}

const span = () => utc(settings.to) - utc(settings.from);
const clock = (at) => {
  const text = new Date(utc(settings.from) + at).toISOString();
  return `${span() > 86400000 ? `${text.slice(8, 10)}.${text.slice(5, 7)} ` : ""}${text.slice(11, 19)}`;
};

function paint() {
  if (!Number.isFinite(span())) return; // a date that is being typed
  nodes.clock.textContent = clock(position);
  nodes.slider.value = String(position);
  const hour = Number(new Date(utc(settings.from) + position).toISOString().slice(11, 13))
    + new Date(utc(settings.from) + position).getUTCMinutes() / 60;
  const sky = heavens(hour);
  const phase = moonPhase(utc(settings.from) + position);
  if (house) {
    house.show({
      devices: new Map(tiles.map(({ device, describe }) => [device.id, { ...look(device, position), text: describe() }])),
      // things are arranged by daylight, whatever the hour
      sky: arranging ? { day: 0.4, night: null, phase, at: position, clouds: 20, rain: false }
        : { ...sky, phase, at: position, clouds: weatherNow("cloud"), rain: weatherNow("raining") >= 0.5 },
    }, playing);
  }
  // The simple view is kept up to date even when hidden: it steps in when 3D does not work.
  for (const tile of tiles) tile.paint();
  nodes.house.classList.toggle("night", sky.day === null);
  const share = sky.day ?? sky.night;
  nodes.body.textContent = sky.day === null ? MOONS[Math.round(phase * 8) % 8] : "☀️";
  nodes.body.style.left = `${4 + 92 * share}%`;
  nodes.body.style.bottom = `${64 * Math.sin(Math.PI * share)}%`;
  let current = null;
  for (const line of nodes.log.children) {
    const future = Number(line.dataset.at) > position;
    line.classList.toggle("future", future);
    if (!future) current = line;
  }
  if (playing && current) { // moves the list only, never the whole page
    const list = nodes.log.getBoundingClientRect();
    const line = current.getBoundingClientRect();
    if (line.bottom > list.bottom) nodes.log.scrollTop += line.bottom - list.bottom;
    else if (line.top < list.top) nodes.log.scrollTop += line.top - list.top;
  }
}

// ---- playing

function nextMoment(at) {
  let next = Infinity;
  for (const event of result.events) if (event.at > at) { next = event.at; break; }
  for (const track of Object.values(result.tracks)) for (const s of track) if (s.at > at) { next = Math.min(next, s.at); break; }
  return next;
}

// How many times faster than the clock the simulation goes now. When nothing happens it speeds up
// smoothly and slows down before the next change, so everything on the way can still be seen.
const RAMP = 600; // milliseconds; the smaller, the more sudden
function pace(next) {
  if (!settings.skip || moving(position)) {
    calmSince = position;
    return settings.speed;
  }
  const fastest = Math.max(3600, span() / 60000); // an hour in a second, a whole week in about a minute
  return settings.speed + Math.min(fastest, Math.max(0, Math.min(position - calmSince, next - position)) / RAMP);
}

function play(on) {
  playing = on && Boolean(result);
  nodes.play.textContent = playing ? "❚❚ Pauza" : "▶ Odtwórz";
  nodes.clock.classList.remove("fast");
  if (!playing) return;
  if (position >= span()) position = 0;
  calmSince = position;
  let last = performance.now();
  const mine = nodes;
  const step = (time) => {
    if (!playing || mine !== nodes || !nodes.house.isConnected) return;
    const next = nextMoment(position);
    const speed = pace(next);
    nodes.clock.classList.toggle("fast", speed > settings.speed * 2);
    position = Math.min(span(), next, position + Math.min(100, Math.max(0, time - last)) * speed);
    last = time;
    if (position === next) calmSince = position;
    paint();
    if (position >= span()) play(false);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function seek(at) {
  play(false);
  position = Math.max(0, Math.min(span(), at));
  paint();
}

// ---- calculating

function note(text) {
  nodes.message.textContent = text;
  nodes.message.hidden = !text;
}

function simulate() {
  clearTimeout(timer);
  timer = setTimeout(calculate, 250);
}

async function calculate() {
  const mine = (round += 1);
  const duration = span();
  if (!(duration > 0)) return note("Koniec przedziału musi być po początku.");
  if (duration > LONGEST) return note("Przedział może mieć najwyżej 7 dni.");
  if (!settings.sunrise || !settings.sunset) return note("Uzupełnij wschód i zachód słońca.");
  const scripts = [];
  const skipped = [];
  try {
    await Promise.all(chosen().map(async (script) => {
      const { variants, problems } = await api.generate(script, app.home);
      if (problems.some((p) => p.level === "error")) skipped.push(script.name);
      else scripts.push({ id: script.id, name: script.name, code: variants.plain.code, trigger: planOf(script) });
    }));
  } catch (error) {
    return mine === round ? note(`Nie udało się przygotować skryptów: ${error.message}`) : undefined;
  }
  if (mine !== round) return undefined;
  const place = new Map(app.home.scripts.map((script, index) => [script.id, index]));
  scripts.sort((a, b) => place.get(a.id) - place.get(b.id));
  drawConditions(scripts);

  worker?.terminate();
  const own = new Worker("sim-worker.js");
  worker = own;
  const limit = setTimeout(() => { own.terminate(); note("Przerwano po 5 s. Skróć przedział albo sprawdź pętle."); }, 5000);
  own.onerror = (event) => { clearTimeout(limit); note(`Błąd symulatora: ${event.message}`); };
  own.onmessage = ({ data }) => {
    clearTimeout(limit);
    own.terminate();
    if (mine !== round || !nodes.house.isConnected) return;
    result = data;
    position = Math.min(position, duration);
    nodes.slider.max = String(duration);
    note([skipped.length ? `Pominięte, bo mają błędy w kafelkach: ${skipped.join(", ")}.` : "",
      data.error ? `${data.error}. Dalsza część nie jest policzona.` : ""].filter(Boolean).join(" "));
    drawTouches();
    drawLog(duration);
    drawHouse();
  };
  const [date, time] = settings.from.split("T");
  own.postMessage({ period: {
    scripts, touches: touches.filter((t) => t.at <= duration), date, time, duration,
    sunrise: settings.sunrise, sunset: settings.sunset, weather: settings.weather, rooms: settings.rooms,
    states: { ...Object.fromEntries(app.home.devices.filter((d) => d.type === "roller").map((d) => [d.id, 4])), ...settings.readings },
    devices: app.home.devices, places: app.home.places,
  } });
  return undefined;
}

function drawLog(duration) {
  const { events } = result;
  nodes.log.replaceChildren(...events.slice(0, LOG_LINES).map((event) => el("li", {
    class: event.bad ? "bad" : "", "data-at": String(event.at), title: "Pokaż tę chwilę", onclick: () => seek(event.at),
  }, el("time", {}, clock(event.at)),
  event.color ? el("i", { class: "swatch", style: `background:${hex(event.color)}` }) : null,
  event.text, event.source ? el("small", {}, ` ${event.source}`) : null)));
  nodes.count.textContent = events.length > LOG_LINES ? `Zdarzenia: ${events.length}, pokazane pierwsze ${LOG_LINES}`
    : events.length ? `Zdarzenia: ${events.length}` : "Nic się nie zmieniło w tym przedziale.";
  const marks = [...new Set(events.map((e) => Math.round((e.at / duration) * 400) / 4))];
  nodes.marks.replaceChildren(...marks.map((left) => el("i", { style: `left:${left}%` })));
}

function drawTouches() {
  nodes.touches.replaceChildren(...touches.map((entry) => {
    const device = app.home.devices.find((d) => d.id === entry.device);
    return el("button", {
      class: "chip", title: "Usuń tę zmianę",
      onclick: () => { touches = touches.filter((t) => t !== entry); simulate(); },
    }, `${clock(entry.at)} ${device ? deviceName(device) : "?"} → ${entry.value} ✕`);
  }));
}

// ---- settings on the left

const input = (type, value, set, extra = {}) => el("input", { type, value: String(value ?? ""), ...extra,
  oninput: (e) => { set(e.target.value); simulate(); } });
const labelled = (label, ...controls) => el("label", { class: "sim-line" }, el("span", {}, label), ...controls);

function scriptRow(script) {
  const plan = planOf(script);
  const row = el("div", { class: "sim-script" });
  const update = () => { savePrefs(); draw(); simulate(); };
  function draw() {
    const param = {
      every: () => input("number", plan.minutes, (v) => { plan.minutes = Math.max(1, Number(v) || 1); savePrefs(); }, { min: "1" }),
      daily: () => input("time", plan.time, (v) => { plan.time = v; savePrefs(); }),
      start: () => null,
    }[plan.kind] || (() => deviceSelect(app, app.home.devices.filter((d) => TOUCHABLE.includes(d.type) && d.type !== "roller"),
      plan.device, "wybierz urządzenie", (id) => { plan.device = id; update(); }, {}));
    row.replaceChildren(...[
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: !plan.off && script.tiles.length > 0,
        disabled: !script.tiles.length, onchange: (e) => { plan.off = !e.target.checked; update(); } }),
      script.name || "bez nazwy", script.tiles.length ? null : el("small", {}, " (pusty)")),
      !plan.off && script.tiles.length ? el("div", { class: "sim-trigger" },
        selectBox(TRIGGERS, plan.kind, (kind) => { plan.kind = kind; update(); }), param()) : null,
    ].filter(Boolean));
  }
  draw();
  return row;
}

// From and to, only for what the scripts read. The value changes evenly over the period.
function drawConditions(scripts) {
  if (nodes.conditions.contains(document.activeElement)) return;
  const code = scripts.map((script) => script.code).join("\n");
  const range = (label, target, key, start) => {
    target[key] ??= [start, start];
    const end = (index) => input("number", target[key][index], (v) => { target[key][index] = v === "" ? "" : Number(v); }, { step: "any" });
    return labelled(label, end(0), "→", end(1));
  };
  const rows = WEATHER.filter(([key]) => code.includes(weatherCall(key)))
    .map(([key, label, start]) => range(label, settings.weather, key, start));
  const read = new Set();
  const rooms = new Set();
  for (const script of chosen()) {
    walk(script.tiles, (tile) => {
      if (["temperature", "counter", "modbus"].includes(tile.kind)) read.add(tile.params.device);
      if (tile.kind === "room_temperature") rooms.add(tile.params.place);
    });
  }
  for (const device of app.home.devices.filter((d) => read.has(d.id))) {
    rows.push(range(device.type === "heating" ? `${deviceName(device)}, °C` : deviceName(device), settings.readings, device.id,
      device.type === "heating" ? 21 : 0));
  }
  for (const room of app.home.places.filter((p) => rooms.has(p.id))) {
    rows.push(range(`${room.label}, °C`, settings.rooms, `${room.levelId},${room.roomId}`, 21));
  }
  nodes.conditions.replaceChildren(...(rows.length ? [el("h3", {}, "Odczyty, od → do"), ...rows] : []));
}

export function renderSimulation(root, application) {
  app = application;
  playing = false;
  result = null;
  round += 1;
  const known = new Set(app.home.devices.map((d) => d.id));
  touches = touches.filter((t) => known.has(t.device));
  nodes = {
    house: el("div", { class: "house" }), model: el("div", { class: "model" }),
    floors: el("div", { class: "chips floors", role: "group", "aria-label": "Piętra" }), body: el("span", { class: "heaven" }),
    view: el("button", { class: "button", onclick: () => {
      prefs.simpleHouse = wants3d();
      savePrefs();
      chooseView().then(drawHouse);
    } }),
    arrange: el("button", { class: "button keep", onclick: () => arrangeMode(!arranging) }, "🛠 Urządź dom"),
    centre: el("button", { class: "button keep", onclick: () => house?.reset() }, "Wyśrodkuj"),
    catalogue: el("aside", { class: "sim-catalogue", hidden: true }),
    undo: el("button", { class: "button", onclick: () => { if (earlier.length) saveLayout(JSON.parse(earlier.pop())); } }, "Cofnij ruch"),
    tools: el("div", { class: "sim-tools", hidden: true }),
    viewNote: el("small", { hidden: true }, "Ta przeglądarka nie pokaże 3D"),
    log: el("ol", { class: "timeline" }), clock: el("output", { class: "sim-clock" }),
    message: el("p", { class: "problem", hidden: true }), conditions: el("div", {}), touches: el("div", { class: "chips" }),
    marks: el("div", { class: "marks" }), count: el("small", {}),
    play: el("button", { class: "button primary", onclick: () => play(!playing) }, "▶ Odtwórz"),
    slider: el("input", { type: "range", min: "0", max: String(Math.max(1, span() || 1)), step: "100", value: "0",
      "aria-label": "Chwila", oninput: (e) => seek(Number(e.target.value)) }),
  };
  const period = (key) => input("datetime-local", settings[key], (v) => { settings[key] = v; });
  arranging = false;
  earlier = [];
  nodes.catalogue.append(...catalogue());
  nodes.tools.append(nodes.undo, el("button", { class: "button", onclick: () => resetLayout() }, "Układ automatyczny"),
    el("small", {}, "Przeciągaj pokoje, urządzenia i meble. Nową rzecz wybierz z katalogu i wskaż jej miejsce."));
  root.classList.remove("arranging");
  root.replaceChildren(
    nodes.catalogue,
    el("aside", { class: "sim-settings" },
      el("h3", {}, "Przedział"),
      labelled("od", period("from")), labelled("do", period("to")),
      labelled("wschód", input("time", settings.sunrise, (v) => { settings.sunrise = v; })),
      labelled("zachód", input("time", settings.sunset, (v) => { settings.sunset = v; })),
      el("h3", {}, "Skrypty i kiedy się uruchamiają"),
      app.home.scripts.length ? app.home.scripts.map(scriptRow) : el("p", { class: "empty" }, "Nie ma jeszcze skryptów."),
      nodes.conditions,
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: settings.onlyUsed,
        onchange: (e) => { settings.onlyUsed = e.target.checked; drawHouse(); } }), "tylko urządzenia ze skryptów"),
      el("p", { class: "hint" }, "Kliknij urządzenie w domu, aby je przełączyć od wybranej chwili, np. wcisnąć przycisk. Model obracasz myszą "
        + "(na telefonie dwoma palcami), a kółkiem przybliżasz. "
        + "Polecenia dla grup ruszają tu wszystkie światła albo rolety w podanych pokojach, bo studio nie zna grup urządzeń.")),
    nodes.stage = el("div", { class: "sim-stage" },
      el("div", { class: "sim-player" }, nodes.play,
        el("button", { class: "button", title: "Resetuj: wróć do początku", "aria-label": "Resetuj", onclick: () => {
          position = 0; // when it is playing, it goes on from there
          calmSince = 0;
          nodes.log.scrollTop = 0;
          paint();
        } }, "⏮", el("span", { class: "wide" }, " Resetuj")),
        el("button", { class: "button", title: "Następne zdarzenie", onclick: () => {
          if (!result) return;
          const next = nextMoment(position);
          if (next !== Infinity) seek(next);
        } }, "⏭"),
        nodes.clock, el("div", { class: "sim-slider" }, nodes.slider, nodes.marks),
        selectBox(SPEEDS, settings.speed, (speed) => { settings.speed = speed; }),
        el("label", { class: "check" }, el("input", { type: "checkbox", checked: settings.skip,
          onchange: (e) => { settings.skip = e.target.checked; } }), "przyspieszaj, gdy nic się nie dzieje"), nodes.arrange, nodes.view, nodes.centre, nodes.viewNote),
      nodes.message, nodes.touches, nodes.tools, nodes.floors, nodes.model, nodes.house),
    el("aside", { class: "sim-log" }, el("div", { class: "sim-log-head" }, el("h3", {}, "Co się dzieje"), nodes.count), nodes.log));
  house = null;
  chooseView();
  drawHouse();
  calculate();
}

// The model is fetched while nothing else happens, so that the first look at the house does not wait.
if (wants3d() && !navigator.connection?.saveData) {
  window.addEventListener("load", () => (window.requestIdleCallback || setTimeout)(() => import("./house3d.js").catch(() => {})));
}
