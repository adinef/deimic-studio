// Stand-ins for the Deimic functions. Classic script: used by the worker and by the tests.
// Nothing here talks to the network or to real devices.
(function (global) {
  "use strict";

  // As in i18n.js, which a classic script cannot import. The page sends the words along with the period.
  const tr = (text, ...values) => {
    const key = typeof text === "string" ? text : text.reduce((all, part, i) => `${all}{${i - 1}}${part}`);
    return (global.words?.[key] ?? key).replace(/\{(\d+)\}/g, (whole, i) => (i < values.length ? values[i] : whole));
  };

  // Everything the scripts can see: the clock, the devices and the memory. Time moves only through
  // advance(), which also finishes what the module does by itself: travel of rollers, timed outputs.
  // Numbers in env.weather, env.rooms and env.states may be [from, to]: they change over env.duration.
  // A third element, [{ at, value }] in order, holds changes made by hand: each lasts until the next one.
  function createWorld(env) {
    const events = [];
    const globals = { ...(env.globals || {}) };
    const files = { ...(env.files || {}) };
    const states = { ...(env.states || {}) };
    const heats = { ...(env.heats || {}) };
    const tracks = {}; // device id -> what it showed and since when, for drawing
    const pending = []; // future effects, the earliest first
    const versions = {}; // a new command for a device cancels its older effects
    const world = { events, globals, files, tracks, source: "", changed: () => {} };
    const [year, month, day] = env.date.split("-").map(Number);
    const [hour, minute] = env.time.split(":").map(Number);
    const start = Date.UTC(year, month - 1, day, hour, minute);
    let elapsed = 0; // milliseconds of virtual time

    const now = () => new Date(start + elapsed);
    const clockHours = (text) => { const [h, m] = text.split(":").map(Number); return h + m / 60; };
    const missing = (value) => value === undefined || value === null || value === "";
    function current(value) {
      if (!Array.isArray(value)) return value;
      const [from, to, changes = []] = value;
      const last = changes.findLast((change) => change.at <= elapsed);
      if (last) return last.value;
      if (missing(from) || missing(to)) return missing(from) ? to : from;
      const share = env.duration ? Math.min(1, elapsed / env.duration) : 0;
      return Math.round((Number(from) + (Number(to) - Number(from)) * share) * 10) / 10;
    }

    const devices = env.devices || [];

    function find(types, address, number) {
      return devices.find((d) => types.includes(d.type)
        && (address === null || d.address === address) && (number === null || d.number === number));
    }

    function log(text, bad = false, color = null) {
      if (events.length >= (env.eventLimit || 500)) throw new Error(tr`Ponad ${env.eventLimit || 500} zdarzeń, przerywam`);
      events.push({ time: now().toISOString().slice(11, 19), text, at: elapsed, source: world.source, ...(bad ? { bad } : {}), ...(color ? { color } : {}) });
    }

    const nameOf = (device, fallback) => (device && device.label) || fallback;

    // Over a period scripts repeat the same commands again and again; only what changes something is worth a line.
    const latest = {}; // what was last said about things whose state is not known
    function logNew(subject, text) {
      if (env.duration && latest[subject] === text) return;
      latest[subject] = text;
      log(text);
    }
    // The console and the network: silent when the previous run of the script said the same.
    const runs = {}; // script -> { before, now }: what its last two runs said
    world.startRun = () => { runs[world.source] = { before: runs[world.source]?.now || [], now: [] }; };
    function logSent(text) {
      const run = runs[world.source];
      if (run) run.now.push(text);
      if (!run || run.before[run.now.length - 1] !== text) log(text);
    }
    // changed: undefined when the state is not known, then a different text counts as a change.
    function say(device, address, number, text, color, changed) {
      const name = nameOf(device, tr`nieznane urządzenie (${address}, ${number})`);
      if (!device || changed === undefined) logNew(device ? device.id : name, `${name}: ${text}`);
      else if (changed || !env.duration) log(`${name}: ${text}`, false, color);
    }

    // ---- time

    function later(delay, device, run) {
      const version = versions[device.id];
      const at = elapsed + delay;
      let index = pending.length;
      while (index > 0 && pending[index - 1].at > at) index -= 1;
      pending.splice(index, 0, { at, run: () => { if (versions[device.id] === version) run(); } });
    }
    const supersede = (device) => { versions[device.id] = (versions[device.id] || 0) + 1; };

    world.elapsed = () => elapsed;
    world.nextEffect = () => (pending.length ? pending[0].at : Infinity);
    world.advance = (to) => {
      while (pending.length && pending[0].at <= to) {
        const effect = pending.shift();
        elapsed = effect.at;
        effect.run();
      }
      elapsed = Math.max(elapsed, to);
    };

    // ---- devices with a value

    function shown(id) {
      const last = tracks[id] && tracks[id][tracks[id].length - 1];
      if (!last) return Number(current(states[id])) || 0;
      const share = last.until > last.at ? Math.min(1, (elapsed - last.at) / (last.until - last.at)) : 1;
      return last.from + (last.to - last.from) * share;
    }
    const looks = (extra) => `${extra?.color || ""}/${Boolean(extra?.wave)}`;
    // Would the device stay as it is, or on its way to the same value?
    function same(device, value, extra) {
      const state = current(states[device.id]);
      if (missing(state) && device.type === "modbus") return false;
      return (Number(state) || 0) === Number(value) && looks(tracks[device.id]?.at(-1)) === looks(extra);
    }
    function record(id, to, fade = 0, extra = {}) {
      const last = tracks[id]?.at(-1);
      if (shown(id) === to && looks(last) === looks(extra) && (!last || (last.to === to && last.until <= elapsed))) return;
      const from = fade ? shown(id) : to;
      (tracks[id] ||= []).push({ at: elapsed, from, to, until: elapsed + fade, ...extra });
    }
    function put(device, value, fade, extra) {
      if (!extra?.wave) waves[device.id] = false; // any other command ends the wave
      const before = Number(current(states[device.id])) || 0;
      record(device.id, value, fade, extra);
      states[device.id] = value;
      if (before !== value) world.changed(device.id, before, value);
    }

    // A setter: updates the simulated state and records what happened. Without a value the caller
    // changes the state later; expected is then the value it will set.
    function act(types, address, number, value, description, fade = 0, extra = {}, expected = value) {
      const device = find(types, address, number);
      const changed = device && expected !== undefined ? !same(device, expected, extra) : undefined;
      if (device) supersede(device);
      if (device && value !== undefined) put(device, value, fade, extra);
      say(device, address, number, description, extra.color, changed);
      return device;
    }

    function read(types, address, number, fallback) {
      const device = find(types, address, number);
      if (!device) return -1;
      const value = current(states[device.id]);
      return missing(value) ? fallback : Number(value);
    }

    const waves = {};
    const wave = (types, name) => (a, n) => {
      const device = find(types, a, n);
      if (device) {
        supersede(device);
        waves[device.id] = !waves[device.id];
        put(device, waves[device.id] ? 100 : 0, 0, { wave: waves[device.id] });
      }
      say(device, a, n, device ? `${name} ${waves[device.id] ? "start" : "stop"}` : name, null, true);
    };

    // Nobody asked for it at that moment, so a period says why the light went out.
    function expire(device) {
      const changed = !same(device, 0);
      put(device, 0);
      if (env.duration) say(device, 0, 0, tr("wyłączone, minął czas"), null, changed);
    }

    // On for some time, then off without the script.
    function timed(device, value, delay, duration) {
      if (!device) return;
      const on = () => { put(device, value); later(duration, device, () => expire(device)); };
      if (delay) later(delay, device, on);
      else on();
    }

    function heat(device, on) {
      const before = heats[device.id] || 0;
      heats[device.id] = on;
      record(device.id, on);
      if (before !== on) world.changed(device.id, before, on);
    }

    const weather = (key) => () => {
      const value = current((env.weather || {})[key]);
      return missing(value) ? -100 : Number(value);
    };

    // ---- rollers: opening in percent, null until an end is reached for the first time

    const rollers = {};
    for (const device of devices) {
      if (device.type !== "roller") continue;
      const code = Number(states[device.id]) || 0;
      rollers[device.id] = { code, open: { 4: 100, 5: 0 }[code] ?? null, direction: null };
    }
    const directions = { up: tr("w górę"), down: tr("w dół"), stop: "stop" };

    // Both say whether anything changed.
    function drive(device, direction) {
      const roller = rollers[device.id];
      if (roller.direction === direction) return false;
      const stopped = halt(device);
      const up = direction === "up";
      const end = up ? 100 : 0;
      if (roller.open === end) return stopped;
      const share = roller.open === null ? 1 : Math.abs(end - roller.open) / 100;
      const travel = ((up ? device.travelUp : device.travelDown) || 20) * 1000 * share;
      Object.assign(roller, { direction, at: elapsed, until: elapsed + travel, from: roller.open });
      const from = roller.open ?? 100 - end;
      (tracks[device.id] ||= []).push({ at: elapsed, from, to: end, until: elapsed + travel });
      later(travel, device, () => { Object.assign(roller, { open: end, direction: null }); });
      return true;
    }
    function halt(device) {
      const roller = rollers[device.id];
      supersede(device);
      if (!roller.direction) return false;
      const share = (elapsed - roller.at) / (roller.until - roller.at);
      const end = roller.direction === "up" ? 100 : 0;
      if (roller.from !== null) roller.open = roller.from + (end - roller.from) * share;
      const seen = roller.open ?? (100 - end) + (2 * end - 100) * share;
      Object.assign(roller, { direction: null, code: 1 });
      (tracks[device.id] ||= []).push({ at: elapsed, from: seen, to: seen, until: elapsed });
      return true;
    }
    function rollerState(device) {
      const { direction, open, code } = rollers[device.id];
      if (direction) return direction === "up" ? 2 : 3;
      if (open === 100) return 4;
      return open === 0 ? 5 : code;
    }
    const roller = (direction) => (a, n) => {
      const device = find(["roller"], a, n);
      let text = directions[direction];
      let changed;
      if (device && direction === "stop") {
        changed = halt(device);
        if (rollers[device.id].open !== null) text += tr`, otwarta w ok. ${Math.round(rollers[device.id].open)} %`;
      } else if (device) changed = drive(device, direction);
      say(device, a, n, text, null, changed);
    };
    const rollerOrStop = (direction) => (a, n) => {
      const device = find(["roller"], a, n);
      roller(device && rollers[device.id].direction ? "stop" : direction)(a, n);
    };
    const steps = {};
    const rollerStep = (a, n) => {
      const device = find(["roller"], a, n);
      if (device && rollers[device.id].direction) return roller("stop")(a, n);
      const id = device ? device.id : "";
      steps[id] = steps[id] || (device && rollers[device.id].open === 100 ? "down" : "up");
      roller(steps[id])(a, n);
      steps[id] = steps[id] === "up" ? "down" : "up";
      return undefined;
    };

    // The data has no group of a device, so a group command reaches every such device in the given rooms.
    const ALL = 0xFFFFFFFE;
    function inRooms(types, levels, rooms) {
      if (!env.places) return [];
      return devices.filter((device) => {
        if (!types.includes(device.type)) return false;
        const place = env.places.find((p) => p.id === device.placeId);
        if (!place) return levels === ALL && rooms === ALL;
        return Boolean((levels >>> place.levelId) & (rooms >>> place.roomId) & 1);
      });
    }
    function sayGroup(changed, text) {
      if (!changed.length) logNew(text, text);
      else if (!env.duration || changed.includes(true)) log(text);
    }
    const groupRollers = (direction) => (groups, levels, rooms, subgroup) => {
      const reached = inRooms(["roller"], levels, rooms);
      const changed = reached.map((device) => (direction === "stop" ? halt(device) : drive(device, direction)));
      sayGroup(changed, tr`Grupa rolet (${groups}), piętra ${levels}, pokoje ${rooms}, strony ${subgroup}: ${directions[direction]}`);
    };

    // What a person does in the simulation: flips a switch, moves a roller.
    world.touch = (id, value) => {
      const device = devices.find((d) => d.id === id);
      if (!device) return;
      supersede(device);
      if (device.type === "heating") heat(device, value);
      else if (device.type !== "roller") put(device, value);
      else if (elapsed) drive(device, value ? "up" : "down");
      else {
        Object.assign(rollers[id], { open: value, direction: null });
        record(id, value);
      }
    };

    const api = {
      sleep: (s) => world.sleep(s * 1000),
      msleep: (ms) => world.sleep(ms),
      get_serial: () => "SYMULATOR",
      get_input: (a, n) => read(["input"], a, n, 0),
      get_output: (a, n) => read(["output"], a, n, 0),
      get_dimmer: (a, n) => read(["dimmer", "rgb"], a, n, 0),
      get_roller: (a, n) => { const device = find(["roller"], a, n); return device ? rollerState(device) : -1; },
      get_recuperator: (a, n) => read(["recuperator"], a, n, 0),
      get_heat: (a, n) => { const device = find(["heating"], a, n); return device ? Number(heats[device.id]) || 0 : -1; },
      get_water: (a, n) => read(["watering"], a, n, 0),
      get_counter_value: (a, n) => read(["counter"], a, n, 0),
      get_modbus_register: (d, r) => [read(["modbus"], d, r, 0)],
      get_temperature: (a, n) => {
        const value = read(["heating"], a, n, 21);
        return value === -1 ? -100 : value;
      },
      get_temperature_room: (level, room) => {
        const value = current((env.rooms || {})[`${level},${room}`]);
        return missing(value) ? -100 : Number(value);
      },

      set_output_on: (a, n) => act(["output"], a, n, 1, tr("włączone")),
      set_output_off: (a, n) => act(["output"], a, n, 0, tr("wyłączone")),
      set_output_toggle: (a, n) => {
        const on = read(["output"], a, n, 0) === 1 ? 0 : 1;
        act(["output"], a, n, on, on ? tr("włączone") : tr("wyłączone"));
      },
      set_output_set: (a, n, off, on) => timed(act(["output"], a, n, undefined,
        tr`${off ? tr`za ${off / 10} s ` : ""}włączone na ${on / 10} s`, 0, {}, 1), 1, off * 100, on * 100),
      set_dimmer_set: (a, n, v, t) => act(["dimmer", "rgb"], a, n, v, tr`${v} % w ${t / 100} s`, t * 10),
      set_dimmer_settime: (a, n, v, t, hold) => {
        const device = act(["dimmer", "rgb"], a, n, v, tr`${v} % w ${t / 100} s, zgaśnie po ${hold} s`, t * 10);
        if (device) later(t * 10 + hold * 1000, device, () => expire(device));
      },
      set_dimmer_toggle: (a, n, v, t) => {
        const next = read(["dimmer", "rgb"], a, n, 0) > 0 ? 0 : v;
        act(["dimmer", "rgb"], a, n, next, tr`${next} % w ${t / 100} s`, t * 10);
      },
      set_dimmer_wavergb: wave(["rgb"], tr("fala RGB")),
      set_dimmer_wave: wave(["dimmer"], tr("fala")),
      set_dimmer_set3x: (a, r, timeR, g, timeG, b) => act(["rgb"], a, null, Math.max(r, g, b),
        tr`kolor R ${r}, G ${g}, B ${b}`, Math.max(timeR, timeG) * 10, { color: [r, g, b] }),
      set_roller_up: roller("up"),
      set_roller_down: roller("down"),
      set_roller_stop: roller("stop"),
      set_roller_upstop: rollerOrStop("up"),
      set_roller_downstop: rollerOrStop("down"),
      set_roller_step: rollerStep,
      set_roller_groupup: groupRollers("up"),
      set_roller_groupdown: groupRollers("down"),
      set_roller_groupstop: groupRollers("stop"),
      set_group: (groups, levels, rooms, subgroup, v) => {
        const changed = inRooms(["output", "dimmer", "rgb"], levels, rooms).map((device) => {
          const value = device.type === "output" ? Number(v > 0) : v;
          const differs = !same(device, value);
          supersede(device);
          put(device, value);
          return differs;
        });
        sayGroup(changed, tr`Grupa świateł (${groups}), piętra ${levels}, pokoje ${rooms}: ${v} %`);
      },
      set_recuperatorset: (a, n, v) => act(["recuperator"], a, n, v, tr`bieg ${v}`),
      set_recuperatorstop: (a, n) => act(["recuperator"], a, n, 0, "stop"),
      set_climaon: (a, n) => act(["climate"], a, n, 1, tr("włączona")),
      set_climaoff: (a, n) => act(["climate"], a, n, 0, tr("wyłączona")),
      set_modbus_register: (a, n, type, v) => act(["modbus"], a, n, v, tr`zapis ${v}`),
      set_heatprofile: (a, n, v) => act(["heating"], a, n, undefined, tr`profil ${[tr("wyłączone"), "eco", tr("komfort"), "max"][v]}`),
      set_water_on: (a, n, minutes) => timed(act(["watering"], a, n, undefined, tr`podlewa ${minutes} min`, 0, {}, 1), 1, 0, minutes * 60000),
      set_water_off: (a, n) => act(["watering"], a, n, 0, tr("podlewanie wyłączone")),
      set_water_block: (until) => logNew("water", tr`Podlewanie zablokowane na ${Math.round((until - api.get_time_t()) / 3600)} h`),

      set_global: (i, v) => { globals[i] = v; },
      get_global: (i) => globals[i] || 0,
      set_global_file: (i, v) => { files[i] = v; },
      get_global_file: (i) => files[i] || 0,
      printstr: (s) => logSent(tr`Konsola: ${s}`),
      printnum: (n) => logSent(tr`Konsola: ${n}`),
      printfloat: (n) => logSent(tr`Konsola: ${n}`),

      send_tcp: (host, port, data) => { logSent(tr`TCP do ${host}:${port}: ${JSON.stringify(data)}`); return data.length; },
      send_udp: (host, port, data) => logSent(tr`UDP do ${host}:${port}: ${JSON.stringify(data)}`),
      send_tcp_http_get: (address) => logSent(`HTTP GET ${address}`),
      receive_tcp: () => "",
      send_receive_tcp_time: (host, port, data) => { logSent(tr`TCP do ${host}:${port}: ${JSON.stringify(data)}`); return ""; },
      send_receive_tcp_http_get: (address) => { logSent(`HTTP GET ${address}`); return ""; },
      send_udp_time: (host, port, data) => { logSent(tr`UDP do ${host}:${port}: ${JSON.stringify(data)}`); return ""; },
      notification_send: (i) => log(tr`${nameOf(find(["notification"], null, i), tr`Powiadomienie ${i}`)}: wysłane`),
      notification_send_text: (i, title, text) =>
        log(`${nameOf(find(["notification"], null, i), tr`Powiadomienie ${i}`)}: „${title}” ${text}`),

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

    world.scope = { ...api, Math: math, Integer: integer };
    world.log = log;
    return world;
  }

  // One run of one script; waiting just moves the clock. The tests check generated code with it.
  function runScript(code, env) {
    const world = createWorld(env);
    world.sleep = (ms) => world.advance(world.elapsed() + ms);
    let error = null;
    try {
      new Function(...Object.keys(world.scope), code)(...Object.values(world.scope));
    } catch (problem) {
      error = String(problem.message || problem);
    }
    return { events: world.events, globals: world.globals, files: world.files, error };
  }

  const Generator = Object.getPrototypeOf(function* () {}).constructor;
  const WAITS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|\/\*[\s\S]*?\*\/|\bm?sleep\s*\(/g;

  // Many scripts over a period. Each one gives way while it waits, so they overlap as on the module.
  // scripts: [{ id, name, code, trigger: { kind: every|daily|start|on|off, minutes, time, device } }]
  // touches: [{ at, device, value }] in milliseconds from the start
  function runPeriod({ scripts, touches = [], ...env }) {
    const world = createWorld({ eventLimit: 3000, ...env });
    const names = Object.keys(world.scope);
    const values = Object.values(world.scope);
    const tasks = [];
    let order = 0;
    let steps = 0;
    let error = null;
    world.sleep = (ms) => Math.max(0, Number(ms) || 0);
    const plan = (at, run) => tasks.push({ at, run, order: order += 1 });

    function fail(script, problem) {
      script.broken = true;
      world.log(tr`Błąd w skrypcie: ${problem.message || problem}`, true);
    }
    function resume(script, body) {
      if (script.broken) return;
      world.source = script.name;
      try {
        const { done, value } = body.next();
        if (!done) plan(world.elapsed() + value, () => resume(script, body));
      } catch (problem) {
        fail(script, problem);
      } finally {
        world.source = "";
      }
    }
    const launch = (script) => {
      if (script.broken) return;
      world.source = script.name;
      world.startRun();
      resume(script, script.body(...values));
    };

    const [hour, minute] = env.time.split(":").map(Number);
    for (const { at, device, value } of touches) plan(at, () => world.touch(device, value));
    for (const script of scripts) {
      world.source = script.name;
      try {
        script.body = new Generator(...names, script.code.replace(WAITS, (part) => (/^m?sleep/.test(part) ? `yield ${part}` : part)));
      } catch (problem) {
        fail(script, problem);
      }
      world.source = "";
      const { kind, minutes, time } = script.trigger;
      const repeat = (at, period) => plan(at, () => { launch(script); repeat(at + period, period); });
      if (kind === "start") plan(0, () => launch(script));
      if (kind === "every") repeat(0, Math.max(1, Number(minutes) || 1) * 60000);
      if (kind === "daily" && time) {
        const [h, m] = time.split(":").map(Number);
        repeat((((h - hour) * 60 + m - minute + 1440) % 1440) * 60000, 86400000);
      }
    }
    world.changed = (id, before, after) => {
      for (const script of scripts) {
        const { kind, device } = script.trigger;
        if (device === id && ((kind === "on" && !before && after) || (kind === "off" && before && !after))) {
          plan(world.elapsed(), () => launch(script));
        }
      }
    };

    try {
      while (tasks.length) {
        let next = 0;
        for (let i = 1; i < tasks.length; i += 1) {
          if (tasks[i].at < tasks[next].at || (tasks[i].at === tasks[next].at && tasks[i].order < tasks[next].order)) next = i;
        }
        const at = Math.min(tasks[next].at, world.nextEffect());
        if (at > env.duration) break;
        if ((steps += 1) > 300000) throw new Error(tr("Za dużo kroków, skróć przedział albo wydłuż przerwy w pętlach"));
        world.advance(at);
        // An effect may have started a script that comes first now.
        if (tasks[next].at === at) tasks.splice(next, 1)[0].run();
      }
      world.advance(env.duration);
    } catch (problem) {
      error = String(problem.message || problem);
    }
    return { events: world.events, tracks: world.tracks, error };
  }

  global.runPeriod = runPeriod;
  global.runScript = runScript;
})(typeof self === "undefined" ? globalThis : self);
