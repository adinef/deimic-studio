import copy
import http.client
import json
import re
import sqlite3
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from studio import catalog, importer  # noqa: E402
from studio.exporter import file_stem, save_script  # noqa: E402
from studio.generator import generate  # noqa: E402
from studio.minify import minify  # noqa: E402
from studio.validation import check_block  # noqa: E402
from studio.server import create_server  # noqa: E402
from studio.store import EMPTY_HOME, ConflictError, Store, StoreError, check_shape  # noqa: E402


def device(device_id, kind, address, number, **extra):
    return {"id": device_id, "label": extra.pop("label", device_id), "type": kind,
            "address": address, "number": number, **extra}


def sample_home():
    home = copy.deepcopy(EMPTY_HOME)
    home["places"] = [{"id": "p1", "label": "Salon", "levelId": 1, "roomId": 3}]
    home["devices"] = [
        device("out", "output", 41, 16, label="Lampa w salonie"),
        device("rol", "roller", 11, 1, label="Roleta łazienka", travelUp=20, travelDown=18),
        device("dim", "dimmer", 7, 2),
        device("rgb", "rgb", 8, 0),
        device("heat", "heating", 9, 4),
        device("note", "notification", 0, 2),
        device("zone", "sonos", 0, 0, zone="Kuchnia"),
        device("mod", "modbus", 0, 1, registerType=3),
        device("ro", "modbus", 0, 2, registerType=2),
    ]
    home["variables"] = [{"id": "v1", "label": "Urlop", "slot": 1, "persistent": True}]
    return home


def tile(kind, tile_id="t", params=None, **containers):
    defaults = {f["name"]: f.get("default", "") for f in catalog.TILES_BY_KIND[kind]["fields"]}
    return {"id": tile_id, "kind": kind, "params": {**defaults, **(params or {})}, **containers}


def tile_of(definition, tile_id, params):
    return {"id": tile_id, "kind": "user_" + definition["id"], "params": params}


def run(tiles, home=None, comments=None):
    home = home or sample_home()
    if comments:
        home["settings"]["commentMode"] = comments
    script = {"id": "s", "name": "Upał", "tiles": tiles}
    home["scripts"] = [script]
    return generate(script, home)


def code_of(tiles, **options):
    result = run(tiles, **options)
    errors = [p for p in result["problems"] if p["level"] == "error"]
    assert not errors, errors
    return result["variants"]["full" if options.get("comments") else "plain"]["code"]


def when(*conditions, match="all", then=None, otherwise=None):
    return tile("if", "if", {"match": match}, conditions=list(conditions),
                then=then if then is not None else [tile("output_on", "a", {"device": "out"})],
                **{"else": otherwise or []})


