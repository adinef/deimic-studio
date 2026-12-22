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
        cases["broken"] = ["nope(", environment(sample_home())]

        with tempfile.TemporaryDirectory() as folder:
            page = Path(folder) / "page.html"
            page.write_text(
                "<!doctype html><meta charset='utf-8'><pre id='out'></pre>"
                f"<script>{(ROOT / 'web' / 'sim-core.js').read_text(encoding='utf-8')}</script>"
                "<script>Math.random = () => 0.3;"  # templates may roll dice
                f"const cases = {json.dumps(cases)};"
                "document.getElementById('out').textContent = encodeURIComponent(JSON.stringify("
                "Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, runScript(c[0], c[1])]))));"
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

    def test_syntax_error_is_reported(self):
        self.assertTrue(self.results["broken"]["error"])


if __name__ == "__main__":
    unittest.main()
