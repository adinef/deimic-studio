"""Turns a tile tree into a Deimic script and remembers which tile made which line.

The output sticks to old JavaScript (var, if, plain numbers) because the engine
version on the module is not documented.
"""
import json
import math
import re
import unicodedata

from studio.i18n import tr
from studio import catalog
from studio.minify import minify
from studio.validation import validate_script

_WEATHER_CALLS = {
    "temp": "get_weather_temp()", "temp_min": "get_weather_temp_min()",
    "temp_max": "get_weather_temp_max()", "wind": "get_weather_wind_speed()",
    "wind_dir": "get_weather_wind_dir()", "cloud": "get_weather_cloud()",
    "humidity": "get_weather_humidity()", "pressure": "get_weather_pressure()",
}
_FRACTIONS = ("cloud", "humidity")  # reported by the module as 0..1
_WEATHER_ERROR = -100
_DEVICE_ERROR = -1
_ALL_LEVELS_OR_ROOMS = "0xFFFFFFFE"
_ALL_SUBGROUPS = "0xFF"
_FIELD = re.compile(r"\{(\w+)\}")
_WEEKDAYS = ((1, "pn"), (2, "wt"), (3, "śr"), (4, "cz"), (5, "pt"), (6, "so"), (0, "nd"))
_MONTH_STARTS = (0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 366)  # days of the year, from 0
_LONGEST_TEXT = 60  # of a user text quoted in a comment


def js_number(value):
    rounded = round(float(value), 4)
    return str(int(rounded)) if rounded.is_integer() else repr(rounded)


def js_string(value):
    encoded = json.dumps(str(value), ensure_ascii=False)
    return encoded.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def ascii_comment(value):
    plain = str(value).replace("ł", "l").replace("Ł", "L")
    plain = unicodedata.normalize("NFKD", plain).encode("ascii", "ignore").decode("ascii")
    return " ".join(plain.split())


def _rgb_levels(color):
    """The three channels in percent."""
    return [round(int(color[i:i + 2], 16) * 100 / 255) for i in (1, 3, 5)]


def _bitmask(bits):
    mask = 0
    for bit in bits:
        mask |= 1 << int(bit)
    return mask


def _minutes(clock):
    hours, minutes = clock.split(":")
    return int(hours) * 60 + int(minutes)