class ActionTests(unittest.TestCase):
    def check(self, kind, params, expected):
        self.assertEqual(code_of([tile(kind, params=params)]), expected)

    def test_units_are_converted_from_seconds(self):
        self.check("output_for", {"device": "out", "seconds": 60}, "set_output_set(41, 16, 0, 600, 0);")
        self.check("dimmer_set", {"device": "dim", "value": 50, "fade": 1}, "set_dimmer_set(7, 2, 50, 100);")
        self.check("dimmer_for", {"device": "dim", "value": 70, "fade": 0.5, "hold": 120},
                   "set_dimmer_settime(7, 2, 70, 50, 120);")
        self.check("water_block", {"hours": 24}, "set_water_block(get_time_t() + 86400);")
        self.check("sleep", {"seconds": 2}, "sleep(2);")
        self.check("sleep", {"seconds": 0.5}, "msleep(500);")

    def test_rgb_colour_becomes_percentages(self):
        self.check("rgb_set", {"device": "rgb", "color": "#ff0080", "fade": 1},
                   "set_dimmer_set3x(8, 100, 100, 0, 100, 50, 100);")

    def test_group_masks_follow_the_manual(self):
        self.check("group_rollers",
                   {"move": "down", "groups": [1, 2, 4], "floors": [], "rooms": [], "directions": [0, 1, 7]},
                   "set_roller_groupdown(22, 0xFFFFFFFE, 0xFFFFFFFE, 131);")
        self.check("group_lights", {"groups": [1, 4, 5], "value": 0, "floors": [1], "rooms": ["p1"]},
                   "set_group(50, 2, 8, 0xFF, 0);")

    def test_texts_are_escaped(self):
        code = code_of([tile("notify_text", params={"device": "note", "title": 'a"b', "message": "x\ny\\"})])
        self.assertEqual(code, 'notification_send_text(2, "a\\"b", "x\\ny\\\\");')

    def test_sonos_say(self):
        self.check("sonos_say", {"device": "zone", "message": "Cześć", "language": "pl", "volume": 0},
                   'send_udp("127.0.0.1", 5010, "sonos;;say;;Kuchnia;;Cześć;;pl;;0");')

    def test_modbus_and_variables(self):
        self.check("modbus_write", {"device": "mod", "value": 5}, "set_modbus_register(0, 1, 3, 5);")
        self.check("variable_set", {"variable": "v1", "operation": "add", "value": 1},
                   "set_global_file(1, get_global_file(1) + 1);")

    def test_comments_are_plain_ascii(self):
        code = code_of([tile("roller_down", params={"device": "rol"})], comments="names")
        self.assertEqual(code, "// Upal\nset_roller_down(11, 1); // Roleta lazienka")

    def test_full_comments_say_what_each_tile_does(self):
        code = code_of([
            tile("rgb_set", "a", {"device": "rgb", "color": "#ff9933", "fade": 20}),
            when(tile("weekdays", "c"), tile("temperature", "d", {"device": "heat", "op": "<", "value": 19.5}),
                 then=[tile("sleep", "e", {"seconds": 2})], otherwise=[tile("stop", "f")]),
            tile("group_lights", "g", {"groups": [1, 5], "value": 0, "rooms": ["p1"]}),
        ], comments="full")
        self.assertEqual(code, "\n".join([
            "// Upal",
            "// Ustaw kolor rgb na #ff9933 (R 100%, G 60%, B 20%) w 20 s",
            "set_dimmer_set3x(8, 100, 2000, 60, 2000, 20, 2000);",
            "// Jezeli: Dzien to pn, wt, sr, cz, pt ORAZ Temperatura heat mniej niz 19.5 C",
            "var v1 = get_temperature(9, 4);",
            "if (v1 != -100) {",
            "  if ((get_wday() >= 1 && get_wday() <= 5) && v1 < 19.5) {",
            "    // Czekaj 2 s",
            "    sleep(2);",
            "  } else {",
            "    // W przeciwnym razie",
            "    // Zakoncz skrypt",
            "    return;",
            "  }",
            "}",
            "// Ustaw grupe Swiatla, LED na 0 %, pietra: wszystkie, pokoje: Salon",
            "set_group(34, 0xFFFFFFFE, 8, 0xFF, 0);",
        ]))

    def test_full_comments_are_the_default_and_never_reach_other_variants(self):
        home = sample_home()
        home["settings"]["comments"] = True  # left by an early version
        variants = run([tile("output_on", params={"device": "out"})], home)["variants"]
        self.assertIn("// Wlacz Lampa w salonie\n", variants["full"]["code"])
        self.assertEqual(len(variants["full"]["lineMap"]), variants["full"]["code"].count("\n") + 1)
        self.assertEqual(variants["plain"]["code"], "set_output_on(41, 16);")
        self.assertNotIn("//", variants["min"]["code"])

    def test_user_text_cannot_leave_the_comment(self):
        for text in ("a\nset_output_on(1, 1);", "a\u2028b\r\nc", "x" * 200):
            code = code_of([tile("notify_text", params={"device": "note", "title": "t", "message": text})],
                           comments="full")
            self.assertEqual(len(code.splitlines()), 3)
            self.assertLess(len(code.splitlines()[1]), 120)

    def test_partly_open_roller_starts_from_an_end(self):
        home = sample_home()
        home["devices"].append(device("rol2", "roller", 11, 2, travelUp=30, travelDown=28.5))
        code = code_of([tile("roller_position", params={"devices": ["rol", "rol2"], "value": 50})], home=home)
        self.assertEqual(code, "\n".join([
            "if (get_roller(11, 1) != 5) {", "  set_roller_down(11, 1);", "}",
            "if (get_roller(11, 2) != 5) {", "  set_roller_down(11, 2);", "}",
            "var w1 = 0;",
            "while ((get_roller(11, 1) != 5 || get_roller(11, 2) != 5) && w1 < 34) {",
            "  sleep(1);", "  w1 = w1 + 1;", "}", "sleep(1);",
            "set_roller_up(11, 1);", "set_roller_up(11, 2);",
            "msleep(10000);", "set_roller_stop(11, 1);", "msleep(5000);", "set_roller_stop(11, 2);",
        ]))
        nearer_top = code_of([tile("roller_position", params={"devices": ["rol"], "value": 75})])
        self.assertIn("get_roller(11, 1) != 4", nearer_top)
        self.assertTrue(nearer_top.endswith("set_roller_down(11, 1);\nmsleep(4500);\nset_roller_stop(11, 1);"))
        self.check("roller_position", {"devices": ["rol"], "value": 100}, "set_roller_up(11, 1);")
        self.check("roller_position", {"devices": ["rol"], "value": 0}, "set_roller_down(11, 1);")

    def test_new_device_tiles_follow_the_manual(self):
        self.check("output_later", {"device": "out", "delay": 30, "seconds": 120}, "set_output_set(41, 16, 300, 1200, 0);")
        self.check("dimmer_wave", {"device": "dim", "period": 1.15}, "set_dimmer_wave(7, 2, 5);")
        self.check("roller_button", {"device": "rol", "mode": "upstop"}, "set_roller_upstop(11, 1);")
        self.check("roller_vent", {"device": "rol", "seconds": 5},
                   "if (get_roller(11, 1) == 5) {\n  set_roller_up(11, 1);\n  sleep(5);\n  set_roller_stop(11, 1);\n}")
        self.check("dimmer_step", {"device": "dim", "direction": "down", "step": 20, "fade": 1},
                   "var v1 = get_dimmer(7, 2);\nif (v1 != -1) {\n  set_dimmer_set(7, 2, Math.max(0, v1 - 20), 100);\n}")
        self.check("roller_tilt", {"device": "rol", "count": 3, "pulse": 50},
                   "var i1 = 0;\nwhile (i1 < 3) {\n  i1 = i1 + 1;\n  set_roller_up(11, 1);\n  msleep(50);\n"
                   "  set_roller_stop(11, 1);\n  msleep(100);\n}")

    def test_loop_reads_conditions_in_every_round(self):
        loop = tile("while", "w", {"limit": 5}, conditions=[tile("output_state", "c", {"device": "out"})],
                    then=[tile("sleep", "s")])
        self.assertEqual(code_of([loop]), "\n".join([
            "var i1 = 0;", "var g2 = 1;", "while (g2 == 1 && i1 < 5) {", "  i1 = i1 + 1;", "  g2 = 0;",
            "  var v3 = get_output(41, 16);", "  if (v3 != -1) {", "    if (v3 == 1) {", "      g2 = 1;",
            "      sleep(1);", "    }", "  }", "}"]))

    def test_every_action_tile_generates_code(self):
        home = sample_home()
        home["devices"] += [device(k, k, 1, 1, registerType=3, zone="Z")
                            for k in ("recuperator", "climate", "watering")]
        for spec in catalog.TILES:
            if spec["category"] != "action" and spec["kind"] not in ("sleep", "sleep_random", "stop"):
                continue
            params = {}
            for field in spec["fields"]:
                if field["type"] == "device":
                    params[field["name"]] = next(d["id"] for d in home["devices"]
                                                 if d["type"] in field["deviceTypes"])
                elif field["type"] == "devices":
                    params["devices"] = [d["id"] for d in home["devices"]
                                         if d["type"] in field["deviceTypes"] and d["id"] != "roller"]
                elif field["type"] == "variable":
                    params["variable"] = "v1"
                elif field["type"] == "text" and not field["default"]:
                    params[field["name"]] = "x"
                elif field["type"] == "code":
                    params["code"] = "printnum(1);"
                elif field["type"] in ("floors", "places"):
                    params[field["name"]] = []
            with self.subTest(spec["kind"]):
                self.assertTrue(code_of([tile(spec["kind"], params=params)], home=copy.deepcopy(home)))
                comment = code_of([tile(spec["kind"], params=params)], home=copy.deepcopy(home),
                                  comments="full").split("\n")[1]
                self.assertRegex(comment, r"^// \w[^{}]*$")


