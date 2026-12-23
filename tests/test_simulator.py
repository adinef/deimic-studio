"""Runs generated scripts in the simulator inside headless Edge (no Node needed)."""
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from studio import catalog  # noqa: E402
from studio.generator import generate  # noqa: E402
from studio.validation import walk  # noqa: E402
from test_core import sample_home  # noqa: E402

EDGE = next((str(p) for p in (
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
) if p.exists()), shutil.which("msedge"))


def filled_template(index):
    """A template with its empty device fields pointed at the sample devices."""
    home = sample_home()
    script = {"id": "s", **json.loads(json.dumps(catalog.TEMPLATES[index]))}
    slot = 900
    for tile in walk(script["tiles"]):
        for field in catalog.TILES_BY_KIND[tile["kind"]]["fields"]:
            if field["type"] == "device":
                tile["params"][field["name"]] = next(
                    d["id"] for d in home["devices"] if d["type"] in field["deviceTypes"])
            if field["type"] == "devices":
                tile["params"][field["name"]] = [d["id"] for d in home["devices"] if d["type"] in field["deviceTypes"]]
            if field["type"] == "variable":
                tile["params"][field["name"]] = home["variables"][0]["id"]
            if field["type"] == "text" and not tile["params"][field["name"]] and not field["optional"]:
                tile["params"][field["name"]] = "x"
        if tile["kind"] in catalog.SLOT_KINDS:
            tile["params"]["slot"] = slot
            slot += 1
    home["scripts"] = [script]
    return script, home


def environment(home, time="10:00", weather=None, **extra):
    return {"date": "2026-12-23", "time": time, "sunrise": "07:40", "sunset": "15:30",
            "weather": weather or {}, "devices": home["devices"], **extra}


