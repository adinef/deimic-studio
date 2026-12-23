"""The public version: the server keeps nothing, the browser keeps everything."""
import gzip
import html
import http.client
import json
import re
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

from test_core import ROOT, sample_home
from test_simulator import EDGE

from studio.server import HostedHandler, create_hosted_server

# Runs in the page: the real api.js against the real server and the real localStorage.
BROWSER_TEST = """
<!doctype html><meta charset="utf-8"><pre id="out"></pre><script type="module">
import * as api from "./api.js";
const out = {};
const failure = (promise) => promise.then(() => null, (e) => [e.status ?? null, e.message]);
const names = [];
HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
try {
  const home = HOME;
  localStorage.clear();
  await api.loadCatalog();
  const empty = await api.loadHome();
  out.empty = [empty.revision, empty.devices.length, empty.settings.slotBase];
  out.first = await api.saveHome({ ...home, revision: 0 });
  out.loaded = (await api.loadHome()).devices.length;
  out.conflict = await failure(api.saveHome({ ...home, revision: 0 }));
  out.invalid = await failure(api.saveHome({ ...home, revision: 1, devices: [{}] }));
  out.badImport = await failure(api.importHome({ version: 9 }));
  out.afterFailures = (await api.loadHome()).revision;
  const realFetch = window.fetch;
  window.fetch = () => Promise.reject(new TypeError("offline"));
  out.offline = await api.saveHome({ ...home, revision: 1 });
  window.fetch = realFetch;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
  out.full = await failure(api.saveHome({ ...home, revision: 2 }));
  Storage.prototype.setItem = setItem;
  await api.exportHome();
  await api.saveScript({ id: "s", name: "Test", tiles: [{ id: "t", kind: "stop", params: {} }] }, home);
  out.names = names;
  localStorage.setItem("deimic-studio", "{broken");
  out.damaged = await failure(api.loadHome());
  out.recovered = await api.importHome(home);
  await api.saveHome({ ...home, revision: 1, scripts: [{ id: "s", name: "Test", runNote: "", tiles: [
    { id: "t", kind: "rgb_set", params: { device: "rgb", color: "#ff9933", fade: 20 } }] }] });
  const frame = document.createElement("iframe");
  frame.src = "app-under-test";
  document.body.append(frame);
  for (let i = 0; i < 100 && !out.status; i++) {
    await new Promise((r) => setTimeout(r, 50));
    out.status = frame.contentDocument?.getElementById("save-state")?.textContent;
  }
  const shown = async (part) => {
    for (let i = 0; i < 100; i++) {
      const lines = [...frame.contentDocument.querySelectorAll(".code .line")].map((n) => n.textContent);
      if (lines.some((line) => line.includes(part))) return lines;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };
  out.fullComments = await shown("w 20 s");
  const mode = frame.contentDocument.querySelector(".comment-mode select");
  mode.selectedIndex = 1;
  mode.dispatchEvent(new Event("change"));
  out.nameComments = await shown("; // rgb");
  for (let i = 0; i < 100 && !out.mode; i++) {
    await new Promise((r) => setTimeout(r, 50));
    out.mode = JSON.parse(localStorage.getItem("deimic-studio")).settings.commentMode;
  }
  out.banner = frame.contentDocument.getElementById("banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


# Seeds a house with 100 devices and works in the real page, shown in a frame.
BIG_HOME_TEST = """
<!doctype html><meta charset="utf-8"><pre id="out"></pre><script type="module">
const out = {};
const types = ["output", "roller", "dimmer", "heating"];
const home = {
  version: 1, revision: 1, settings: { slotBase: 900 }, variables: [], customTiles: [],
  places: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, label: `Pokój ${i}`, levelId: 1, roomId: i })),
  devices: Array.from({ length: 100 }, (_, i) => ({ id: `d${i}`, label: `Urządzenie ${i}`, type: types[i % 4],
    address: 41, number: i, placeId: i < 96 ? `p${i % 12}` : "" })),
  scripts: [{ id: "s", name: "Test", runNote: "", tiles: [
    { id: "t", kind: "rollers_many", params: { move: "down", devices: [] } }] }],
};
try {
  localStorage.clear();
  localStorage.setItem("deimic-studio", JSON.stringify(home));
  const frame = document.createElement("iframe");
  frame.style = "width:1400px;height:900px";
  frame.src = "app-under-test";
  document.body.append(frame);
  const all = (s) => [...frame.contentDocument.querySelectorAll(s)];
  const one = (s, text) => all(s).find((n) => !text || n.textContent.includes(text));
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      const found = test();
      if (found) return found;
      await fetch("api/catalog"); // the virtual clock waits for it, which gives workers real time
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timeout: ${test}`);
  };
  const type = (node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); };
  const pick = (node, text) => {
    node.selectedIndex = [...node.options].findIndex((o) => o.textContent === text);
    node.dispatchEvent(new Event("change"));
  };
  const saved = () => JSON.parse(localStorage.getItem("deimic-studio"));

  // choosing many rollers by room
  (await until(() => one("button.many"))).click();
  pick(one(".dialog select"), "Pokój 1");
  one(".dialog button", "Zaznacz lub odznacz").click();
  one(".dialog button.primary").click();
  out.picked = (await until(() => saved().scripts[0].tiles[0].params.devices.length
    && saved().scripts[0].tiles[0].params.devices));

  // palette groups, hidden panels, resizing
  one(".group-filter .chip", "Rolety").click();
  out.groups = all(".stock-list h3, .stock-list h4").map((n) => n.textContent);
  one(".group-filter .chip", "Wszystkie").click();
  const commands = () => all(".stock-list .stock.action").length;
  const before = commands();
  one(".category.action .category-head").click();
  out.folded = [before > 20, commands(), all(".stock-list h3").map((n) => n.textContent)];
  one(".code button", "Ukryj").click();
  out.hidden = one(".code").getBoundingClientRect().width;
  const icons = all(".copy-icon");
  const copied = [];
  Object.defineProperty(frame.contentWindow.navigator, "clipboard",
    { value: { writeText: async (text) => { copied.push(text); } } });
  for (const icon of icons) icon.click();
  await until(() => icons.every((icon) => icon.title === "Skopiowano"));
  out.copied = copied.map((text) => [text.includes("//"), text.includes("set_roller_down(41"), text.includes("\\n")]);
  one("button", "Pokaż JavaScript").click();
  const wide = one(".palette").getBoundingClientRect().width;
  one(".resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  out.resized = Math.round(one(".palette").getBoundingClientRect().width - wide);
  out.prefs = JSON.parse(localStorage.getItem("deimic-studio-ui"));

  // the device list
  one(".tab", "Urządzenia").click();
  out.total = all(".card.wide tr:not(.group)").length;
  type(one(".filters input"), "urzadzenie roleta pokoj 1");
  out.words = all(".card.wide tr:not(.group)").length;
  type(one(".filters input"), "");
  pick(one(".filters select"), "bez pomieszczenia");
  out.homeless = all(".card.wide tr:not(.group)").length;
  one("button", "Edytuj").click();
  one(".bulk button", "Zaznacz pokazane").click();
  pick(one(".bulk select"), "Pokój 3");
  pick(all(".filters select")[0], "wszystkie pomieszczenia");
  type(one(".filters input"), "41,1");
  one("[data-device=d1] input[type=checkbox]").click();
  pick(one(".bulk select"), "bez pomieszczenia");
  one("button", "Zapisz zmiany").click();
  one(".dialog button.primary").click();
  await until(() => saved().devices[99].placeId === "p3");
  out.moved = saved().devices.filter((d) => d.placeId === "p3").length;
  out.freed = saved().devices[1].placeId;
  one(".tab", "Skrypty").click();

  // the choice between all and any works from the second condition on
  const joined = async (count, match) => {
    const next = saved();
    next.scripts = [{ id: "j", name: "Warunki", runNote: "", tiles: [{ id: "i", kind: "if", params: { match },
      conditions: [{ id: "c1", kind: "daylight", params: { light: 1 } }, { id: "c2", kind: "weekdays", params: { days: [1] } }].slice(0, count),
      then: [{ id: "o", kind: "output_on", params: { device: "d0" } }], else: [] }] }];
    localStorage.setItem("deimic-studio", JSON.stringify(next));
    frame.src = `app-under-test?${count}${match}`;
    await until(() => one(".script-bar .name")?.value === "Warunki" && one(".code .line", "set_output_on") && frame.contentWindow.location.search === `?${count}${match}`);
  };
  await joined(1, "all");
  out.single = one(".module.logic select").disabled;
  await joined(2, "all");
  const line = () => one(".code .line", "if (").textContent;
  out.joined = [one(".module.logic select").disabled, line().includes("&&")];
  pick(one(".module.logic select"), "dowolny z warunków");
  out.joined.push(Boolean(await until(() => line().includes("||"))), one(".branch.conditions h4").textContent.includes("LUB"));

  // the simulation over a period
  const day = saved();
  day.revision += 1;
  day.devices[0] = { ...day.devices[0], type: "rgb" };
  day.scripts = [{ id: "z", name: "Kolor", runNote: "Timer o 20:00", tiles: [
    { id: "a", kind: "rgb_set", params: { device: "d0", color: "#ff0000", fade: 20 } },
    { id: "b", kind: "roller_down", params: { device: "d1" } }] }];
  localStorage.setItem("deimic-studio", JSON.stringify(day));
  localStorage.setItem("deimic-studio-ui", JSON.stringify({ simpleHouse: true }));
  frame.src = "app-under-test?again#simulation";
  await until(() => all(".sim-log li").length === 2);
  const show = (at) => {
    const slider = one(".sim-slider input");
    slider.value = String(at);
    slider.dispatchEvent(new Event("input"));
    return [one("[data-device=d0] .bulb").style.background, one("[data-device=d1] .blind").style.height,
      one(".house").classList.contains("night")];
  };
  const evening = 14 * 3600000; // from 6:00 to 20:00
  out.stages = [show(0), show(evening + 10000), show(evening + 60000)];
  out.clock = one(".sim-clock").textContent;
  show(3600000);
  one("[data-device=d0]").click();
  await until(() => all(".chips:not(.floors) .chip").length === 1);
  const morning = show(3600000);
  out.touched = morning[0] !== "" && !morning[2];
  // the time given to frames stands still without a window, so they get a clock that goes
  const inner = frame.contentWindow;
  inner.requestAnimationFrame = (run) => inner.setTimeout(() => run(inner.performance.now()), 16);
  one(".sim-player button", "Odtwórz").click();
  out.playing = await until(() => Number(one(".sim-slider input").value) > 3600000);
  // when nothing happens it goes faster and faster, but without jumps
  const places = [];
  const watch = () => {
    places.push(Number(one(".sim-slider input").value));
    if (places.at(-1) < 3 * 3600000) inner.requestAnimationFrame(watch);
  };
  watch();
  await until(() => places.at(-1) >= 3 * 3600000);
  const moves = places.slice(1).map((at, i) => at - places[i]).filter((move) => move > 0);
  out.moves = moves;
  out.pace = [moves.length > 20, Math.max(...moves) <= 400000, Math.max(...moves) > 5 * moves[0]];
  one(".sim-player button[aria-label=Resetuj]").click();
  out.reset = [one(".sim-clock").textContent.slice(0, 5), one(".sim-player button").textContent.includes("Pauza")];
  out.banner = one("#banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


PHONE_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0].replace("width:1400px;height:900px", "width:390px;height:780px") + """
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const page = () => frame.contentDocument.documentElement.scrollWidth;
  const seen = () => [".palette", ".rail", ".code"].filter((s) => one(s).getBoundingClientRect().width > 0);
  const panel = (name) => one(".panel-tabs button", name).click();
  const kinds = (tiles) => tiles.map((t) => (t.then ? [t.kind, kinds(t.conditions || []), kinds(t.then), kinds(t.else || [])] : t.kind));
  const tree = () => kinds(saved().scripts[0].tiles);
  const settled = async (test) => { await until(() => JSON.stringify(tree()) === JSON.stringify(test)); return true; };
  await until(() => one(".code .line"));
  out.widths = [page()];
  out.panels = [seen()];
  panel("JavaScript"); out.panels.push(seen()); out.widths.push(page());
  panel("Kafelki"); out.panels.push(seen()); out.widths.push(page());

  // tapping: a block, a condition, a tile in "else"
  one(".stock", "Jeżeli").click();
  out.panels.push(seen());
  one(".branch.conditions .placeholder").click();
  out.panels.push(seen());
  one(".stock", "Dzień lub noc").click();
  all(".module .placeholder").at(-1).click();
  one(".stock", "Włącz").click();
  await settled(["rollers_many", ["if", ["daylight"], [], ["output_on"]]]);
  out.widths.push(page());

  // the arrows walk through the whole script
  const move = (title) => one(`.module.selected > .face .tool[aria-label="${title}"]`).click();
  out.arrows = one(".module.selected > .face .tool.move").getBoundingClientRect().width > 0;
  move("Przesuń w górę");
  await settled(["rollers_many", ["if", ["daylight"], ["output_on"], []]]);
  move("Przesuń w górę");
  await settled(["rollers_many", "output_on", ["if", ["daylight"], [], []]]);
  move("Przesuń w górę"); move("Przesuń w górę");
  await settled(["output_on", "rollers_many", ["if", ["daylight"], [], []]]);
  for (let i = 0; i < 9; i += 1) move("Przesuń w dół");
  out.moved = await settled(["rollers_many", ["if", ["daylight"], [], []], "output_on"]);

  // sharing
  const shared = [];
  const next = saved();
  next.scripts[0].tiles = [{ id: "o", kind: "output_on", params: { device: "d0" } }];
  localStorage.setItem("deimic-studio", JSON.stringify(next));
  frame.contentWindow.location.reload();
  await wait(200);
  await until(() => one(".code .line", "set_output_on(41, 0);"));
  const reloaded = frame.contentWindow.navigator;
  Object.defineProperty(reloaded, "share", { value: async (data) => { shared.push(data); }, configurable: true });
  one(".script-bar button", "Udostępnij").click();
  await until(() => shared.length);
  out.shared = [shared[0].title, shared[0].text.includes("set_output_on(41, 0);"), all(".dialog").length];
  Object.defineProperty(reloaded, "share", { value: undefined, configurable: true });
  one(".script-bar button", "Udostępnij").click();
  await until(() => one(".dialog"));
  out.ways = all(".share-ways > *").map((n) => n.textContent);
  out.link = decodeURIComponent(one(".share-ways a").href).includes("set_output_on(41, 0);");
  out.widths.push(page());
  one(".dialog-actions button").click();

  one(".tab", "Urządzenia").click(); out.widths.push(page());
  one("button", "Edytuj").click(); out.widths.push(page());
  one("button", "Anuluj").click();
  one(".tab", "Symulacja").click();
  await until(() => all(".sim-log li").length);
  out.widths.push(page());
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


CODE_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0] + """
  await until(() => one(".code .line"));
  // a device added from a tile
  one(".stock", "Włącz").click();
  const list = await until(() => one(".module.selected select"));
  pick(list, "+ Dodaj urządzenie…");
  await until(() => one(".dialog"));
  out.types = [...one(".dialog").querySelectorAll("select")][1].options.length;
  type(one(".dialog input"), "Lampa nowa");
  one(".dialog .primary").click();
  const added = await until(() => saved().devices.find((d) => d.label === "Lampa nowa"));
  out.chosen = saved().scripts[0].tiles[1].params.device === added.id;

  // the same from the list of many, which keeps what was marked
  one("button.many").click();
  one(".pick-row input").click();
  one(".dialog-actions button", "Dodaj").click();
  type(one(".dialog input"), "Roleta nowa");
  one(".dialog .primary").click();
  await until(() => one(".pick-list"));
  one(".dialog .primary").click();
  out.many = (await until(() => saved().scripts[0].tiles[0].params.devices.length === 2 && saved().scripts[0].tiles[0].params.devices))
    .map((id) => saved().devices.find((d) => d.id === id).label);

  // the simulation is seen while the script is still empty
  all("button").find((n) => n.textContent.includes("Nowy skrypt")).click();
  await until(() => saved().scripts.length === 2);
  one(".tab", "Symulacja").click();
  await until(() => one(".sim-script"));
  one(".tab", "Skrypty").click();
  (await until(() => one(".code button", "Wklej kod"))).click();
  one(".code-editor").value = "set_output_on(41, 0);";
  one(".code-actions .primary").click();
  await until(() => saved().scripts[1].tiles.length === 1);
  one(".tab", "Symulacja").click();
  out.simulated = Boolean(await until(() => all(".sim-script").length === 2 && one(".sim-log li")));
  out.ticked = all(".sim-script .check input").map((n) => n.checked);
  one(".tab", "Skrypty").click();
  one(".script-open").click();
  one(".script-row").click();

  // code with a mistake, then a good one
  (await until(() => one(".code .line") && one(".code button", "Wklej kod"))).click();
  const area = one(".code-editor");
  out.filled = area.value.includes("set_roller_down(");
  area.value = "sleep(1);\\nset_output_on(41 0);";
  one(".code-actions .primary").click();
  out.problem = await until(() => one(".code .problem") && !one(".code .problem").hidden && one(".code .problem").textContent);
  out.marked = area.value.slice(area.selectionStart, area.selectionEnd);
  area.value = "if (get_light() == 0) {\\n  set_output_on(41, 0);\\n  set_dimmer_set(77, 5, 30, 100);\\n}\\nfoo();";
  one(".code-actions .primary").click();
  await until(() => one(".dialog"));
  out.before = saved().scripts[0].tiles.length;
  type(one(".dialog input[type=text]"), "Kinkiet");
  one(".dialog .primary").click();
  await until(() => saved().scripts[0].tiles[0].kind === "if");
  const now = saved();
  out.tiles = [now.scripts[0].tiles.map((t) => t.kind), now.scripts[0].tiles[0].then.map((t) => now.devices.find((d) => d.id === t.params.device).label)];
  out.note = (await until(() => one(".read-note"))).textContent;
  await until(() => one(".code .line", "foo();"));
  one(".script-bar button", "Cofnij").click();
  out.undone = await until(() => saved().scripts[0].tiles[0].kind === "rollers_many");
  one(".tab", "Urządzenia").click();
  out.listed = ["Lampa nowa", "Roleta nowa", "Kinkiet"].map((name) => all(".card.wide td").some((n) => n.textContent.includes(name)));
  out.banner = one("#banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""

ROOMS_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0] + """
  await until(() => one(".code .line"));
  const options = (select) => [...select.options].map((o) => o.textContent);
  const press = (text) => one(".mode-bar button", text).click();
  one(".tab", "Urządzenia").click();
  press("Edytuj");
  one(".card button", "Dodaj pomieszczenie").click();
  const name = all('input[placeholder="np. Salon"]').at(-1);
  type(name, "Spiżarnia");
  out.kept = name.isConnected; // the field being typed in stays
  const rooms = () => all("tr[data-device=d0] select").at(-1);
  out.lists = [rooms(), one(".filters select")].map((select) => options(select).includes("Spiżarnia"));
  pick(rooms(), "Spiżarnia");
  out.group = Boolean(one("tr.group", "Spiżarnia (1)"));
  const level = one("tr[data-device=d0] input[aria-label=Piętro]");
  level.value = "3";
  level.dispatchEvent(new Event("change", { bubbles: true }));
  one(".card-head button", "Dodaj urządzenie").click();
  type(one(".dialog input"), "Półka");
  pick(one(".dialog select"), "Spiżarnia");
  one(".dialog .primary").click();
  out.both = Boolean(one("tr.group", "Spiżarnia (2)"));

  // meanwhile a device is added in a script; saving the list must not delete it
  one(".tab", "Skrypty").click();
  one(".stock", "Włącz").click();
  pick(await until(() => one(".module.selected select")), "+ Dodaj urządzenie…");
  type(one(".dialog input"), "Lampa ze skryptu");
  one(".dialog .primary").click();
  one(".tab", "Urządzenia").click();
  press("Zapisz zmiany");
  out.summary = one(".dialog").textContent.includes("usunięte");
  one(".dialog .primary").click();
  const now = await until(() => saved().places.some((p) => p.label === "Spiżarnia") && saved());
  const room = now.places.find((p) => p.label === "Spiżarnia").id;
  out.saved = [now.devices.filter((d) => d.placeId === room).map((d) => d.label),
    now.devices.some((d) => d.label === "Lampa ze skryptu"), now.devices.find((d) => d.id === "d0").floor,
    now.devices.filter((d) => "floor" in d).length];
  out.banner = one("#banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""

MODEL_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0] + """
  await until(() => one(".code .line"));
  const day = saved();
  day.revision += 1;
  day.devices[1].floor = 2; // its room is on the floor 1
  day.scripts = [{ id: "z", name: "Dom", runNote: "o 20:00", tiles: [
    { id: "a", kind: "output_on", params: { device: "d0" } }, { id: "b", kind: "roller_down", params: { device: "d1" } }] }];
  localStorage.setItem("deimic-studio", JSON.stringify(day));
  frame.src = "app-under-test?model#simulation";
  (await until(() => one(".sim-settings .check", "tylko urządzenia ze skryptów"))).querySelector("input").click();
  await until(() => all(".sim-log li").length === 2 && all(".device-label").length === 2);
  const label = (id) => one(`.device-label[data-device=${id}]`);
  const show = async (at) => {
    const slider = one(".sim-slider input");
    slider.value = String(at);
    slider.dispatchEvent(new Event("input"));
    await until(() => label("d0").style.transform);
    return [label("d0"), label("d1")].map((n) => n.lastChild.textContent).concat(one(".model").style.background);
  };
  const [lamp, roller, noon] = await show(6 * 3600000);
  const [lampLater, rollerLater, night] = await show(14 * 3600000 + 5000);
  out.states = [lamp, roller, lampLater, rollerLater, noon !== night, noon.includes("gradient")];
  out.rooms = all(".room-label").map((n) => n.textContent);

  // one floor at a time
  const shown = () => [all(".device-label").map((n) => n.dataset.device).join(), all(".house .thing").length];
  out.floors = [all(".floors .chip").map((n) => n.textContent), shown()];
  for (const name of ["Piętro 2", "Piętro 1", "Wszystkie piętra"]) {
    one(".floors .chip", name).click();
    out.floors.push(shown());
  }

  // a click on the lamp, found under its label
  await show(3600000);
  const canvas = one(".model canvas");
  const area = canvas.getBoundingClientRect();
  const click = (x, y) => {
    const place = { clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: "mouse" };
    canvas.dispatchEvent(new frame.contentWindow.PointerEvent("pointermove", place));
    return canvas.style.cursor === "pointer";
  };
  const spot = label("d0").getBoundingClientRect();
  let found = false;
  for (let y = spot.bottom; y < spot.bottom + 80 && !found; y += 4) {
    if (click(spot.left + spot.width / 2, y)) {
      found = true;
      const place = { clientX: spot.left + spot.width / 2, clientY: y, bubbles: true, pointerId: 1, pointerType: "mouse" };
      canvas.dispatchEvent(new frame.contentWindow.PointerEvent("pointerdown", place));
      canvas.dispatchEvent(new frame.contentWindow.PointerEvent("pointerup", place));
    }
  }
  out.touched = found && Boolean(await until(() => label("d0").lastChild.textContent === "włączone"));
  one(".sim-player button", "Widok prosty").click();
  await until(() => !one(".house").hidden);
  out.simple = [all(".model canvas").length === 0 || one(".model").hidden, one(".house").hidden, one(".heaven").textContent !== ""];
  one(".sim-player button", "Widok 3D").click();
  out.again = Boolean(await until(() => !one(".model").hidden && all(".device-label").length === 2));
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


OPTIONS_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0] + """
  await until(() => one(".code .line"));
  const files = [];
  const watch = () => {
    const inner = frame.contentWindow;
    inner.URL.createObjectURL = (blob) => { files.push(blob); return "blob:x"; };
    inner.HTMLAnchorElement.prototype.click = function () { files.push(this.download); };
  };
  watch();
  const ui = () => JSON.parse(localStorage.getItem("deimic-studio-ui") || "{}");
  out.notice = [one("#notice").hidden, one("#notice").textContent.includes("localStorage"), Boolean(ui().privacySeen)];
  one("#notice button", "Rozumiem").click();
  out.noticed = [one("#notice").hidden, ui().privacySeen];
  one("#options").click();
  out.menu = [one("#options-menu").hidden, one("#options").getAttribute("aria-expanded")];
  one("#export-devices").click();
  out.menu.push(one("#options-menu").hidden);
  const text = await files.find((f) => typeof f !== "string").text();
  const data = JSON.parse(text);
  out.file = [files.find((f) => typeof f === "string"), Object.keys(data).join(), data.devices.length, data.places.length, text.includes("rollers_many")];

  // the same file with fewer devices comes back; the script stays and is mentioned, as it has lost its lamp
  const script = saved();
  script.revision += 1;
  script.scripts.push({ id: "z", name: "Lampa", runNote: "", tiles: [{ id: "q", kind: "output_on", params: { device: "d4" } }] });
  localStorage.setItem("deimic-studio", JSON.stringify(script));
  frame.src = "app-under-test?options";
  await until(() => frame.contentWindow.location.search === "?options" && one(".code .line"));
  out.again = one("#notice").hidden;
  const bring = async (content) => {
    const transfer = new frame.contentWindow.DataTransfer();
    transfer.items.add(new frame.contentWindow.File([JSON.stringify(content)], "dom.json"));
    one("#import-file").files = transfer.files;
    one("#import-file").dispatchEvent(new Event("change"));
    return (await until(() => one(".dialog"))).textContent;
  };
  const question = await bring({ ...data, devices: data.devices.slice(0, 3), layout: { rooms: { "p0@1": [3, 0] }, items: {} } });
  out.question = [question.includes("Zastąpić urządzenia?"), question.includes("„Lampa”"), question.includes("„Test”")];
  one(".dialog .primary").click();
  await until(() => saved().devices.length === 3);
  out.merged = [saved().scripts.length, saved().places.length, saved().settings.slotBase, saved().settings.layout.rooms["p0@1"].join()];
  await until(() => !one(".dialog") && one("#view.scripts > *"));

  // everything can be removed
  one("#privacy").click();
  out.privacy = one(".dialog").textContent.includes("nie używa plików cookie");
  one(".dialog button", "Usuń moje dane").click();
  one(".dialog .primary", "Usuń moje dane").click();
  out.erased = Boolean(await until(() => localStorage.getItem("deimic-studio") === null && one("#notice") && !one("#notice").hidden));
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""

TEMPERATURE_TEST = BIG_HOME_TEST.split("  // choosing many rollers by room")[0] + """
  await until(() => one(".code .line"));
  const day = saved();
  day.revision += 1;
  day.devices = day.devices.slice(0, 8);
  day.scripts = [{ id: "z", name: "Termostat", runNote: "Timer o 20:00", tiles: [{ id: "a", kind: "if", params: { match: "all" },
    conditions: [{ id: "c", kind: "temperature", params: { device: "d3", op: "<", value: 20 } }],
    then: [{ id: "b", kind: "output_on", params: { device: "d0" } }], else: [] }] }];
  localStorage.setItem("deimic-studio", JSON.stringify(day));
  localStorage.setItem("deimic-studio-ui", JSON.stringify({ simpleHouse: true }));
  frame.src = "app-under-test?temperature#simulation";
  const gauge = (key) => one(`[data-reading="${key}"]`);
  await until(() => gauge("d3"));
  const show = (at) => {
    const slider = one(".sim-slider input");
    slider.value = String(at);
    slider.dispatchEvent(new Event("input"));
    return gauge("d3").querySelector("input").value;
  };
  await until(() => one(".sim-log small").textContent);
  out.gauges = all(".gauge span").map((n) => n.textContent);
  out.before = [show(3600000), all(".sim-log li").length, one("[data-device=d3] small").textContent];
  const field = gauge("d3").querySelector("input");
  field.value = "18";
  field.dispatchEvent(new Event("change"));
  await until(() => all(".sim-log li").length === 1);
  out.after = [show(0), show(3600000), show(7200000), one("[data-device=d3] small").textContent, one(".sim-stage .chips:not(.floors) .chip").textContent];
  one(".sim-stage .chips:not(.floors) .chip").click();
  await until(() => !all(".sim-log li").length);
  show(0);
  gauge("temp").lastChild.click(); // plus one for the whole period
  await until(() => one(".sim-settings input[type=number]").value === "26");
  out.start = [all(".sim-stage .chips:not(.floors) .chip").length, gauge("temp").querySelector("input").value];
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""

PLAN_TEST = """<!doctype html><meta charset="utf-8"><pre id="out">running</pre>
<script type="module">
import { DEPTH, arrange, moveItem, moveRoom, resizeRoom } from "./house-plan.js";
const out = {};
try {
  const lamps = (room, count, type = "output") => Array.from({ length: count }, (_, i) => ({ id: `${room}-${type}${i}`, type }));
  const room = (key, level, devices = [], label = key) => ({ key, label, level, devices });
  const all = (plan) => plan.floors.flatMap((f) => f.rooms);
  const apart = (list) => list.every((a, i) => list.every((b, j) => i <= j || Math.abs(a.x - b.x) >= (a.width + b.width) / 2 - 0.02
    || Math.abs(a.z - b.z) >= (a.depth + b.depth) / 2 - 0.02));
  const five = ["a", "b", "c", "d", "e"].map((key) => room(key, 1, lamps(key, 2)));
  const row = arrange(five);
  out.row = [new Set(all(row).map((r) => r.z)).size, apart(all(row)), all(row).every((r, i, list) => !i || r.x > list[i - 1].x)];
  const crowd = arrange(Array.from({ length: 12 }, (_, i) => room(`r${i}`, i % 2, [...lamps(i, 9), ...lamps(i, 5, "roller"), ...lamps(i, 3, "heating")], i % 3 ? "Salon" : "Kuchnia")));
  out.crowd = [crowd.floors.length, crowd.floors.every((f) => apart(f.rooms)), crowd.floors[1].y > 0,
    all(crowd).every((r) => ["lamp", "unit", "window"].every((spot) => apart(r.items.filter((i) => i.spot === spot))))];
  const home = arrange([room("s", 0, lamps("s", 1), "Salon"), room("k", 0, [], "Kuchnia"), room("b", 0, [], "Łazienka 2")]);
  out.furniture = [all(home).flatMap((r) => r.items.filter((i) => i.kind)).length];
  const [bath] = all(arrange([room("b", 0)], { furniture: [{ id: "f1", kind: "tub", room: "b", turn: 1 }, { id: "f2", kind: "tub", room: "x" }], items: { f1: [9, 0] },
    looks: { b: { width: 6, depth: 8 } } }));
  out.furniture.push(bath.items.length, bath.items[0].width, bath.items[0].x, bath.width, bath.depth);
  const lawn = arrange([room("a", 1, lamps("a", 1)), { ...room("-", 0, [...lamps("o", 2), ...lamps("o", 1, "roller")]), outside: true }]);
  out.outside = [lawn.floors.length, all(lawn).length, lawn.garden.map((i) => i.z > 0), apart(lawn.garden)];
  // moved by hand: the place is kept, a room that has grown does not cover the next one
  const [first, second] = all(row);
  const places = Object.fromEntries(all(row).map((r) => [r.key, [r.x, r.z]]));
  const moved = arrange(five, { rooms: { ...places, b: [second.x, DEPTH] }, items: { "a-output0": [0.5, 1], "b-output0": [99, 99] } });
  const [a, b] = all(moved);
  out.slid = moveRoom(moved.floors[0], b, a.x + a.width - 0.5, 0).x;
  out.moved = [b.z === DEPTH, a.items[0].x, a.items[0].z, b.items[0].x < b.width / 2];
  const grown = arrange([room("a", 1, lamps("a", 20)), ...five.slice(1), room("new", 1)], { rooms: places });
  out.grown = apart(all(grown));
  const floor = row.floors[0];
  const longer = arrange(five, { rooms: { ...places, b: [first.x, DEPTH] } });
  const pushed = (width, depth) => {
    const looks = { a: { width, depth } };
    const rooms = resizeRoom(longer.floors[0], all(longer)[0], width, depth);
    const after = all(arrange(five, { rooms, looks }));
    return [apart(after), after[0].x - after[0].width / 2 === first.x - first.width / 2, Object.keys(rooms).every((k) => {
      const r = after.find((a) => a.key === k); return r.x === rooms[k][0] && r.z === rooms[k][1]; })];
  };
  out.resized = [pushed(7, 5), pushed(4, 8), pushed(9, 9)];
  out.legal = [moveRoom(floor, first, second.x, second.z).legal, moveRoom(floor, first, first.x, 7.1)];
  out.inside = moveItem(first, first.items[0], 50, -50);
  out.empty = arrange([]).floors.length;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""

ARRANGE_TEST = MODEL_TEST.split("  const label = (id) =>")[0].replace("app-under-test?model#", "app-under-test?stats#") + """
  const canvas = one(".model canvas");
  const inner = frame.contentWindow;
  const send = (kind, x, y, target = canvas) => target.dispatchEvent(new inner.PointerEvent(kind, { clientX: x, clientY: y, bubbles: true,
    pointerId: 1, pointerType: "mouse", buttons: kind === "pointerup" ? 0 : 1 }));
  const hover = (x, y) => canvas.dispatchEvent(new inner.PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: "mouse" }));
  const settle = async () => { // until the picture has stood still for a while
    for (let i = 0, still = 0, before = ""; i < 80 && still < 8; i++) {
      await fetch("api/catalog");
      await new Promise((r) => setTimeout(r, 60));
      const spots = all(".room-label").filter((l) => !l.hidden).map((l) => l.style.transform);
      const now = spots.every(Boolean) ? spots.join() : `not drawn yet ${i}`;
      still = now === before ? still + 1 : 0;
      before = now;
    }
  };
  const corner = (name) => one(".room-label", name).getBoundingClientRect();
  one(".floors .chip", "Piętro 1").click();
  one(".sim-player button", "Tryb urządzania").click();
  await settle();
  out.panel = [one(".sim-catalogue").hidden, one(".sim-tools").hidden, all(".sim-catalogue .stock").length];

  // a room pulled by its name towards the front
  const before = corner("Pokój 0");
  const [x, y] = [before.left + 30, before.top + 6];
  send("pointerdown", x, y, one(".room-label", "Pokój 0"));
  send("pointermove", x, y + 20);
  send("pointermove", x, y + 40);
  send("pointerup", x, y + 40);
  const layout = await until(() => saved().settings.layout);
  out.room = [layout.rooms["p0@1"]?.[1] > 1, Object.keys(layout.rooms).length];
  await settle();
  out.lower = corner("Pokój 0").top > before.top + 20;
  one(".sim-tools button", "Cofnij ruch").click();
  await until(() => !saved().settings.layout.rooms["p0@1"]);
  await settle();
  out.back = Math.abs(corner("Pokój 0").top - before.top) < 4;

  // a lamp from the catalogue: click it, then a free place in the room
  one(".sim-catalogue [data-type=output]").click();
  const spot = corner("Pokój 0");
  hover(spot.left + 30, spot.top - 8);
  send("pointerdown", spot.left + 30, spot.top - 8);
  send("pointerup", spot.left + 30, spot.top - 8);
  await until(() => one(".dialog"));
  type(one(".dialog input"), "Lampa z mapy");
  type(all(".dialog input[type=number]")[1], "77");
  one(".dialog .primary").click();
  const lamp = await until(() => saved().devices.find((d) => d.label === "Lampa z mapy"));
  out.lamp = [lamp.placeId, lamp.address, lamp.type, "floor" in lamp, saved().settings.layout.items[lamp.id].length];
  out.drawn = Boolean(await until(() => one(`.device-label[data-device=${lamp.id}]`)));

  // a new room dragged from the catalogue to the grass in front of the house
  await settle();
  const stock = one(".sim-catalogue [data-type=room]");
  const from = stock.getBoundingClientRect();
  send("pointerdown", from.left + 5, from.top + 5, stock);
  const area = canvas.getBoundingClientRect();
  send("pointermove", area.left + area.width / 2, area.bottom - 12, inner);
  send("pointerup", area.left + area.width / 2, area.bottom - 12, inner);
  await until(() => one(".dialog"));
  type(one(".dialog input"), "Kuchnia");
  one(".dialog .primary").click();
  const kitchen = await until(() => saved().places.find((p) => p.label === "Kuchnia"));
  out.kitchen = [kitchen.levelId, Boolean(saved().settings.layout.rooms[`${kitchen.id}@1`]), Boolean(await until(() => one(".room-label", "Kuchnia")))];

  // the lamp was a mistake: its address is put right, it goes out of the house and then away
  await settle();
  one(".sim-player button", "Wyśrodkuj").click();
  await settle();
  const press = (node, x, y) => { send("pointerdown", x, y, node); send("pointerup", x, y, node); };
  press(canvas, ...inner.houseSpot(lamp.id));
  await until(() => one(".picked input"));
  out.chosen = one(".picked input").value;
  const address = one(".picked input[type=number]");
  address.value = "78";
  address.dispatchEvent(new Event("change"));
  const list = one(".picked select");
  list.selectedIndex = 0;
  list.dispatchEvent(new Event("change"));
  const outside = await until(() => saved().devices.find((d) => d.id === lamp.id && d.placeId === ""));
  await settle();
  out.lawn = [outside.address, "floor" in outside, one(".room-label", "Bez pomieszczenia") === undefined,
    one(`.device-label[data-device=${lamp.id}]`) !== undefined];
  one(".picked button", "Usuń urządzenie").click();
  one(".dialog .primary").click();
  out.deleted = Boolean(await until(() => !saved().devices.some((d) => d.id === lamp.id) && !saved().settings.layout.items[lamp.id]));

  // the new room: wider, with other colours and a bed, which is then turned and removed
  await settle();
  const name = one(".room-label", "Kuchnia");
  press(name, corner("Kuchnia").left + 5, corner("Kuchnia").top + 5);
  const key = `${kitchen.id}@1`;
  const layoutNow = () => saved().settings.layout;
  out.picked = [one(".picked h3").textContent, one("[data-measure=width] b").textContent, one("[data-measure=width] button").disabled];
  one("[data-measure=width] button", "+").click();
  one("[data-measure=depth] button", "+").click();
  one(".picked [data-value=blue]").click();
  one(".picked [data-value=slate]").click();
  out.look = await until(() => layoutNow().looks[key]?.floor && layoutNow().looks[key]);
  await settle();
  one(".sim-player button", "Wyśrodkuj").click();
  await settle();
  one(".sim-catalogue [data-type=bed]").click();
  const at = corner("Kuchnia");
  hover(at.left + 30, at.top - 8);
  press(canvas, at.left + 30, at.top - 8);
  const bed = await until(() => layoutNow().furniture[0]);
  await settle();
  press(canvas, ...inner.houseSpot(bed.id));
  one(".picked button", "Obróć").click();
  await until(() => layoutNow().furniture[0].turn === 1);
  one(".picked button", "Usuń mebel").click();
  await until(() => !layoutNow().furniture.length);
  out.bed = [bed.kind, bed.room === key, one(".picked").hidden];

  // the view moves with the keys, walls can be hidden
  const seen = corner("Kuchnia").left;
  inner.dispatchEvent(new inner.KeyboardEvent("keydown", { code: "ArrowRight", bubbles: true }));
  await settle();
  inner.dispatchEvent(new inner.KeyboardEvent("keyup", { code: "ArrowRight", bubbles: true }));
  out.panned = corner("Kuchnia").left < seen - 10 || one(".room-label", "Kuchnia").hidden;
  one(".sim-player button", "Schowaj ściany").click();
  out.walls = Boolean(one(".sim-player button", "Pokaż ściany"));
  one(".sim-player button", "Gotowe").click();
  out.closed = one(".sim-catalogue").hidden;
  out.banner = one("#banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


class HostedTestCase(unittest.TestCase):
    def setUp(self):
        self.server = create_hosted_server(port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]

    def request(self, method, path, body=None, host="127.0.0.1"):
        connection = http.client.HTTPConnection(host, self.port, timeout=5)
        self.addCleanup(connection.close)
        connection.request(method, path, json.dumps(body) if body is not None else None,
                           {"Content-Type": "application/json", "Host": "example.test",
                            "Origin": "https://example.test"})
        response = connection.getresponse()
        return response.status, response.read()


# The studio in English, and choosing among many scripts.
LANGUAGE_TEST = """
<!doctype html><meta charset="utf-8"><pre id="out"></pre><script type="module">
const out = {};
const home = {
  version: 1, revision: 1, settings: { slotBase: 900 }, variables: [], customTiles: [],
  places: [{ id: "p", label: "Hall", levelId: 1, roomId: 1 }],
  devices: [{ id: "d", label: "Lamp", type: "output", address: 41, number: 0, placeId: "p" },
    { id: "b", label: "Switch", type: "input", address: 3, number: 1, placeId: "p" }],
  scripts: Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, name: `Script ${i}`, runNote: i === 17 ? "Timer every 5 minutes" : "",
    tiles: [{ id: "t", kind: "output_on", params: { device: "d" } }] })),
};
try {
  localStorage.clear();
  localStorage.setItem("deimic-studio", JSON.stringify(home));
  const frame = document.createElement("iframe");
  frame.style = "width:1400px;height:900px";
  frame.src = "app-under-test";
  document.body.append(frame);
  const all = (s) => [...frame.contentDocument.querySelectorAll(s)];
  const one = (s, text) => all(s).find((n) => !text || n.textContent.includes(text));
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      const found = test();
      if (found) return found;
      await fetch("api/catalog"); // the virtual clock waits for it, which gives workers real time
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timeout: ${test}`);
  };

  const POLISH = /[ąćęłńóśźż]/i;
  const polish = () => {
    const texts = all("body *").flatMap((n) => [...[...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.data),
      n.title, n.placeholder, n.getAttribute("aria-label")]);
    return texts.filter((text) => text && POLISH.test(text));
  };
  await until(() => one(".script-open") && one(".code .line", "set_output_on"));
  out.start = [frame.contentDocument.documentElement.lang, one(".tab").textContent];
  one("#options").click();
  one("[data-language=en]").click();
  await until(() => one(".tab")?.textContent === "Scripts" && one(".code .line", "// Turn on Lamp"));
  out.english = [frame.contentDocument.documentElement.lang, one("#options").textContent, JSON.parse(localStorage.getItem("deimic-studio-ui")).language];
  out.left = polish();

  // the list of scripts
  const height = one(".script-bar").getBoundingClientRect().height;
  one(".script-open").click();
  out.rows = [one(".script-open").textContent, all(".script-row").length, height < 60];
  const search = one(".script-menu input");
  search.value = "TIMER 5";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  out.found = all(".script-row").map((n) => n.firstChild.data);
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(() => one(".script-bar .name").value === "Script 17");
  out.closed = one(".script-menu").hidden;
  one(".script-open").click();
  one("main").click();
  out.outside = one(".script-menu").hidden;

  one(".tab", "Devices").click();
  out.types = all("td").map((n) => n.textContent).filter((text) => text.includes("("));
  out.left.push(...polish());
  one("button", "Edit").click();
  out.left.push(...polish());
  one("#privacy").click();
  out.left.push(...polish());
  one(".dialog button.primary").click();
  one(".tab", "Simulation").click();
  await until(() => one(".sim-log li", "Lamp"));
  out.log = one(".sim-log li", "Lamp").textContent;
  out.left.push(...polish());
  out.minutes = [...one(".sim-settings").querySelectorAll(".sim-script")][17].querySelector("select").selectedOptions[0].textContent;
  one("[data-language=pl]").click();
  await until(() => one(".tab")?.textContent === "Skrypty");
  out.back = frame.contentDocument.documentElement.lang;
  out.banner = one("#banner").textContent;
} catch (e) { out.crash = String(e.stack); }
document.getElementById("out").textContent = JSON.stringify(out);
</script>
"""


class HostedServerTests(HostedTestCase):
    def test_answers_on_both_ip_versions_under_any_domain(self):
        for host in ("127.0.0.1", "::1"):
            status, body = self.request("GET", "/api/catalog", host=host)
            self.assertEqual(status, 200, host)
            self.assertTrue(json.loads(body)["hosted"])
            self.assertNotIn("defaultScriptsDir", json.loads(body))

    def test_nothing_on_the_server_can_be_read_or_written(self):
        home = sample_home()
        for method, path, body in (("GET", "/api/home", None), ("GET", "/api/export", None),
                                   ("PUT", "/api/home", home), ("POST", "/api/import-home", {"home": home}),
                                   ("POST", "/api/save-script", {"script": {}, "home": home}),
                                   ("POST", "/api/pick-folder", {"home": home}),
                                   ("GET", "/../data/dom.db", None)):
            self.assertEqual(self.request(method, path, body)[0], 404, path)
        self.assertFalse(hasattr(self.server, "store"))

    def test_checks_imported_data(self):
        self.assertEqual(self.request("POST", "/api/check-home", {"home": sample_home()})[0], 200)
        self.assertEqual(self.request("POST", "/api/check-home", {"home": {"version": 9}})[0], 400)


@unittest.skipUnless(EDGE, "brak Edge")
class BrowserStoreTests(HostedTestCase):
    def run_page(self, page, *flags):
        """Serves the page next to the application and returns what it left in #out."""
        page = page.encode("utf-8")

        class WithTestPage(HostedHandler):
            """Serves everything under /deimic/ only, like a proxy that strips the prefix."""
            def parse_request(self):
                ready = super().parse_request()
                if ready:
                    inside = self.path.startswith("/deimic/")
                    self.path = self.path.removeprefix("/deimic") if inside else "/outside-the-prefix"
                return ready

            def _static(self, path):
                if path == "/browser-test":
                    return self._reply(200, page, "text/html; charset=utf-8", "default-src 'self' 'unsafe-inline'")
                if path == "/app-under-test":  # the page itself forbids frames
                    return self._reply(200, (ROOT / "web" / "index.html").read_bytes(),
                                       "text/html; charset=utf-8", "default-src 'self' 'unsafe-inline' data:")
                return super()._static(path)

        self.server.RequestHandlerClass = WithTestPage
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            dom = subprocess.run(
                [EDGE, "--headless=new", *(flags or ["--disable-gpu"]), f"--user-data-dir={Path(folder)}/profile",
                 "--virtual-time-budget=40000", "--dump-dom", f"http://127.0.0.1:{self.port}/deimic/browser-test"],
                capture_output=True, text=True, encoding="utf-8", timeout=90).stdout
        out = json.loads(html.unescape(re.search(r'<pre id="out">(.*?)</pre>', dom, re.DOTALL)[1]))
        self.assertNotIn("crash", out)
        return out

    def test_code_and_devices_in_the_editor(self):
        out = self.run_page(CODE_TEST)
        self.assertEqual((out["types"], out["chosen"], out["filled"]), (1, True, True))
        self.assertEqual((out["simulated"], out["ticked"]), (True, [True, True]))
        self.assertEqual(out["many"], ["Urządzenie 1", "Roleta nowa"])
        self.assertIn("Linia 2: brakuje", out["problem"])
        self.assertEqual((out["marked"], out["before"]), ("set_output_on(41 0);", 2))
        self.assertEqual(out["tiles"], [["if", "custom"], ["Urządzenie 0", "Kinkiet"]])
        for part in ("Odtworzono 5 kafelków.", "Dodano: Kinkiet.", "linia 5"):
            self.assertIn(part, out["note"])
        self.assertEqual((out["undone"], out["listed"], out["banner"]), (True, [True] * 3, ""))

    def test_new_room_is_visible_to_devices_at_once(self):
        out = self.run_page(ROOMS_TEST)
        self.assertEqual((out["kept"], out["lists"], out["group"], out["both"]), (True, [True, True], True, True))
        self.assertEqual(out["saved"], [["Urządzenie 0", "Półka"], True, 3, 1])
        self.assertEqual((out["summary"], out["banner"]), (False, ""))

    def test_model_of_the_house(self):
        out = self.run_page(MODEL_TEST, "--use-angle=swiftshader", "--enable-unsafe-swiftshader")
        self.assertEqual(out["states"], ["wyłączone", "otwarta", "włączone", "jedzie w dół, 75 %", True, True])
        self.assertEqual(sorted(out["rooms"])[:2], ["Pokój 0", "Pokój 1"])
        self.assertEqual(out["floors"], [["Wszystkie piętra", "Piętro 1", "Piętro 2"], ["d0,d1", 2], ["d1", 1],
                                         ["d0", 1], ["d0,d1", 2]])
        self.assertEqual((out["touched"], out["simple"], out["again"]), (True, [True, False, True], True))

    def test_options(self):
        out = self.run_page(OPTIONS_TEST)
        self.assertEqual((out["notice"], out["noticed"], out["again"]), ([False, True, False], [True, True], True))
        self.assertEqual(out["menu"], [False, "true", True])
        self.assertEqual(out["file"], ["deimic-urzadzenia.json", "version,kind,devices,places,layout", 100, 12, False])
        self.assertEqual(out["question"], [True, True, False])
        self.assertEqual(out["merged"], [2, 12, 900, "3,0"])
        self.assertEqual((out["privacy"], out["erased"]), (True, True))

    def test_temperature_is_seen_and_changed(self):
        out = self.run_page(TEMPERATURE_TEST)
        self.assertEqual(out["gauges"], ["na dworze °C", "Urządzenie 3 °C", "Urządzenie 7 °C"])
        self.assertEqual(out["before"], ["21", 0, "nie grzeje, 21 °C"])
        self.assertEqual(out["after"], ["21", "18", "18", "nie grzeje, 18 °C", "07:00:00 Urządzenie 3 °C → 18 ✕"])
        self.assertEqual(out["start"], [0, "26"])

    def test_plan_of_the_house(self):
        out = self.run_page(PLAN_TEST)
        self.assertEqual((out["row"], out["crowd"], out["grown"]), ([1, True, True], [2, True, True, True], True))
        self.assertEqual(out["furniture"], [0, 1, 0.8, 2.5, 6, 8])
        self.assertEqual(out["outside"], [1, 1, [True] * 3, True])
        self.assertEqual(out["resized"], [[True, True, True]] * 3)
        self.assertEqual(out["moved"], [True, 0.5, 1, True])
        self.assertEqual(out["slid"], -4)  # exactly at the wall of the first room
        self.assertEqual((out["legal"][0], out["legal"][1]["legal"], out["legal"][1]["z"]), (False, True, 7))
        self.assertTrue(out["inside"]["x"] < 2 and out["inside"]["z"] > -2.5)
        self.assertEqual(out["empty"], 1)

    def test_model_can_be_arranged(self):
        out = self.run_page(ARRANGE_TEST, "--use-angle=swiftshader", "--enable-unsafe-swiftshader")
        self.assertEqual((out["panel"], out["closed"], out["banner"]), ([False, False, 19], True, ""))
        self.assertEqual((out["room"], out["lower"], out["back"]), ([True, 12], True, True))
        self.assertEqual((out["lamp"], out["drawn"]), (["p0", 77, "output", False, 2], True))
        self.assertEqual(out["kitchen"], [1, True, True])
        self.assertEqual((out["chosen"], out["lawn"], out["deleted"]), ("Lampa z mapy", [78, False, True, True], True))
        self.assertEqual(out["picked"], ["Kuchnia", "4 m", True])
        self.assertEqual(out["look"], {"width": 4.5, "depth": 5.5, "wall": "blue", "floor": "slate"})
        self.assertEqual((out["bed"], out["panned"], out["walls"]), (["bed", True, True], True, True))

    def test_library_is_packed_and_cached(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(connection.close)
        connection.request("GET", "/three.core.min.js", headers={"Accept-Encoding": "gzip"})
        response = connection.getresponse()
        body = response.read()
        self.assertEqual((response.getheader("Content-Encoding"), response.getheader("Cache-Control")),
                         ("gzip", "public, max-age=604800"))
        self.assertEqual(gzip.decompress(body), (ROOT / "web" / "three.core.min.js").read_bytes())
        self.assertEqual(self.request("GET", "/three.core.min.js")[1], gzip.decompress(body))

    def test_phone(self):
        out = self.run_page(PHONE_TEST)
        self.assertEqual(out["widths"], [390] * 8)
        self.assertEqual(out["panels"], [[".rail"], [".code"], [".palette"], [".rail"], [".palette"]])
        self.assertEqual((out["arrows"], out["moved"]), (True, True))
        self.assertEqual(out["shared"], ["Test", True, 0])
        self.assertEqual((out["ways"], out["link"]), (["Kopiuj", "Pobierz plik", "WhatsApp", "E-mail"], True))

    def test_hundred_devices_stay_manageable(self):
        out = self.run_page(BIG_HOME_TEST)
        self.assertEqual(out["picked"], ["d1", "d13", "d25", "d37", "d49", "d61", "d73", "d85"])
        self.assertEqual(out["groups"], ["Polecenia", "Rolety"])
        self.assertEqual(out["folded"], [True, 0, ["Logika", "Warunki", "Polecenia"]])
        self.assertEqual(out["hidden"], 0)
        self.assertEqual(out["copied"], [[True, True, True], [False, True, True], [False, True, False]])
        self.assertEqual(out["resized"], 20)
        self.assertEqual((out["prefs"]["groups"], out["prefs"]["codeHidden"]), ([], False))
        self.assertEqual((out["total"], out["homeless"]), (100, 4))
        self.assertGreater(out["words"], 0)
        self.assertLess(out["words"], 100)
        self.assertEqual((out["moved"], out["freed"], out["banner"]), (12, "", ""))
        self.assertEqual((out["single"], out["joined"]), (True, [False, True, True, True]))
        self.assertEqual(out["stages"], [["", "0%", True], ["rgb(127, 0, 0)", "50%", True], ["rgb(255, 0, 0)", "100%", True]])
        self.assertEqual((out["clock"], out["touched"], out["playing"]), ("20:01:00", True, True))
        self.assertEqual((out["reset"], out["pace"]), (["06:00", True], [True] * 3), out["moves"])

    def test_english_and_the_list_of_scripts(self):
        out = self.run_page(LANGUAGE_TEST)
        self.assertEqual((out["start"], out["english"], out["back"]), (["pl", "Skrypty"], ["en", "Options ▾", "en"], "pl"))
        self.assertEqual((out["left"], out["banner"]), ([], ""))
        self.assertEqual(out["rows"], ["Scripts (30) ▾", 30, True])
        self.assertEqual((out["found"], out["closed"], out["outside"]), (["Script 17"], True, True))
        self.assertEqual(out["types"], ["Output (light, socket)", "Input (button, sensor)"])
        self.assertIn("on", out["log"])
        self.assertEqual(out["minutes"], "every … minutes")

    def test_browser_keeps_the_data(self):
        out = self.run_page(BROWSER_TEST.replace("HOME;", json.dumps(sample_home()) + ";", 1))
        self.assertEqual(out["empty"], [0, 0, 900])
        self.assertEqual(out["first"], {"revision": 1})
        self.assertEqual(out["loaded"], len(sample_home()["devices"]))
        self.assertEqual(out["conflict"][0], 409)
        self.assertEqual(out["invalid"][0], 400)
        self.assertEqual(out["badImport"][0], 400)
        self.assertEqual(out["afterFailures"], 1)
        self.assertEqual(out["offline"], {"revision": 2})
        self.assertIn("brak miejsca", out["full"][1])
        self.assertEqual(out["names"], ["deimic-studio.json", "Test.js", "Test.bez-etykiet.js", "Test.min.js"])
        self.assertIn("uszkodzone", out["damaged"][1])
        self.assertEqual(out["recovered"], {"revision": 1})
        command = "set_dimmer_set3x(8, 100, 2000, 60, 2000, 20, 2000);"
        self.assertEqual(out["fullComments"],
                         ["// Test", "// Ustaw kolor rgb na #ff9933 (R 100%, G 60%, B 20%) w 20 s", command])
        self.assertEqual(out["nameComments"], ["// Test", command + " // rgb"])
        self.assertEqual(out["mode"], "names")
        self.assertEqual((out["status"], out["banner"]), ("Zapisano w tej przeglądarce", ""))


if __name__ == "__main__":
    unittest.main()
