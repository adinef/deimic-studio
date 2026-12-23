"""The way back: code into tiles."""
import copy
import random
import unittest

from test_core import device, sample_home, tile, when

from studio import catalog
from studio.generator import generate
from studio.reader import read_script


def big_home():
    home = sample_home()
    home["devices"] += [
        device("out2", "output", 41, 17), device("rol2", "roller", 11, 2, travelUp=25, travelDown=22),
        device("dim2", "dimmer", 7, 3), device("in", "input", 5, 1), device("rec", "recuperator", 3, 1),
        device("cli", "climate", 4, 1), device("wat", "watering", 6, 1), device("cnt", "counter", 5, 2)]
    home["places"].append({"id": "p2", "label": "Kuchnia", "levelId": 1, "roomId": 4})
    home["variables"].append({"id": "v2", "label": "Tryb", "slot": 2, "persistent": False})
    return home


def plain(tiles, home):
    result = generate({"id": "s", "name": "S", "tiles": tiles}, {**home, "scripts": [{"id": "s", "name": "S", "tiles": tiles}]})
    return result["variants"], [p for p in result["problems"] if p["level"] == "error"]


def outline(tiles):
    """Tiles without ids; the exact shade of a colour is not in the code."""
    return [(t["kind"], {k: v for k, v in t["params"].items()},
             *(outline(t.get(key) or []) for key in ("conditions", "then", "else"))) for t in tiles]


