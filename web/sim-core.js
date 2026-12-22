// Stand-ins for the Deimic functions. Classic script: used by the worker and by the tests.
// Nothing here talks to the network or to real devices.
(function (global) {
  "use strict";

  function runScript(code, env) {
    const events = [];
    const globals = { ...(env.globals || {}) };
    const files = { ...(env.files || {}) };
    const states = {};
    const [year, month, day] = env.date.split("-").map(Number);
    const [hour, minute] = env.time.split(":").map(Number);
    const start = Date.UTC(year, month - 1, day, hour, minute);
    let elapsed = 0; // milliseconds of virtual time

    const now = () => new Date(start + elapsed);
    const clockHours = (text) => { const [h, m] = text.split(":").map(Number); return h + m / 60; };

    const devices = env.devices || [];
    for (const device of devices) states[device.id] = (env.states || {})[device.id];

    function find(types, address, number) {
      return devices.find((d) => types.includes(d.type)
        && (address === null || d.address === address) && (number === null || d.number === number));
    }

    function log(text) {
      if (events.length >= 500) throw new Error("Ponad 500 zdarzeń, przerywam");
      events.push({ time: now().toISOString().slice(11, 19), text });
    }

    const nameOf = (device, fallback) => (device && device.label) || fallback;

    // A setter: updates the simulated state and records what happened.
    function act(types, address, number, value, description) {
      const device = find(types, address, number);
      if (device && value !== undefined) states[device.id] = value;
      log(`${nameOf(device, `nieznane urządzenie (${address}, ${number})`)}: ${description}`);
    }

    function read(types, address, number, fallback) {
      const device = find(types, address, number);
      if (!device) return -1;
      return states[device.id] === undefined ? fallback : states[device.id];
    }

    const weather = (key) => () => {
      const value = (env.weather || {})[key];
      return value === undefined || value === null || value === "" ? -100 : Number(value);
    };

    const rollers = { up: [4, "w górę"], down: [5, "w dół"], stop: [1, "stop"] };
    // A roller takes its travel time to reach an end; opening is in percent, unknown until an end is reached.
    const moves = {};
    const openings = {};
    for (const device of devices) {
      if (states[device.id] === 4) openings[device.id] = 100;
      if (states[device.id] === 5) openings[device.id] = 0;
    }
    function settle(device) {
      const move = device && moves[device.id];
      if (!move) return;
      const up = move.direction === "up";
      const share = ((elapsed - move.at) / 1000 / ((up ? device.travelUp : device.travelDown) || 20)) * 100;
      const from = openings[device.id];
      move.at = elapsed;
      move.share += share;
      if (from !== undefined) openings[device.id] = Math.min(100, Math.max(0, from + (up ? share : -share)));
      if (move.share >= 100 || openings[device.id] === (up ? 100 : 0)) {
        openings[device.id] = up ? 100 : 0;
        states[device.id] = up ? 4 : 5;
        delete moves[device.id];
      }
    }
    const roller = (direction) => (a, n) => {
      const device = find(["roller"], a, n);
      settle(device);
      let text = rollers[direction][1];
      if (device && direction === "stop") {
        if (moves[device.id]) states[device.id] = 1;
        delete moves[device.id];
        if (openings[device.id] !== undefined) text += `, otwarta w ok. ${Math.round(openings[device.id])} %`;
      } else if (device && states[device.id] !== rollers[direction][0]) {
        moves[device.id] = { direction, at: elapsed, share: 0 };
        states[device.id] = direction === "up" ? 2 : 3;
        settle(device);
      }
      act(["roller"], a, n, undefined, text);
    };
    const rollerOrStop = (direction) => (a, n) => {
      const device = find(["roller"], a, n);
      settle(device);
      roller(device && moves[device.id] ? "stop" : direction)(a, n);
    };
    const groupRollers = (direction) => (groups, levels, rooms, subgroup) =>
      log(`Grupa rolet (${groups}), piętra ${levels}, pokoje ${rooms}, strony ${subgroup}: ${rollers[direction][1]}`);

    const api = {
      sleep: (s) => { elapsed += s * 1000; },
      msleep: (ms) => { elapsed += ms; },
      get_serial: () => "SYMULATOR",
      get_input: (a, n) => read(["input"], a, n, 0),
      get_output: (a, n) => read(["output"], a, n, 0),
      get_dimmer: (a, n) => read(["dimmer", "rgb"], a, n, 0),
      get_roller: (a, n) => { settle(find(["roller"], a, n)); return read(["roller"], a, n, 0); },
      get_recuperator: (a, n) => read(["recuperator"], a, n, 0),
      get_heat: (a, n) => read(["heating"], a, n, 0),
      get_water: (a, n) => read(["watering"], a, n, 0),
      get_counter_value: (a, n) => read(["counter"], a, n, 0),
      get_modbus_register: (d, r) => [read(["modbus"], d, r, 0)],
      get_temperature: (a, n) => {
        const value = read(["heating"], a, n, 21);
        return value === -1 ? -100 : value;
      },
      get_temperature_room: (level, room) => {
        const value = (env.rooms || {})[`${level},${room}`];
        return value === undefined || value === "" ? -100 : Number(value);
      },

      set_output_on: (a, n) => act(["output"], a, n, 1, "włączone"),
      set_output_off: (a, n) => act(["output"], a, n, 0, "wyłączone"),
      set_output_toggle: (a, n) => {
        const on = read(["output"], a, n, 0) === 1 ? 0 : 1;
        act(["output"], a, n, on, on ? "włączone" : "wyłączone");
      },
      set_output_set: (a, n, off, on) => act(["output"], a, n, off ? undefined : 1,
        `${off ? `za ${off / 10} s ` : ""}włączone na ${on / 10} s`),
      set_dimmer_set: (a, n, v, t) => act(["dimmer", "rgb"], a, n, v, `${v} % w ${t / 100} s`),
      set_dimmer_settime: (a, n, v, t, hold) =>
        act(["dimmer", "rgb"], a, n, v, `${v} % w ${t / 100} s, zgaśnie po ${hold} s`),
      set_dimmer_toggle: (a, n, v, t) => {
        const next = read(["dimmer", "rgb"], a, n, 0) > 0 ? 0 : v;
        act(["dimmer", "rgb"], a, n, next, `${next} % w ${t / 100} s`);
      },
      set_dimmer_wavergb: (a, n) => act(["rgb"], a, n, undefined, "fala RGB start/stop"),
      set_dimmer_wave: (a, n) => act(["dimmer"], a, n, undefined, "fala start/stop"),
      set_dimmer_set3x: (a, r, tr, g, tg, b) => act(["rgb"], a, null, undefined, `kolor R ${r}, G ${g}, B ${b}`),
      set_roller_up: roller("up"),
      set_roller_down: roller("down"),
      set_roller_stop: roller("stop"),
      set_roller_upstop: rollerOrStop("up"),
      set_roller_downstop: rollerOrStop("down"),
      set_roller_step: (a, n) => act(["roller"], a, n, undefined, "kolejny krok"),
      set_roller_groupup: groupRollers("up"),
      set_roller_groupdown: groupRollers("down"),
      set_roller_groupstop: groupRollers("stop"),
      set_group: (groups, levels, rooms, subgroup, v) =>
        log(`Grupa świateł (${groups}), piętra ${levels}, pokoje ${rooms}: ${v} %`),
      set_recuperatorset: (a, n, v) => act(["recuperator"], a, n, v, `bieg ${v}`),
      set_recuperatorstop: (a, n) => act(["recuperator"], a, n, 0, "stop"),
      set_climaon: (a, n) => act(["climate"], a, n, 1, "włączona"),
      set_climaoff: (a, n) => act(["climate"], a, n, 0, "wyłączona"),
      set_heatprofile: (a, n, v) => act(["heating"], a, n, undefined, `profil ${["wyłączone", "eco", "komfort", "max"][v]}`),
      set_water_on: (a, n, minutes) => act(["watering"], a, n, 1, `podlewa ${minutes} min`),
      set_water_off: (a, n) => act(["watering"], a, n, 0, "podlewanie wyłączone"),
      set_water_block: (until) => log(`Podlewanie zablokowane na ${Math.round((until - api.get_time_t()) / 3600)} h`),

      set_global: (i, v) => { globals[i] = v; },
      get_global: (i) => globals[i] || 0,
      set_global_file: (i, v) => { files[i] = v; },
      get_global_file: (i) => files[i] || 0,
      printstr: (s) => log(`Konsola: ${s}`),
      printnum: (n) => log(`Konsola: ${n}`),
      printfloat: (n) => log(`Konsola: ${n}`),

      send_tcp: (host, port, data) => { log(`TCP do ${host}:${port}: ${JSON.stringify(data)}`); return data.length; },
      send_udp: (host, port, data) => log(`UDP do ${host}:${port}: ${JSON.stringify(data)}`),
      send_tcp_http_get: (address) => log(`HTTP GET ${address}`),
      receive_tcp: () => "",
      send_receive_tcp_time: (host, port, data) => { log(`TCP do ${host}:${port}: ${JSON.stringify(data)}`); return ""; },
      send_receive_tcp_http_get: (address) => { log(`HTTP GET ${address}`); return ""; },
      send_udp_time: (host, port, data) => { log(`UDP do ${host}:${port}: ${JSON.stringify(data)}`); return ""; },
      notification_send: (i) => log(`${nameOf(find(["notification"], null, i), `Powiadomienie ${i}`)}: wysłane`),
      notification_send_text: (i, title, text) =>
        log(`${nameOf(find(["notification"], null, i), `Powiadomienie ${i}`)}: „${title}” ${text}`),

      get_light: () => {
        const t = now().getUTCHours() + now().getUTCMinutes() / 60;
        return t >= clockHours(env.sunrise) && t < clockHours(env.sunset) ? 1 : 0;
      },
      get_time_t: () => Math.floor(now().getTime() / 1000),
      get_min: () => now().getUTCMinutes(),
      get_hr: () => now().getUTCHours(),
      get_wday: () => now().getUTCDay(),
      get_mday: () => now().getUTCDate(),
      get_yday: () => Math.floor((now().getTime() - Date.UTC(now().getUTCFullYear(), 0, 1)) / 86400000),
      get_year: () => now().getUTCFullYear(),
      get_time: () => now().getUTCHours() + now().getUTCMinutes() / 60,
      get_sunrise_time: () => clockHours(env.sunrise),
      get_sunset_time: () => clockHours(env.sunset),

      get_weather_temp: weather("temp"),
      get_weather_temp_min: weather("temp_min"),
      get_weather_temp_max: weather("temp_max"),
      get_weather_wind_speed: weather("wind"),
      get_weather_wind_dir: weather("wind_dir"),
      get_weather_raining: weather("raining"),
      get_weather_cloud: () => { const v = weather("cloud")(); return v === -100 ? v : v / 100; },
      get_weather_humidity: () => { const v = weather("humidity")(); return v === -100 ? v : v / 100; },
      get_weather_pressure: weather("pressure"),
      charToInt: (ch) => ch.charCodeAt(0),
    };

    // Deimic has a few functions that a browser's Math lacks, and PI/E are calls there.
    const math = {};
    for (const key of Object.getOwnPropertyNames(Math)) math[key] = Math[key];
    Object.assign(math, {
      PI: () => Math.PI,
      E: () => Math.E,
      sqr: (a) => a * a,
      range: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
      rand: () => Math.floor(Math.random() * 2147483647),
      randInt: (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1)),
      toDegrees: (a) => (a * 180) / Math.PI,
      toRadians: (a) => (a * Math.PI) / 180,
    });
    const integer = { parseInt: (s) => Math.trunc(Number(s)), valueOf: (s) => Math.trunc(Number(s)) };

    let error = null;
    try {
      const names = [...Object.keys(api), "Math", "Integer"];
      new Function(...names, code)(...Object.values(api), math, integer);
    } catch (problem) {
      error = String(problem.message || problem);
    }
    return { events, globals, files, states, error };
  }

  global.runScript = runScript;
})(typeof self === "undefined" ? globalThis : self);