@unittest.skipUnless(EDGE, "brak Edge")
class SimulatorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cases = {}
        for index, template in enumerate(catalog.TEMPLATES):
            script, home = filled_template(index)
            result = generate(script, home)
            errors = [p for p in result["problems"] if p["level"] == "error"]
            assert not errors, (template["name"], errors)
            code = result["variants"]["full"]["code"]
            cases[template["name"]] = [code, environment(home, time="16:00", weather={"temp": 25})]
            cases["min " + template["name"]] = [result["variants"]["min"]["code"], cases[template["name"]][1]]
            if index == 0:
                cases["hot"] = [code, environment(home, weather={"temp": 25})]
                cases["mild"] = [code, environment(home, weather={"temp": 18})]
                cases["noweather"] = [code, environment(home)]
            if template["name"] == "Rolety po zachodzie":
                cases["second"] = [code, environment(home, time="16:05", files={"900": 2026356})]
        for name, value, state in (("half", 50, 4), ("quarter", 25, 5), ("mostly", 80, 1)):
            home = sample_home()
            script = {"id": "s", "name": "x", "tiles": [
                {"id": "t", "kind": "roller_position", "params": {"devices": ["rol"], "value": value, "start": "near"}}]}
            cases[name] = [generate(script, home)["variants"]["min"]["code"], environment(home, states={"rol": state})]
        cases["blink"] = ["var i = 0; while (i < 4) { i = i + 1; set_output_toggle(41, 16); }", environment(sample_home())]
        def period(tiles, trigger, minutes=60, home=None, **extra):
            home = home or sample_home()
            script = {"id": "s", "name": "Skrypt", "tiles": tiles}
            result = generate(script, home)
            assert not [p for p in result["problems"] if p["level"] == "error"], result["problems"]
            return {"period": {**environment(home, places=home["places"], duration=minutes * 60000),
                               "scripts": [{"id": "s", "name": "Skrypt", "code": result["variants"]["plain"]["code"],
                                            "trigger": trigger}], **extra}}

        def simple(kind, tile_id="t", then=None, conditions=None, **params):
            inner = {**({"then": then} if then is not None else {}),
                     **({"conditions": conditions} if conditions is not None else {})}
            return {"id": tile_id, "kind": kind, "params": params, **inner}

        lamp_on = simple("output_on", "a", device="out")
        cases["timer"] = period([simple("output_for", device="out", seconds=60)], {"kind": "every", "minutes": 20})
        cases["daily"] = period([lamp_on], {"kind": "daily", "time": "10:30"})
        cases["colour"] = period([simple("rgb_set", device="rgb", color="#ff0000", fade=20)], {"kind": "start"})
        cases["warming"] = period([simple("if", match="all", conditions=[
            simple("weather", "c", metric="temp", op=">", value=25)], then=[lamp_on])],
            {"kind": "every", "minutes": 10}, weather={"temp": [20, 30]})
        cases["by hand"] = period([simple("if", match="all", conditions=[
            simple("weather", "c", metric="temp", op=">", value=25)], then=[lamp_on])],
            {"kind": "every", "minutes": 10}, weather={"temp": [30, 30, [{"at": 0, "value": 10}, {"at": 1500000, "value": 26}]]})
        hold = [simple("hold", seconds=5, variable="v1", then=[lamp_on])]
        every = {"kind": "every", "minutes": 10}
        cases["repeated"] = period([
            simple("output_on", "a", device="out"), simple("rollers_many", "b", move="down", devices=["rol"]),
            simple("rgb_set", "c", device="rgb", color="#ff0000", fade=20),
            simple("dimmer_set", "d", device="dim", value=40, fade=1),
            simple("log", "e", message="raz"), simple("log", "f", message="dwa"),
            simple("udp", "g", host="10.0.0.2", port=5, data="x", crlf=False)], every, states={"rol": 4},
            touches=[{"at": 1500000, "device": "out", "value": 0}])
        cases["prolonged"] = period([simple("output_for", device="out", seconds=900)], every, minutes=30)
        cases["blinking"] = period([simple("output_toggle", device="out")], every, minutes=20)
        cases["held"] = period(hold, {"kind": "on", "device": "dim"}, touches=[{"at": 1000, "device": "dim", "value": 1}])
        cases["interrupted"] = period(hold, {"kind": "on", "device": "dim"}, touches=[
            {"at": 1000, "device": "dim", "value": 1}, {"at": 2000, "device": "dim", "value": 0},
            {"at": 3000, "device": "dim", "value": 1}])
        cases["roller"] = period([simple("roller_position", devices=["rol"], value=50, start="near")], {"kind": "start"},
                                 states={"rol": 4})
        cases["words"] = period([simple("log", message="sleep(5); it's sleep(1)")], {"kind": "start"})
        cases["endless"] = {"period": {**environment(sample_home(), duration=1000), "scripts": [
            {"id": "s", "name": "x", "code": "while (1) { sleep(0); }", "trigger": {"kind": "start"}}]}}
        cases["broken"] = ["nope(", environment(sample_home())]

        with tempfile.TemporaryDirectory() as folder:
            page = Path(folder) / "page.html"
            page.write_text(
                "<!doctype html><meta charset='utf-8'><pre id='out'></pre>"
                f"<script>{(ROOT / 'web' / 'sim-core.js').read_text(encoding='utf-8')}</script>"
                "<script>let rolls = 0; Math.random = () => 0.3 + (rolls++ % 1000) / 1e6;"  # templates may roll dice
                f"const cases = {json.dumps(cases)};"
                "document.getElementById('out').textContent = encodeURIComponent(JSON.stringify("
                "Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, c.period ? runPeriod(c.period) : runScript(c[0], c[1])]))));"
                "</script>", encoding="utf-8")
            dom = subprocess.run(
                [EDGE, "--headless=new", "--disable-gpu", f"--user-data-dir={folder}/profile",
                 "--dump-dom", page.as_uri()],
                capture_output=True, text=True, encoding="utf-8", timeout=60).stdout
        from urllib.parse import unquote
        cls.results = json.loads(unquote(re.search(r'<pre id="out">(.*?)</pre>', dom, re.DOTALL)[1]))

    def texts(self, case):
        result = self.results[case]
        self.assertIsNone(result["error"], case)
        return [event["text"] for event in result["events"]]

    def test_every_template_runs(self):
        for template in catalog.TEMPLATES:
            with self.subTest(template["name"]):
                self.texts(template["name"])

    def test_minified_scripts_behave_the_same(self):
        for template in catalog.TEMPLATES:
            with self.subTest(template["name"]):
                self.assertEqual(self.texts("min " + template["name"]), self.texts(template["name"]))

    def test_hot_day_lowers_roller_and_lights_lamp(self):
        self.assertEqual(self.texts("hot"), ["Roleta łazienka: w dół", "Lampa w salonie: włączone"])

    def test_mild_day_raises_roller(self):
        self.assertEqual(self.texts("mild"), ["Roleta łazienka: w górę"])

    def test_missing_weather_does_nothing(self):
        self.assertEqual(self.texts("noweather"), [])

    def test_once_per_day_runs_once(self):
        self.assertTrue(self.texts("Rolety po zachodzie"))
        self.assertEqual(self.texts("second"), [])

    def test_partly_open_roller_stops_where_asked(self):
        for name, percent in (("half", 50), ("quarter", 25), ("mostly", 80)):
            self.assertEqual(self.texts(name)[-1], f"Roleta łazienka: stop, otwarta w ok. {percent} %", name)

    def test_loops_run(self):
        self.assertEqual(len(self.texts("blink")), 4)

    def happened(self, case):
        result = self.results[case]
        self.assertIsNone(result["error"], case)
        return [(event["at"] // 1000, event["text"]) for event in result["events"]]

    def test_period_repeats_and_switches_off_by_itself(self):
        on, off = "Lampa w salonie: włączone na 60 s", "Lampa w salonie: wyłączone, minął czas"
        self.assertEqual(self.happened("timer"), [(0, on), (60, off), (1200, on), (1260, off),
                                                  (2400, on), (2460, off), (3600, on)])
        self.assertEqual(self.happened("daily"), [(1800, "Lampa w salonie: włączone")])

    def test_weather_changes_over_the_period(self):
        self.assertEqual([at for at, _ in self.happened("warming")], [2400])
        self.assertEqual([at for at, _ in self.happened("by hand")], [1800])  # 10 °C from the start, 26 °C after 25 minutes

    def test_repeated_commands_are_listed_only_when_they_change_something(self):
        first = ["Lampa w salonie: włączone", "Roleta łazienka: w dół"]
        events = self.happened("repeated")
        self.assertEqual([text for at, text in events if at == 0][:2], first)
        self.assertEqual((len([1 for at, _ in events if at == 0]), [e for e in events if e[0]]), (7, [(1800, first[0])]))
        self.assertEqual({k: len(v) for k, v in self.results["repeated"]["tracks"].items()},
                         {"out": 3, "rol": 1, "rgb": 1, "dim": 1})
        self.assertEqual(self.happened("prolonged"), [(0, "Lampa w salonie: włączone na 900 s")])
        self.assertEqual([at for at, _ in self.happened("blinking")], [0, 600, 1200])

    def test_colour_fades_in(self):
        self.assertEqual(self.results["colour"]["tracks"]["rgb"],
                         [{"at": 0, "from": 0, "to": 100, "until": 20000, "color": [100, 0, 0]}])

    def test_newer_run_interrupts_a_waiting_one(self):
        self.assertEqual(self.happened("held"), [(6, "Lampa w salonie: włączone")])
        self.assertEqual(self.happened("interrupted"), [(8, "Lampa w salonie: włączone")])

    def test_roller_position_is_drawn(self):
        last = self.results["roller"]["tracks"]["rol"][-1]
        self.assertAlmostEqual(last["to"], 50)
        self.assertEqual(self.happened("roller")[-1][1], "Roleta łazienka: stop, otwarta w ok. 50 %")

    def test_text_that_looks_like_waiting_is_left_alone(self):
        self.assertEqual(self.happened("words"), [(0, "Konsola: sleep(5); it's sleep(1)")])

    def test_endless_loop_ends(self):
        self.assertIn("Za dużo kroków", self.results["endless"]["error"])

    def test_syntax_error_is_reported(self):
        self.assertTrue(self.results["broken"]["error"])


if __name__ == "__main__":
    unittest.main()