class ConditionTests(unittest.TestCase):
    def test_every_condition_tile_generates_code(self):
        home = sample_home()
        home["devices"] += [device(k, k, 1, 1) for k in ("roller2", "input", "recuperator", "counter", "watering")
                            if k != "roller2"]
        for spec in catalog.TILES:
            if spec["category"] != "condition":
                continue
            params = {}
            for field in spec["fields"]:
                if field["type"] == "device":
                    params["device"] = next(d["id"] for d in home["devices"] if d["type"] in field["deviceTypes"])
                elif field["type"] == "devices":
                    params["devices"] = [d["id"] for d in home["devices"] if d["type"] in field["deviceTypes"]]
                elif field["type"] == "variable":
                    params["variable"] = "v1"
                elif field["type"] == "place":
                    params["place"] = "p1"
            with self.subTest(spec["kind"]):
                self.assertIn("if (", code_of([when(tile(spec["kind"], "c", params))], home=copy.deepcopy(home)))

    def test_months_can_cross_the_new_year(self):
        summer = code_of([when(tile("months", "c", {"start": 6, "end": 8}))])
        self.assertIn("get_yday() >= 151 && get_yday() < 243", summer)
        winter = code_of([when(tile("months", "c", {"start": 11, "end": 2}))])
        self.assertIn("get_yday() >= 304 || get_yday() < 59", winter)

    def test_state_of_many_devices(self):
        code = code_of([when(tile("many_state", "c", {"devices": ["heat", "dim"], "match": "any"}),
                             tile("daylight", "d"))])
        self.assertIn("if ((v1 == 1 || v2 > 0) && get_light() == 1) {", code)

    def test_hours_over_midnight_use_or(self):
        code = code_of([when(tile("hours", "c", {"start": "22:00", "end": "06:00"}))])
        self.assertIn(">= 1320 || get_hr() * 60 + get_min() < 360", code)

    def test_failed_reading_skips_else_branch_too(self):
        code = code_of([when(tile("weather", "c"), then=[tile("roller_down", "a", {"device": "rol"})],
                             otherwise=[tile("roller_up", "b", {"device": "rol"})])])
        self.assertEqual(code, "\n".join([
            "var v1 = get_weather_temp();",
            "if (v1 != -100) {",
            "  if (v1 > 22) {",
            "    set_roller_down(11, 1);",
            "  } else {",
            "    set_roller_up(11, 1);",
            "  }",
            "}",
        ]))

    def test_failed_reading_rules_out_only_its_own_condition_when_any_is_enough(self):
        code = code_of([when(tile("daylight", "c"), tile("weather", "d"), match="any",
                             then=[tile("roller_down", "a", {"device": "rol"})],
                             otherwise=[tile("roller_up", "b", {"device": "rol"})])])
        self.assertEqual(code, "\n".join([
            "var v1 = get_weather_temp();",
            "if (get_light() == 1 || (v1 != -100 && v1 > 22)) {",
            "  set_roller_down(11, 1);",
            "} else {",
            "  if (v1 != -100) {",
            "    set_roller_up(11, 1);",
            "  }",
            "}",
        ]))

    def test_compound_conditions_are_parenthesised(self):
        code = code_of([when(tile("weekdays", "c"), tile("hours", "d"), match="any")])
        self.assertIn("if ((get_wday() >= 1 && get_wday() <= 5) || (get_hr()", code)

    def test_percent_weather_is_scaled(self):
        code = code_of([when(tile("weather", "c", {"metric": "humidity", "value": 60}))])
        self.assertIn("v1 > 0.6", code)


