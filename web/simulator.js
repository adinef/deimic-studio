// The "what would happen" panel under the editor.
import { allSpecs } from "./blocks.js";
import { walk } from "./devices.js";
import { el, selectBox } from "./ui.js";

const WEATHER = [["temp", "temp. °C", 25], ["raining", "deszcz 0/1", 0], ["wind", "wiatr m/s", 2],
  ["cloud", "chmury %", 30], ["humidity", "wilgotność %", 50], ["temp_min", "min °C", 15],
  ["temp_max", "maks °C", 27], ["wind_dir", "kierunek °", 180], ["pressure", "ciśnienie", 1013]];

const STATES = {
  output: [[0, "wyłączone"], [1, "włączone"]],
  roller: [[1, "zatrzymana"], [4, "na górze"], [5, "na dole"], [2, "jedzie w górę"], [3, "jedzie w dół"], [0, "nieznane"]],
  input: [[0, "brak sygnału"], [1, "krótkie kliknięcie"], [2, "długie kliknięcie"]],
};

const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

export function createSimulator(getApp, hide) {
  const settings = {
    date: today(), time: "10:00", sunrise: "06:30", sunset: "18:30",
    weather: Object.fromEntries(WEATHER.map(([key, , value]) => [key, value])),
    states: {}, rooms: {},
  };
  let memory = { globals: {}, files: {} };
  let script = null;
  let result = null;

  const inputs = el("div", { class: "sim-inputs" });
  const timeline = el("ol", { class: "timeline" });
  const run = el("button", { class: "button primary", onclick: () => simulate() }, "Uruchom");
  const node = el("section", { class: "simulator" },
    el("div", { class: "sim-head" },
      el("h3", {}, "Symulator"),
      run,
      el("button", {
        class: "button quiet",
        onclick: () => { memory.globals = {}; note("Restart systemu: zmienne nietrwałe wyzerowane"); },
      }, "Restart systemu"),
      el("button", {
        class: "button quiet",
        onclick: () => { memory = { globals: {}, files: {} }; note("Wszystkie zmienne wyzerowane"); },
      }, "Wyczyść pamięć"),
      el("button", { class: "button quiet sim-hide", title: "Schowaj symulator", onclick: hide }, "Ukryj ▾")),
    inputs, timeline);

  function note(text, kind = "quiet") {
    timeline.replaceChildren(el("li", { class: kind }, text));
  }

  const field = (label, control) => el("label", { class: "sim-field" }, el("small", {}, label), control);
  const bind = (target, key, type, placeholder = "") => el("input", {
    type, value: String(target[key] ?? ""), placeholder,
    oninput: (e) => { target[key] = e.target.value; },
  });

  // Inputs only for what the current script reads.
  function renderInputs() {
    const app = getApp();
    const read = new Set();
    const rooms = new Set();
    walk(script.tiles, (tile) => {
      const spec = allSpecs(app).find((t) => t.kind === tile.kind);
      if (spec?.category !== "condition") {
        if (["output_toggle", "output_blink", "dimmer_toggle", "dimmer_step", "roller_vent"].includes(tile.kind)) {
          read.add(tile.params.device);
        }
        if (tile.kind === "roller_position") for (const id of tile.params.devices) read.add(id);
        return;
      }
      for (const item of spec.fields) {
        if (item.type === "device") read.add(tile.params[item.name]);
        if (item.type === "devices") for (const id of tile.params[item.name]) read.add(id);
      }
      if (tile.kind === "room_temperature") rooms.add(tile.params.place);
    });
    const code = result?.code || "";

    const rows = [
      field("data", bind(settings, "date", "date")),
      field("godzina", bind(settings, "time", "time")),
      field("wschód", bind(settings, "sunrise", "time")),
      field("zachód", bind(settings, "sunset", "time")),
    ];
    for (const [key, label] of WEATHER) {
      const call = { raining: "get_weather_raining", wind: "get_weather_wind_speed", temp: "get_weather_temp()" }[key]
        || `get_weather_${key}`;
      if (code.includes(call)) rows.push(field(label, bind(settings.weather, key, "number", "brak danych")));
    }
    for (const device of app.home.devices.filter((d) => read.has(d.id))) {
      const list = STATES[device.type];
      if (list) {
        settings.states[device.id] ??= list[0][0];
        rows.push(field(device.label || "bez nazwy",
          selectBox(list, settings.states[device.id], (v) => { settings.states[device.id] = v; })));
      } else {
        settings.states[device.id] ??= device.type === "heating" ? 21 : 0;
        rows.push(field(device.type === "heating" ? `${device.label} °C` : device.label || "bez nazwy",
          bind(settings.states, device.id, "number")));
      }
    }
    for (const place of app.home.places.filter((p) => rooms.has(p.id))) {
      const key = `${place.levelId},${place.roomId}`;
      settings.rooms[key] ??= 21;
      rows.push(field(`${place.label} °C`, bind(settings.rooms, key, "number", "brak danych")));
    }
    inputs.replaceChildren(...rows);
  }

  function simulate() {
    const app = getApp();
    if (!result || result.problems.some((p) => p.level === "error")) {
      note("Najpierw popraw błędy w kafelkach.", "bad");
      return;
    }
    if (!settings.date || !settings.time || !settings.sunrise || !settings.sunset) {
      note("Uzupełnij datę i godziny.", "bad");
      return;
    }
    const states = {};
    for (const [id, value] of Object.entries(settings.states)) {
      if (value !== "") states[id] = Number(value);
    }
    const worker = new Worker("sim-worker.js");
    const stop = () => { clearTimeout(timer); worker.terminate(); run.disabled = false; };
    const timer = setTimeout(() => { stop(); note("Przerwano po 2 s. Sprawdź, czy pętla się kończy.", "bad"); }, 2000);
    worker.onerror = (event) => { stop(); note(`Błąd symulatora: ${event.message}`, "bad"); };
    worker.onmessage = ({ data }) => {
      stop();
      memory = { globals: data.globals, files: data.files };
      const lines = data.events.map((e) => el("li", {}, el("time", {}, e.time), e.text));
      if (data.error) lines.push(el("li", { class: "bad" }, `Błąd w skrypcie: ${data.error}`));
      else if (!lines.length) lines.push(el("li", { class: "quiet" }, "Nic się nie wydarzyło przy tych ustawieniach."));
      timeline.replaceChildren(...lines);
    };
    run.disabled = true;
    worker.postMessage({ code: result.code, env: { ...settings, states, devices: app.home.devices, ...memory } });
  }

  return {
    node,
    update(current, generated) {
      const switched = script?.id !== current.id;
      const changedCode = result?.code !== generated.code;
      script = current;
      result = generated;
      if (switched) note("Ustaw warunki i kliknij Uruchom.");
      else if (changedCode) note("Skrypt się zmienił. Uruchom ponownie.");
      // Do not rebuild the inputs while the user is typing in them.
      if (!inputs.contains(document.activeElement)) renderInputs();
    },
  };
}