class RoundTripTests(unittest.TestCase):
    """Whatever the generator writes comes back as the same tiles."""

    def setUp(self):
        self.home = big_home()
        self.random = random.Random(7)
        self.count = 0

    def value(self, field):
        kind, pick = field["type"], self.random.choice
        if kind in ("device", "devices"):
            fitting = [d["id"] for d in self.home["devices"] if d["type"] in field["deviceTypes"]]
            return pick(fitting) if kind == "device" else self.random.sample(fitting, min(2, len(fitting)))
        if kind == "number":
            top = min(field["max"], 300)
            low = max(field["min"], -20)
            return self.random.randint(int(max(1, low)) if low > 0 else low, int(top))
        if kind in ("select", "multi"):
            options = [o[0] for o in field["options"]]
            return pick(options) if kind == "select" else sorted(self.random.sample(options, 2))
        return {"weekdays": lambda: sorted(self.random.sample(range(7), self.random.randint(1, 7))),
                "time": lambda: f"{self.random.randint(0, 23):02}:{self.random.randint(0, 59):02}",
                "color": lambda: "#ff9933", "flag": lambda: pick([True, False]),
                "text": lambda: pick(["Zażółć \"gęślą\"", "a\\b", "raz dwa"]),
                "variable": lambda: pick(["v1", "v2"]), "place": lambda: pick(["p1", "p2"]),
                "places": lambda: pick([[], ["p1"], ["p1", "p2"]]), "floors": lambda: pick([[], [1]]),
                "code": lambda: "foo(1);"}[kind]()

    def tile(self, kind, depth=0):
        spec = catalog.TILES_BY_KIND[kind]
        self.count += 1
        params = {f["name"]: self.value(f) for f in spec["fields"]}
        if kind == "sleep_random":
            params["low"], params["high"] = sorted((params["low"], params["high"]))
        if kind in catalog.SLOT_KINDS:
            params["slot"] = 900 + self.count
        if kind == "modbus_write":
            params["device"] = "mod"
        if kind in ("dimmer_wave", "rgb_wave"):
            params["period"] = round(self.random.randint(1, 9) * (0.23 if kind == "dimmer_wave" else 0.76), 4)
        made = {"id": f"t{self.count}", "kind": kind, "params": params}
        for key in spec["containers"]:
            made[key] = self.some(key == "conditions", depth + 1) if key != "else" or self.random.random() < .5 else []
        return made

    def some(self, conditions, depth):
        kinds = [t["kind"] for t in catalog.TILES if (t["category"] == "condition") == conditions
                 and t["kind"] != "custom" and (depth < 3 or not t["containers"])]
        return [self.tile(self.random.choice(kinds), depth) for _ in range(self.random.randint(1, 3))]

    def check(self, tiles, variants=("full", "plain", "min")):
        made, errors = plain(tiles, self.home)
        self.assertEqual(errors, [])
        for variant in variants:
            result = read_script(made[variant]["code"], self.home)
            context = made[variant]["code"]
            self.assertEqual(result["own"], [], context)
            self.assertTrue(result["exact"], context)
            self.assertEqual(result["added"], {"devices": [], "variables": [], "places": []}, context)
            again, errors = plain(result["tiles"], self.home)
            self.assertEqual((again["min"]["code"], errors), (made["min"]["code"], []), context)
        return result["tiles"]

    def test_every_tile_alone(self):
        for spec in catalog.TILES:
            if spec["kind"] == "custom":
                continue
            for _ in range(12):
                one = self.tile(spec["kind"], 2)
                while spec["kind"] == "hours" and one["params"]["start"] == one["params"]["end"]:
                    one = self.tile("hours", 2)
                tiles = [when(one)] if spec["category"] == "condition" else [one]
                with self.subTest(kind=spec["kind"], params=one["params"]):
                    found = self.check(tiles)
                    if not spec["containers"]:
                        back = found[0]["conditions"][0] if spec["category"] == "condition" else found[0]
                        self.assertEqual(back["kind"], one["kind"])

    def test_random_scripts(self):
        for number in range(250):
            with self.subTest(number=number):
                self.check(self.some(False, 0))

    def test_the_same_tiles_come_back(self):
        tiles = [
            when(tile("weather", "c", {"value": 25}), tile("hours", "d"), tile("weekdays", "e"), match="any",
                 then=[tile("rollers_many", "f", {"devices": ["rol", "rol2"]}), tile("sleep", "g", {"seconds": 2.5})],
                 otherwise=[tile("output_on", "h", {"device": "out"})]),
            tile("roller_position", "i", {"devices": ["rol", "rol2"], "value": 30, "start": "up"}),
            tile("repeat", "j", {"count": 4}, then=[tile("rgb_set", "k", {"device": "rgb", "color": "#ff9933", "fade": 20})]),
            tile("hold", "l", {"seconds": 2, "variable": "v2"}, then=[tile("stop", "m")]),
        ]
        self.assertEqual(outline(self.check(tiles)), outline(tiles))

    def test_templates(self):
        for template in catalog.TEMPLATES:
            tiles = copy.deepcopy(template["tiles"])

            def complete(items):
                for item in items or []:
                    for field in catalog.TILES_BY_KIND[item["kind"]]["fields"]:
                        if field["type"] in ("device", "devices", "variable", "place") and not item["params"].get(field["name"]):
                            item["params"][field["name"]] = self.value(field)
                    if item["kind"] in catalog.SLOT_KINDS:
                        self.count += 1
                        item["params"]["slot"] = 900 + self.count
                    for key in ("conditions", "then", "else"):
                        complete(item.get(key))
            complete(tiles)
            with self.subTest(template=template["name"]):
                self.check(tiles)