class ProblemTests(unittest.TestCase):
    def test_missing_device_blocks_the_tile(self):
        result = run([tile("output_on", "a")])
        self.assertEqual([(p["tileId"], p["field"]) for p in result["problems"]], [("a", "device")])
        self.assertIn("// ! pominieto", result["variants"]["plain"]["code"])

    def test_broken_condition_skips_whole_if(self):
        result = run([when(tile("output_state", "c"))])
        self.assertNotIn("set_output_on", result["variants"]["plain"]["code"])

    def test_partial_opening_needs_travel_times(self):
        home = sample_home()
        home["devices"].append(device("bare", "roller", 11, 3, label="Bez czasu"))
        half = tile("roller_position", "a", {"devices": ["rol", "bare"], "value": 50})
        messages = [p["message"] for p in run([half], home)["problems"]]
        self.assertEqual(messages, ["Wpisz czasy przejazdu w zakładce Urządzenia: Bez czasu"])
        self.assertEqual(run([tile("roller_position", "a", {"devices": ["bare"], "value": 0})], home)["problems"], [])

    def test_device_lists_are_checked(self):
        for wrong in ([], ["nope"], ["out", "out"], ["rol"], "out", [["out"]]):
            self.assertTrue(run([tile("outputs_many", "a", {"devices": wrong})])["problems"], wrong)

    def test_loop_without_a_pause_is_a_warning(self):
        loop = tile("while", "w", conditions=[tile("daylight", "c")], then=[tile("output_on", "a", {"device": "out"})])
        self.assertEqual([p["level"] for p in run([loop])["problems"]], ["warning"])

    def test_injection_through_select_is_rejected(self):
        result = run([when(tile("weather", "c", {"op": "> 0 || true ||"}))])
        self.assertTrue(result["problems"])
        self.assertNotIn("true", result["variants"]["plain"]["code"])

    def test_read_only_register_cannot_be_written(self):
        self.assertTrue(run([tile("modbus_write", "a", {"device": "ro", "value": 1})])["problems"])

    def test_length_limit(self):
        for size in (4095, 4096):
            result = run([tile("custom", params={"code": "x" * size})])
            self.assertEqual(result["limit"], 4095)
            self.assertEqual(result["variants"]["plain"]["length"], size)
            self.assertEqual(result["problems"], [])  # over the limit is shown, not an error

    def test_duplicate_slot_is_reported(self):
        inner = [tile("output_on", "a", {"device": "out"})]
        result = run([tile("once_per_day", "x", {"slot": 900}, then=inner),
                      tile("throttle", "y", {"slot": 900}, then=inner)])
        self.assertEqual({p["tileId"] for p in result["problems"]}, {"x", "y"})

    def test_once_per_day(self):
        code = code_of([tile("once_per_day", "x", {"slot": 900},
                             then=[tile("output_on", "a", {"device": "out"})])])
        self.assertEqual(code.split("\n")[1:3], ["if (get_global_file(900) != d1) {",
                                                  "  set_global_file(900, d1);"])

    def test_line_map_matches_lines(self):
        result = run([when(tile("weather", "c"))])
        for name in ("full", "plain"):
            variant = result["variants"][name]
            self.assertEqual(len(variant["lineMap"]), len(variant["code"].split("\n")))
            self.assertIn("a", variant["lineMap"])