class _Script:
    def __init__(self, home, comments):
        """comments: "full" (what each tile does), "names" (of devices only) or None."""
        self.home = home
        self.comments = comments
        self.specs = catalog.tiles_for(home)
        self.blocks = {catalog.USER_PREFIX + d["id"]: d for d in home.get("customTiles", [])}
        self.lines = []  # (text, tile id)
        self.depth = 0
        self.counter = 0
        self.reads = []  # (variable name, call, error value) of the current "if"

    # -- helpers

    def add(self, line, tile_id):
        self.lines.append(("  " * self.depth + line, tile_id))

    def name(self, prefix):
        self.counter += 1
        return f"{prefix}{self.counter}"

    def read(self, call, error):
        variable = self.name("v")
        self.reads.append((variable, call, error))
        return variable

    def item(self, collection, item_id):
        return next(entry for entry in self.home[collection] if entry["id"] == item_id)

    def device(self, params):
        return self.item("devices", params["device"])

    def target(self, params):
        """The "address, number" argument pair of a device."""
        found = self.device(params)
        return f"{int(found['address'])}, {int(found['number'])}"

    def modbus(self, params):
        found = self.device(params)
        return f"{int(found['address'])}, {int(found['number'])}, {int(found['registerType'])}"

    def global_functions(self, params):
        var = self.item("variables", params["variable"])
        suffix = "_file" if var["persistent"] else ""
        return var, f"get_global{suffix}", f"set_global{suffix}"

    def targets(self, params):
        return [self.target({"device": device_id}) for device_id in params["devices"]]

    # -- blocks written by the user

    def _value(self, param, value, part):
        kind = param["type"]
        if kind == "number":
            text = js_number(value)
            return f"({text})" if text.startswith("-") else text
        if kind == "text":
            return js_string(value)
        if kind == "variable":
            return str(int(self.item("variables", value)["slot"]))
        found = self.item("devices", value)
        if part:
            return str(int(found[part]))
        if found["type"] == "sonos":
            return js_string(found.get("zone", ""))
        if found["type"] == "notification":
            return str(int(found["number"]))
        if found["type"] == "modbus":
            return self.modbus({"device": value})
        return self.target({"device": value})

    def fill(self, tile):
        """The code of a user block with its {{placeholders}} replaced, in one pass."""
        definition = self.blocks[tile["kind"]]
        params = {param["name"]: param for param in definition["params"]}
        return catalog.PLACEHOLDER.sub(
            lambda match: self._value(params[match[1]], tile["params"]["p_" + match[1]], match[2]),
            definition["code"].replace("\r\n", "\n").strip())

    # -- conditions

    def condition(self, tile):
        if tile["kind"] in self.blocks:
            return " ".join(self.fill(tile).split("\n"))
        return getattr(self, "if_" + tile["kind"])(tile["params"])

    def if_hours(self, p):
        start, end = _minutes(p["start"]), _minutes(p["end"])
        now = "get_hr() * 60 + get_min()"
        joiner = "&&" if start < end else "||"
        return f"{now} >= {start} {joiner} {now} < {end}"

    def if_weekdays(self, p):
        days = sorted(set(p["days"]))
        if len(days) == 7:
            return "get_wday() >= 0"
        if len(days) > 2 and days[-1] - days[0] == len(days) - 1:
            return f"get_wday() >= {days[0]} && get_wday() <= {days[-1]}"
        return " || ".join(f"get_wday() == {day}" for day in days)

    def if_months(self, p):
        first, after = _MONTH_STARTS[p["start"] - 1], _MONTH_STARTS[p["end"]]
        joiner = "&&" if p["start"] <= p["end"] else "||"
        return f"get_yday() >= {first} {joiner} get_yday() < {after}"

    def if_chance(self, p):
        return f"Math.randInt(1, 100) <= {js_number(p['percent'])}"

    def if_daylight(self, p):
        return f"get_light() == {p['light']}"

    def if_sun(self, p):
        event = f"get_{p['event']}_time()"
        offset = p["offset"]
        if offset:
            sign = "+" if offset > 0 else "-"
            event += f" {sign} {js_number(abs(offset) / 60)}"
        return f"get_time() {p['relation']} {event}"

    def if_weather(self, p):
        value = p["value"] / 100 if p["metric"] in _FRACTIONS else p["value"]
        reading = self.read(_WEATHER_CALLS[p["metric"]], _WEATHER_ERROR)
        return f"{reading} {p['op']} {js_number(value)}"

    def if_rain(self, p):
        reading = self.read("get_weather_raining()", _WEATHER_ERROR)
        return f"{reading} == {p['raining']}"

    def if_temperature(self, p):
        reading = self.read(f"get_temperature({self.target(p)})", _WEATHER_ERROR)
        return f"{reading} {p['op']} {js_number(p['value'])}"

    def if_room_temperature(self, p):
        place = self.item("places", p["place"])
        call = f"get_temperature_room({int(place['levelId'])}, {int(place['roomId'])})"
        return f"{self.read(call, _WEATHER_ERROR)} {p['op']} {js_number(p['value'])}"

    def _device_read(self, function, p, operator, value):
        reading = self.read(f"{function}({self.target(p)})", _DEVICE_ERROR)
        return f"{reading} {operator} {js_number(value)}"

    def if_output_state(self, p):
        return self._device_read("get_output", p, "==", p["state"])

    def if_dimmer_level(self, p):
        return self._device_read("get_dimmer", p, p["op"], p["value"])

    def if_roller_state(self, p):
        return self._device_read("get_roller", p, "==", p["state"])

    def if_input_state(self, p):
        return self._device_read("get_input", p, "==", p["state"])

    def if_heat_state(self, p):
        return self._device_read("get_heat", p, "==", p["state"])

    def if_water_state(self, p):
        return self._device_read("get_water", p, "==", p["state"])

    def if_many_state(self, p):
        functions = {"output": "get_output", "heating": "get_heat", "watering": "get_water", "dimmer": "get_dimmer"}
        parts = []
        for device_id in p["devices"]:
            kind = self.item("devices", device_id)["type"]
            # A dimmer reports its level, everything else 0 or 1.
            operator, value = (">", 0) if kind == "dimmer" and p["state"] else ("==", p["state"])
            parts.append(self._device_read(functions[kind], {"device": device_id}, operator, value))
        return (" || " if p["match"] == "any" else " && ").join(parts)

    def if_recuperator_gear(self, p):
        return self._device_read("get_recuperator", p, p["op"], p["value"])

    def if_counter(self, p):
        return self._device_read("get_counter_value", p, p["op"], p["value"])

    def if_modbus(self, p):
        reading = self.read(f"get_modbus_register({self.modbus(p)})[0]", _DEVICE_ERROR)
        return f"{reading} {p['op']} {js_number(p['value'])}"

    def if_variable_is(self, p):
        var, getter, _ = self.global_functions(p)
        return f"{getter}({int(var['slot'])}) {p['op']} {js_number(p['value'])}"

    # -- actions: each returns a list of statements

    def do_output_on(self, p):
        return [f"set_output_on({self.target(p)});"]

    def do_output_off(self, p):
        return [f"set_output_off({self.target(p)});"]

    def do_output_toggle(self, p):
        return [f"set_output_toggle({self.target(p)});"]

    def do_output_for(self, p):
        return [f"set_output_set({self.target(p)}, 0, {js_number(p['seconds'] * 10)}, 0);"]

    def do_output_later(self, p):
        return [f"set_output_set({self.target(p)}, {js_number(p['delay'] * 10)}, {js_number(p['seconds'] * 10)}, 0);"]

    def _loop(self, times, *body):
        """Lines repeating the body; a "while" because the manual shows no other loop."""
        counter = self.name("i")
        return [f"var {counter} = 0;", f"while ({counter} < {times}) {{", f"  {counter} = {counter} + 1;",
                *("  " + line for line in body), "}"]

    def do_output_blink(self, p):
        return self._loop(int(p["count"]) * 2, f"set_output_toggle({self.target(p)});", self._wait(p["pause"]))

    def do_outputs_many(self, p):
        return [f"set_output_{p['operation']}({target});" for target in self.targets(p)]

    def do_dimmer_step(self, p):
        level, step = self.name("v"), js_number(p["step"])
        value = f"Math.min(100, {level} + {step})" if p["direction"] == "up" else f"Math.max(0, {level} - {step})"
        return [f"var {level} = get_dimmer({self.target(p)});", f"if ({level} != {_DEVICE_ERROR}) {{",
                f"  set_dimmer_set({self.target(p)}, {value}, {js_number(p['fade'] * 100)});", "}"]

    def do_dimmer_wave(self, p):
        return [f"set_dimmer_wave({self.target(p)}, {max(1, round(p['period'] / 0.23))});"]

    def do_dimmer_set(self, p):
        return [f"set_dimmer_set({self.target(p)}, {js_number(p['value'])}, {js_number(p['fade'] * 100)});"]

    def do_dimmer_for(self, p):
        return [f"set_dimmer_settime({self.target(p)}, {js_number(p['value'])}, "
                f"{js_number(p['fade'] * 100)}, {js_number(p['hold'])});"]

    def do_dimmer_toggle(self, p):
        return [f"set_dimmer_toggle({self.target(p)}, {js_number(p['value'])}, {js_number(p['fade'] * 100)});"]

    def do_rgb_set(self, p):
        time = js_number(p["fade"] * 100)
        channels = ", ".join(f"{level}, {time}" for level in _rgb_levels(p["color"]))
        return [f"set_dimmer_set3x({int(self.device(p)['address'])}, {channels});"]

    def do_rgb_wave(self, p):
        return [f"set_dimmer_wavergb({self.target(p)}, {max(1, round(p['period'] / 0.76))});"]

    def do_roller_up(self, p):
        return [f"set_roller_up({self.target(p)});"]

    def do_roller_down(self, p):
        return [f"set_roller_down({self.target(p)});"]

    def do_roller_stop(self, p):
        return [f"set_roller_stop({self.target(p)});"]

    def do_roller_position(self, p):
        """Drives to a known end, then the other way for a part of the travel time."""
        opening, targets = p["value"], self.targets(p)
        if opening in (0, 100):
            return [f"set_roller_{'up' if opening else 'down'}({target});" for target in targets]
        from_top = p["start"] == "up" or (p["start"] == "near" and opening > 50)
        end, there, back = (4, "up", "down") if from_top else (5, "down", "up")
        rollers = [self.item("devices", device_id) for device_id in p["devices"]]
        lines = []
        for target in targets:
            lines += [f"if (get_roller({target}) != {end}) {{", f"  set_roller_{there}({target});", "}"]

        travelling = " || ".join(f"get_roller({target}) != {end}" for target in targets)
        if len(targets) > 1:
            travelling = f"({travelling})"
        waited = self.name("w")
        limit = math.ceil(max(roller[f"travel{there.title()}"] for roller in rollers)) + 5
        lines += [f"var {waited} = 0;", f"while ({travelling} && {waited} < {limit}) {{", "  sleep(1);",
                  f"  {waited} = {waited} + 1;", "}", "sleep(1);"]

        share = 100 - opening if from_top else opening
        lines += [f"set_roller_{back}({target});" for target in targets]
        passed = 0
        # percent of seconds, in milliseconds
        for run, target in sorted((round(roller[f"travel{back.title()}"] * share * 10), target)
                                  for roller, target in zip(rollers, targets)):
            if run > passed:
                lines.append(f"msleep({run - passed});")
                passed = run
            lines.append(f"set_roller_stop({target});")
        return lines

    def do_roller_vent(self, p):
        target = self.target(p)
        lines = [f"set_roller_up({target});", self._wait(p["seconds"]), f"set_roller_stop({target});"]
        if not p["only"]:
            return lines
        return [f"if (get_roller({target}) == 5) {{", *("  " + line for line in lines), "}"]

    def do_roller_tilt(self, p):
        target = self.target(p)
        return self._loop(int(p["count"]), f"set_roller_{p['direction']}({target});", f"msleep({int(p['pulse'])});",
                          f"set_roller_stop({target});", "msleep(100);")

    def do_roller_button(self, p):
        return [f"set_roller_{p['mode']}({self.target(p)});"]

    def do_rollers_many(self, p):
        return [f"set_roller_{p['move']}({target});" for target in self.targets(p)]

    def do_heat_profile(self, p):
        return [f"set_heatprofile({self.target(p)}, {p['profile']});"]

    def do_recuperator_set(self, p):
        return [f"set_recuperatorset({self.target(p)}, {js_number(p['gear'])});"]

    def do_recuperator_stop(self, p):
        return [f"set_recuperatorstop({self.target(p)});"]

    def do_climate_on(self, p):
        return [f"set_climaon({self.target(p)});"]

    def do_climate_off(self, p):
        return [f"set_climaoff({self.target(p)});"]

    def do_water_on(self, p):
        return [f"set_water_on({self.target(p)}, {js_number(p['minutes'])});"]

    def do_water_off(self, p):
        return [f"set_water_off({self.target(p)});"]

    def do_water_block(self, p):
        return [f"set_water_block(get_time_t() + {js_number(p['hours'] * 3600)});"]

    def _place_masks(self, p):
        rooms = [self.item("places", place_id)["roomId"] for place_id in p["rooms"]]
        levels = str(_bitmask(p["floors"])) if p["floors"] else _ALL_LEVELS_OR_ROOMS
        room_mask = str(_bitmask(rooms)) if rooms else _ALL_LEVELS_OR_ROOMS
        return f"{levels}, {room_mask}"

    def do_group_lights(self, p):
        return [f"set_group({_bitmask(p['groups'])}, {self._place_masks(p)}, "
                f"{_ALL_SUBGROUPS}, {js_number(p['value'])});"]

    def do_group_rollers(self, p):
        subgroup = str(_bitmask(p["directions"])) if p["directions"] else _ALL_SUBGROUPS
        return [f"set_roller_group{p['move']}({_bitmask(p['groups'])}, {self._place_masks(p)}, {subgroup});"]

    def do_notify(self, p):
        return [f"notification_send({int(self.device(p)['number'])});"]

    def do_notify_text(self, p):
        message = js_string(p["message"])
        if p["time"]:
            message += ' + " " + get_hr() + ":" + (get_min() < 10 ? "0" : "") + get_min()'
        return [f"notification_send_text({int(self.device(p)['number'])}, {js_string(p['title'])}, {message});"]

    def _sonos(self, command, p, *arguments):
        payload = ";;".join(["sonos", command, self.device(p).get("zone", ""), *arguments])
        return f'send_udp("127.0.0.1", 5010, {js_string(payload)});'

    def do_sonos(self, p):
        return [self._sonos(p["command"], p)]

    def do_sonos_volume(self, p):
        return [self._sonos("volume", p, js_number(p["value"]))]

    def do_sonos_say(self, p):
        command = "say_restore" if p["restore"] else "say"
        return [self._sonos(command, p, p["message"], p["language"], js_number(p["volume"]))]

    def _send(self, function, p):
        data = js_string(p["data"])
        if p["crlf"]:
            data += " + String.fromCharCode(13) + String.fromCharCode(10)"
        return [f"{function}({js_string(p['host'])}, {js_number(p['port'])}, {data});"]

    def do_udp(self, p):
        return self._send("send_udp", p)

    def do_tcp(self, p):
        return self._send("send_tcp", p)

    def do_modbus_write(self, p):
        return [f"set_modbus_register({self.modbus(p)}, {js_number(p['value'])});"]

    def do_variable_set(self, p):
        var, getter, setter = self.global_functions(p)
        slot = int(var["slot"])
        value = js_number(p["value"])
        if p["operation"] == "add":
            value = f"{getter}({slot}) + {value}"
        return [f"{setter}({slot}, {value});"]

    def do_custom(self, p):
        return p["code"].replace("\r\n", "\n").rstrip().split("\n")

    @staticmethod
    def _wait(seconds):
        if float(seconds).is_integer():
            return f"sleep({int(seconds)});"
        return f"msleep({js_number(seconds * 1000)});"

    def do_sleep(self, p):
        return [self._wait(p["seconds"])]

    def do_sleep_random(self, p):
        return [f"sleep(Math.randInt({int(p['low'])}, {int(p['high'])}));"]

    def do_log(self, p):
        return [f"printstr({js_string(p['message'])});"]

    def do_stop(self, p):
        return ["return;"]

    # -- tree

    def block(self, tiles, broken):
        for tile in tiles or []:
            self.tile(tile, broken)

    def nested(self, tiles, broken):
        self.depth += 1
        self.block(tiles, broken)
        self.depth -= 1

    def _spoken(self, field, value):
        """A field value the way the tile shows it."""
        kind = field["type"]
        if kind == "device":
            return self.item("devices", value)["label"]
        if kind == "devices":
            names = [self.item("devices", device_id)["label"] for device_id in value]
            return ", ".join(names) if len(names) < 5 else tr("{0} i {1} innych", ', '.join(names[:3]), len(names) - 3)
        if kind == "variable":
            return self.item("variables", value)["label"]
        if kind == "place":
            return self.item("places", value)["label"]
        if kind == "number":
            return js_number(value)
        if kind == "select":
            return tr(next(label for option, label in field["options"] if option == value))
        if kind == "flag":
            return tr(field["label"]) if value else ""
        if kind == "color":
            red, green, blue = _rgb_levels(value)
            return f"{value} (R {red}%, G {green}%, B {blue}%)"
        if kind == "code":
            return ""
        if kind == "weekdays":
            return ", ".join(tr(label) for day, label in _WEEKDAYS if day in value)
        if kind == "multi":
            return ", ".join(tr(label) for option, label in field["options"] if option in value) or tr("wszystkie")
        if kind == "places":
            return ", ".join(self.item("places", place)["label"] for place in value) or tr("wszystkie")
        if kind == "floors":
            return ", ".join(js_number(floor) for floor in value) or tr("wszystkie")
        text = " ".join(str(value).split())
        return text if len(text) <= _LONGEST_TEXT else text[:_LONGEST_TEXT] + "..."

    def sentence(self, tile):
        """The sentence from the tile with its fields filled in."""
        spec = self.specs[tile["kind"]]
        fields = {field["name"]: field for field in spec["fields"]}
        own = tile["kind"] in self.blocks  # its sentence holds words of the user
        return _FIELD.sub(
            lambda match: self._spoken(fields[match[1]], tile["params"][match[1]])
            if match[1] in fields else match[0], spec["sentence"] if own else tr(spec["sentence"]))

    def describe(self, tile):
        """In the full mode puts a line saying what the tile does above its code."""
        if self.comments != "full":
            return
        if tile["kind"] in ("if", "while"):
            joiner = tr(" ORAZ ") if tile["params"]["match"] == "all" else tr(" LUB ")
            text = joiner.join(self.sentence(c) for c in tile["conditions"])
            text = (tr("Jeżeli: {0}", text) if tile["kind"] == "if"
                    else tr("Powtarzaj najwyżej {0} razy, dopóki: {1}", tile['params']['limit'], text))
        else:
            text = self.sentence(tile)
        self.add(f"// {ascii_comment(text)}", tile.get("id"))

    def comment_for(self, tile):
        field = next((f for f in self.specs[tile["kind"]]["fields"] if f["name"] in ("device", "devices")), None)
        if self.comments != "names" or not field:
            return ""
        label = ascii_comment(self._spoken(field, tile["params"][field["name"]]))
        return f" // {label}" if label else ""

    def tile(self, tile, broken):
        tile_id, kind = tile.get("id"), tile.get("kind")
        own = [tile_id] + [c.get("id") for c in tile.get("conditions") or []]
        if broken.intersection(own):
            self.add(tr("// ! pominieto niekompletny kafelek"), tile_id)
            return
        self.describe(tile)
        if kind == "if":
            self.tile_if(tile, broken)
        elif kind == "once_per_day":
            slot, today = int(tile["params"]["slot"]), self.name("d")
            self.add(f"var {today} = get_year() * 1000 + get_yday();", tile_id)
            self.add(f"if (get_global_file({slot}) != {today}) {{", tile_id)
            self.depth += 1
            self.add(f"set_global_file({slot}, {today});", tile_id)
            self.depth -= 1
            self.nested(tile.get("then"), broken)
            self.add("}", tile_id)
        elif kind == "throttle":
            slot = int(tile["params"]["slot"])
            wait = js_number(tile["params"]["minutes"] * 60)
            self.add(f"if (get_time_t() - get_global_file({slot}) >= {wait}) {{", tile_id)
            self.depth += 1
            self.add(f"set_global_file({slot}, get_time_t());", tile_id)
            self.depth -= 1
            self.nested(tile.get("then"), broken)
            self.add("}", tile_id)
        elif kind == "repeat":
            counter = self.name("i")
            self.add(f"var {counter} = 0;", tile_id)
            self.add(f"while ({counter} < {int(tile['params']['count'])}) {{", tile_id)
            self.add(f"  {counter} = {counter} + 1;", tile_id)
            self.nested(tile.get("then"), broken)
            self.add("}", tile_id)
        elif kind == "while":
            # The conditions are read inside, so that every round sees fresh values.
            counter, again = self.name("i"), self.name("g")
            self.add(f"var {counter} = 0;", tile_id)
            self.add(f"var {again} = 1;", tile_id)
            self.add(f"while ({again} == 1 && {counter} < {int(tile['params']['limit'])}) {{", tile_id)
            self.depth += 1
            self.add(f"{counter} = {counter} + 1;", tile_id)
            self.add(f"{again} = 0;", tile_id)
            self.tile_if(tile, broken, f"{again} = 1;")
            self.depth -= 1
            self.add("}", tile_id)
        elif kind == "hold":
            # A newer run, or the script on release, changes the variable while this one waits.
            var, getter, setter = self.global_functions(tile["params"])
            slot, token = int(var["slot"]), self.name("h")
            self.add(f"var {token} = Math.randInt(1, 999999999);", tile_id)
            self.add(f"{setter}({slot}, {token});", tile_id)
            self.add(self._wait(tile["params"]["seconds"]), tile_id)
            self.add(f"if ({getter}({slot}) == {token}) {{", tile_id)
            self.nested(tile.get("then"), broken)
            self.add("}", tile_id)
        elif kind in self.blocks:
            label = ascii_comment(self.blocks[kind]["name"])
            if self.comments == "names" and label:
                self.add(f"// {label}", tile_id)
            for line in self.fill(tile).split("\n"):
                self.add(line, tile_id)
        else:
            statements = getattr(self, "do_" + kind)(tile["params"])
            statements[0] += self.comment_for(tile)
            for statement in statements:
                self.add(statement, tile_id)

    def tile_if(self, tile, broken, first=None):
        """Skips the whole tile, "else" included, when any reading fails.

        When any one condition is enough, a failed reading only rules out its own condition, but
        "else" still needs all of them: without a reading nobody knows that nothing holds.

        first: a statement to put before the tiles that run when the conditions hold.
        """
        tile_id = tile.get("id")
        self.reads = []
        expressions, own_reads = [], []
        for condition in tile["conditions"]:
            before = len(self.reads)
            expressions.append(self.condition(condition))
            own_reads.append(self.reads[before:])
        joiner = " && " if tile["params"]["match"] == "all" else " || "
        if len(expressions) > 1:
            expressions = [f"({e})" if "&&" in e or "||" in e or "?" in e else e for e in expressions]
        reads, self.reads = self.reads, []

        def valid(some):
            return " && ".join(f"{variable} != {error}" for variable, _, error in some)

        apart = bool(reads) and len(expressions) > 1 and tile["params"]["match"] == "any"
        if apart:
            expressions = [f"({valid(own)} && {e})" if own else e for e, own in zip(expressions, own_reads)]
        for variable, call, _ in reads:
            self.add(f"var {variable} = {call};", tile_id)
        if reads and not apart:
            self.add(f"if ({valid(reads)}) {{", tile_id)
            self.depth += 1
        self.add(f"if ({joiner.join(expressions)}) {{", tile_id)
        if first:
            self.add("  " + first, tile_id)
        self.nested(tile.get("then"), broken)
        if tile.get("else"):
            self.add("} else {", tile_id)
            if self.comments == "full":
                self.add(tr("  // W przeciwnym razie"), tile_id)
            if apart:
                self.depth += 1
                self.add(f"if ({valid(reads)}) {{", tile_id)
            self.nested(tile.get("else"), broken)
            if apart:
                self.add("}", tile_id)
                self.depth -= 1
        self.add("}", tile_id)
        if reads and not apart:
            self.depth -= 1
            self.add("}", tile_id)


def _variant(code, line_map):
    # Deimic does not say whether it counts characters or bytes; bytes is the safe choice.
    return {"code": code, "lineMap": line_map, "length": len(code.encode("utf-8"))}


def _build(script, home, comments, broken):
    builder = _Script(home, comments)
    if comments and script.get("name"):
        builder.add(f"// {ascii_comment(script['name'])}", None)
    builder.block(script.get("tiles"), broken)
    return _variant("\n".join(line for line, _ in builder.lines), [tile_id for _, tile_id in builder.lines])


def generate(script, home):
    """Returns the script with labels, without them and minified, plus its problems."""
    problems = validate_script(script, home)
    broken = {p["tileId"] for p in problems if p["level"] == "error"}
    # Not "comments": homes saved by early versions hold a meaningless true there.
    mode = "names" if home.get("settings", {}).get("commentMode") == "names" else "full"
    full = _build(script, home, mode, broken)
    plain = _build(script, home, None, broken)
    return {"variants": {"full": full, "plain": plain, "min": _variant(minify(plain["code"]), [])},
            "limit": catalog.SCRIPT_LIMIT, "problems": problems}