class HandWrittenTests(unittest.TestCase):
    def read(self, code, home=None):
        return read_script(code, home or big_home())

    def kinds(self, code):
        return [t["kind"] for t in self.read(code)["tiles"]]

    def condition(self, text):
        result = self.read(f"if ({text}) {{ set_output_on(41, 16); }}")
        self.assertEqual(result["own"], [], text)
        block = result["tiles"][0]
        return block["params"]["match"], [(c["kind"], c["params"]) for c in block["conditions"]]

    def test_loose_style_is_understood(self):
        result = self.read("""
            // noc
            if (get_hr() >= 22 || get_hr() < 6) set_output_on(41, 16)
            else if (!get_light()) { set_roller_down(11, 1); }
            for (var i = 0; i < 3; i++) { set_output_toggle(41, 17); sleep(1); }
        """)
        first, second = result["tiles"]
        self.assertEqual(first["conditions"][0]["params"], {"start": "22:00", "end": "06:00"})
        self.assertEqual(first["else"][0]["conditions"][0]["params"], {"light": 0})
        self.assertEqual((second["kind"], second["params"]), ("repeat", {"count": 3}))
        self.assertEqual((result["own"], result["exact"]), ([], False))

    def test_conditions(self):
        weather = ("weather", {"metric": "temp", "op": ">", "value": 25})
        self.assertEqual(self.condition("25 < get_weather_temp()"), ("all", [weather]))
        self.assertEqual(self.condition("get_weather_temp() > 25 && get_wday() != 0 && get_wday() != 6"),
                         ("all", [weather, ("weekdays", {"days": [1, 2, 3, 4, 5]})]))
        self.assertEqual(self.condition("get_hr() == 7"), ("all", [("hours", {"start": "07:00", "end": "08:00"})]))
        self.assertEqual(self.condition("get_output(41, 16) || get_global(2) == 3")[0], "any")

    def test_or_inside_and_becomes_a_nested_block(self):
        result = self.read("if (get_light() == 0 && (get_output(41, 16) == 1 || get_global(2) == 3)) { return; }")
        outer = result["tiles"][0]
        inner = outer["then"][0]
        self.assertEqual((outer["params"]["match"], inner["params"]["match"], result["own"]), ("all", "any", []))
        self.assertEqual(inner["then"][0]["kind"], "stop")

    def test_unknown_things_are_added_once(self):
        added = self.read("set_output_on(9, 9); set_output_off(9, 9); set_global(77, 1);"
                          "if (get_temperature_room(2, 5) > 20) { set_dimmer_set(1, 1, 50, 100); }")["added"]
        self.assertEqual([(d["type"], d["address"], d["number"], d["label"]) for d in added["devices"]],
                         [("output", 9, 9, "Wyjście 9, 9"), ("dimmer", 1, 1, "Ściemniacz 1, 1")])
        self.assertEqual([(v["slot"], v["persistent"]) for v in added["variables"]], [(77, False)])
        self.assertEqual([(p["levelId"], p["roomId"]) for p in added["places"]], [(2, 5)])

    def test_code_without_a_tile_is_kept(self):
        result = self.read("set_output_on(41, 16);\nvar v1 = get_serial();\nif (v1 > 5) {\n  foo(v1); // po co\n}\nsleep(3);")
        self.assertEqual([t["kind"] for t in result["tiles"]], ["output_on", "custom", "sleep"])
        self.assertEqual(result["own"], [{"line": 2, "code": "var v1_ = get_serial();\nif (v1_ > 5) {\n  foo(v1_); // po co\n}"}])

    def test_nothing_is_added_for_code_that_stays_as_it_is(self):
        result = self.read("if (get_output(9, 9) == 1 && foo()) { set_output_on(9, 8); }")
        self.assertEqual((self.kinds("foo();"), result["added"]["devices"]), (["custom"], []))

    def test_a_variable_used_later_keeps_its_code(self):
        self.assertEqual(self.kinds("var t = get_weather_temp(); if (t > 5) { return; } printstr(\"\" + t);"), ["custom"])
        self.assertEqual(self.kinds("var i = 0; while (i < 3) { i = i + 1; foo(i); }"), ["custom"])
        self.assertEqual(self.kinds("for (var i = 0; i < 3; i++) { if (get_light() == 1) { break; } }"), ["custom"])

    def test_errors_say_where(self):
        for code, line, part in (("set_output_on(41, 16);\nset_output_on(41 16);", 2, "brakuje „,” lub „)”"),
                                 ("if (get_light() == 1) {\n  sleep(1);\n", 2, "brakuje „}”"),
                                 ("sleep(1);\n\nlet a = 1;", 3, "nowszy JavaScript"),
                                 ("printstr(\"a);", 1, "niezamknięty napis"),
                                 ("}", 1, "nie spodziewam się tu „}”"), ("var = 5;", 1, "nazwa"),
                                 ("ala ma kota", 1, "brakuje średnika"), ("if (1) { sleep(1) sleep(2) }", 1, "średnika")):
            with self.subTest(code=code), self.assertRaises(ValueError) as caught:
                self.read(code)
            self.assertIn(f"Linia {line}: ", str(caught.exception))
            self.assertIn(part, str(caught.exception))
        with self.assertRaises(ValueError):
            self.read("// tylko komentarz")
        with self.assertRaises(ValueError):
            self.read("(" * 5000)
        with self.assertRaises(ValueError):
            self.read("foo(" + "+".join(["1"] * 3000) + ");")


if __name__ == "__main__":
    unittest.main()