class MinifyTests(unittest.TestCase):
    def test_removes_comments_and_layout(self):
        self.assertEqual(minify('// x\nif (a > 1) {\n  f("a  // b"); // y\n} else {\n  g();\n}\nh();'),
                         'if(a>1){f("a  // b")}else{g()}h();')

    def test_keeps_line_breaks_that_act_as_semicolons(self):
        self.assertEqual(minify("var a = 1\nvar b = a\nreturn\nb"), "var a=1\nvar b=a\nreturn\nb")
        self.assertEqual(minify("var o = {}\nf()"), "var o={}\nf()")

    def test_keeps_needed_spaces_and_empty_statements(self):
        self.assertEqual(minify("x = a - -b + +c"), "x=a- -b+ +c")
        self.assertEqual(minify("{ while (f()); }"), "{while(f());}")
        self.assertEqual(minify("s = x.split(/ ; /)"), "s=x.split(/ ; /)")

    def test_unreadable_code_is_left_alone(self):
        self.assertEqual(minify('f("abc'), 'f("abc')

    def test_variants(self):
        result = run([tile("roller_down", "a", {"device": "rol"})])
        self.assertEqual(result["variants"]["min"]["code"], "set_roller_down(11,1);")
        lengths = [result["variants"][k]["length"] for k in ("full", "plain", "min")]
        self.assertEqual(lengths, sorted(lengths, reverse=True))


def block(category, code, params=()):
    return {"id": "b1", "name": "Mój blok", "category": category, "code": code, "params": list(params)}


class UserBlockTests(unittest.TestCase):
    def home(self, definition):
        home = sample_home()
        home["customTiles"] = [definition]
        return home

    def test_action_with_parameters(self):
        definition = block("action", "set_output_on({{lamp}});\nsleep({{czas}});\nprintstr({{msg}}); x({{lamp.address}});", [
            {"name": "lamp", "type": "device", "deviceType": "output"},
            {"name": "czas", "type": "number"}, {"name": "msg", "type": "text"}])
        params = {"p_lamp": "out", "p_czas": 3, "p_msg": "a\"b {{czas}}"}
        code = code_of([tile_of(definition, "a", params)], home=self.home(definition), comments="names")
        self.assertEqual(code.split("\n")[1:], ["// Moj blok", "set_output_on(41, 16);", "sleep(3);",
                                                 'printstr("a\\"b {{czas}}"); x(41);'])

    def test_condition(self):
        definition = block("condition", "get_output({{o}}) == 1 || get_hr() > 8",
                           [{"name": "o", "type": "device", "deviceType": "output"}])
        code = code_of([when(tile_of(definition, "c", {"p_o": "out"}), tile("daylight", "d", {"light": 1}))],
                       home=self.home(definition))
        self.assertIn("if ((get_output(41, 16) == 1 || get_hr() > 8) && get_light() == 1) {", code)

    def test_broken_blocks_are_rejected(self):
        for definition in (block("action", "if (x) {"), block("condition", "a(); b()"),
                           block("action", "f({{missing}})"), block("action", 'f("x)'), block("condition", "1 // x")):
            with self.subTest(definition["code"]):
                self.assertTrue(check_block(definition))


class ExporterTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def script(self, name, script_id="s1", tiles=None):
        return {"id": script_id, "name": name, "tiles": tiles or [tile("output_on", "a", {"device": "out"})]}

    def save(self, script, **settings):
        home = sample_home()
        home["scripts"] = [script]
        home["settings"].update(settings)
        return save_script(script, home, self.root)

    def test_default_folder_is_next_to_the_application(self):
        saved = self.save(self.script("Upał: salon/góra"))
        self.assertEqual(Path(saved["folder"]), self.root / "scripts")
        self.assertEqual([f["name"] for f in saved["files"]],
                         ["Upal-salon-gora.js", "Upal-salon-gora.bez-etykiet.js", "Upal-salon-gora.min.js"])
        self.assertEqual((self.root / "scripts" / "Upal-salon-gora.min.js").read_text(encoding="utf-8"),
                         "set_output_on(41,16);")

    def test_chosen_folder_and_hostile_names(self):
        chosen = self.root / "moje"
        saved = self.save(self.script("../../CON"), scriptsDir=str(chosen))
        self.assertTrue((chosen / saved["files"][0]["name"]).exists())
        self.assertEqual(saved["files"][0]["name"], "skrypt-CON.js")

    def test_twins_do_not_overwrite_each_other(self):
        twins = [self.script("Upał", "s1"), self.script("upal", "s2")]
        self.assertNotEqual(file_stem(twins[0], twins).lower(), file_stem(twins[1], twins).lower())

    def test_broken_script_is_not_written(self):
        with self.assertRaises(ValueError):
            self.save(self.script("x", tiles=[tile("output_on", "a")]))
        self.assertFalse((self.root / "scripts").exists())


class ImporterTests(unittest.TestCase):
    def test_reads_configurator_code(self):
        code = ("set_roller_down(11, 1); set_output_on(41,16);\nset_output_off(41, 16);"
                "set_roller_groupup(1, 2, 3, 4); get_modbus_register(0, 5, 3)[0]; notification_send(2);")
        self.assertEqual([(d["type"], d["address"], d["number"]) for d in importer.find_devices(code)],
                         [("roller", 11, 1), ("output", 41, 16), ("modbus", 0, 5), ("notification", 0, 2)])

    def test_skips_known_devices(self):
        self.assertEqual(importer.find_devices("set_output_on(41, 16)", sample_home()["devices"]), [])


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.store = Store(Path(self.folder.name) / "dom.db")

    def test_round_trip_and_conflict(self):
        home = sample_home()
        self.assertEqual(self.store.save(home), 1)
        self.assertEqual(self.store.load()["devices"], home["devices"])
        with self.assertRaises(ConflictError):
            self.store.save(home)
        self.assertEqual(self.store.save({**home, "revision": 1}), 2)
        self.assertTrue(self.store.backup.exists())

    def test_everything_survives_the_database(self):
        home = sample_home()
        home["scripts"] = [{"id": "s1", "name": "Upał", "runNote": "co 15 min",
                            "tiles": [tile("output_on", "a", {"device": "out"})]}]
        home["customTiles"] = [block("action", "f({{n}});", [{"name": "n", "type": "number", "label": "ile"}])]
        home["settings"]["scriptsDir"] = "C:/Skrypty żółte"
        self.store.save(home)
        loaded = Store(self.store.path).load()
        self.assertEqual(loaded, {**home, "revision": 1})

    def test_devices_are_rows(self):
        self.store.save(sample_home())
        with closing(sqlite3.connect(self.store.path)) as connection:
            row = connection.execute("SELECT label, address, number FROM devices WHERE id = 'out'").fetchone()
        self.assertEqual(row, ("Lampa w salonie", 41, 16))

    def test_old_json_is_imported_once_and_kept(self):
        legacy = self.store.path.with_suffix(".json")
        content = json.dumps({**sample_home(), "revision": 7})
        legacy.write_text(content, encoding="utf-8")
        self.assertEqual(self.store.load()["revision"], 7)
        self.store.save({**self.store.load(), "devices": []})
        self.assertEqual(Store(self.store.path).load()["devices"], [])
        self.assertEqual(legacy.read_text(encoding="utf-8"), content)

    def test_old_data_without_blocks_loads(self):
        home = sample_home()
        del home["customTiles"]
        self.store.path.with_suffix(".json").write_text(json.dumps(home), encoding="utf-8")
        self.assertEqual(self.store.load()["customTiles"], [])

    def test_broken_file_is_never_replaced(self):
        self.store.path.write_bytes(b"not a database, just some text" * 10)
        content = self.store.path.read_bytes()
        with self.assertRaises(StoreError):
            self.store.load()
        with self.assertRaises(StoreError):
            self.store.save(sample_home())
        self.assertEqual(self.store.path.read_bytes(), content)

    def test_import_replaces_everything_and_keeps_a_backup(self):
        self.store.save(sample_home())
        other = copy.deepcopy(EMPTY_HOME)
        self.assertEqual(self.store.replace(other), 2)
        self.assertEqual(self.store.load()["devices"], [])
        self.assertEqual(len(Store(self.store.backup).load()["devices"]), len(sample_home()["devices"]))

    def test_bad_import_changes_nothing(self):
        self.store.save(sample_home())
        bad = sample_home()
        bad["scripts"] = [{"id": "s", "name": "x", "tiles": [{"kind": "stop"}]}]
        with self.assertRaises(StoreError):
            self.store.replace(bad)
        self.assertEqual(self.store.load()["revision"], 1)


class TravelTimeTests(unittest.TestCase):
    def test_older_database_gains_the_columns(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "dom.db"
            Store(path).save(sample_home())
            with closing(sqlite3.connect(path)) as connection, connection:
                connection.execute("ALTER TABLE devices DROP COLUMN travel_up")
                connection.execute("ALTER TABLE devices DROP COLUMN travel_down")
            home = Store(path).load()
            self.assertEqual(len(home["devices"]), len(sample_home()["devices"]))
            home["devices"][1].update(travelUp=21.5, travelDown=19, placeId="")
            Store(path).save(home)
            saved = Store(path).load()["devices"][1]
            self.assertEqual((saved["travelUp"], saved["travelDown"], saved["placeId"]), (21.5, 19, ""))

    def test_floor_of_a_device_is_kept(self):
        with tempfile.TemporaryDirectory() as folder:
            home = sample_home()
            home["devices"][0]["floor"] = 0
            Store(Path(folder) / "dom.db").save(home)
            saved = Store(Path(folder) / "dom.db").load()["devices"]
            self.assertEqual((saved[0]["floor"], "floor" in saved[1]), (0, False))
        for wrong in (-1, 32, "1", True, 1.5):
            home["devices"][0]["floor"] = wrong
            with self.assertRaises(StoreError):
                check_shape(home)

    def test_nonsense_is_rejected(self):
        for wrong in (0, -5, "20", True, 601):
            home = sample_home()
            home["devices"][1]["travelUp"] = wrong
            with self.assertRaises(StoreError):
                check_shape(home)


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.server = create_server(Path(self.folder.name) / "dom.db", port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(connection.close)
        headers = {"Content-Type": "application/json", **(headers or {})}
        connection.request(method, path, json.dumps(body) if body is not None else None, headers)
        response = connection.getresponse()
        return response.status, response.read()

    def test_api(self):
        status, body = self.request("PUT", "/api/home", sample_home())
        self.assertEqual((status, json.loads(body)), (200, {"revision": 1}))
        self.assertEqual(self.request("PUT", "/api/home", sample_home())[0], 409)
        self.assertEqual(self.request("GET", "/api/catalog")[0], 200)
        status, body = self.request("POST", "/api/import", {"code": "set_climaon(1,2)"})
        self.assertEqual(json.loads(body)["devices"][0]["type"], "climate")

    def test_export_and_import(self):
        self.request("PUT", "/api/home", sample_home())
        status, exported = self.request("GET", "/api/export")
        self.assertEqual(status, 200)
        status, body = self.request("POST", "/api/import-home", {"home": json.loads(exported)})
        self.assertEqual((status, json.loads(body)), (200, {"revision": 2}))
        self.assertEqual(self.request("POST", "/api/import-home", {"home": {"version": 9}})[0], 400)

    def test_rejects_foreign_pages(self):
        self.assertEqual(self.request("GET", "/api/home", headers={"Host": "evil.example"})[0], 403)
        self.assertEqual(self.request("PUT", "/api/home", sample_home(), {"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(self.request("PUT", "/api/home", sample_home(), {"Content-Type": "text/plain"})[0], 415)

    def test_serves_only_web_folder(self):
        for path in ("/../start.py", "/..%2Fstart.py", "/data/dom.db", "/studio/server.py"):
            self.assertEqual(self.request("GET", path)[0], 404, path)


class ConstraintTests(unittest.TestCase):
    def test_only_standard_library_is_imported(self):
        for file in [ROOT / "start.py", *(ROOT / "studio").glob("*.py")]:
            names = re.findall(r"^(?:from|import) (\w+)", file.read_text(encoding="utf-8"), re.MULTILINE)
            for name in names:
                self.assertTrue(name == "studio" or name in sys.stdlib_module_names, f"{file.name}: {name}")

    def test_web_has_no_external_addresses(self):
        for file in (ROOT / "web").glob("*"):
            self.assertIsNone(re.search(r"(?:src|href|url|import)[=( ]+['\"]?https?://",
                                        file.read_text(encoding="utf-8")), file.name)


if __name__ == "__main__":
    unittest.main()
