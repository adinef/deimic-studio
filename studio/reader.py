"""Turns a script back into tiles: the reverse of the generator.

Whatever has no tile stays as "Własny kod", so nothing gets lost. The result says whether
the tiles give exactly the pasted code (names of variables and layout aside).
"""
import copy
import re
import secrets
import textwrap

from studio.i18n import tr
from studio import catalog
from studio.generator import (_FRACTIONS, _MONTH_STARTS, _WEATHER_CALLS, _rgb_levels, _Script, js_number)
from studio.jsparser import Parser
from studio.validation import _check_field, validate_script

_ERRORS = {"get_weather": -100, "get_temperature": -100}  # what a failed reading gives, -1 for the rest
_READERS = re.compile(r"get_(weather_\w+|temperature(_room)?|output|dimmer|roller|input|heat|water|recuperator"
                      r"|counter_value|modbus_register)$")
_STATES = {"get_output": ("output_state", "output"), "get_heat": ("heat_state", "heating"),
           "get_water": ("water_state", "watering")}
_FLIP = {">": "<", ">=": "<=", "<": ">", "<=": ">=", "==": "==", "!=": "!="}
_NOT = {">": "<=", ">=": "<", "<": ">=", "<=": ">", "==": "!=", "!=": "=="}
_METRICS = {call[:-2]: metric for metric, call in _WEATHER_CALLS.items()}
_ALL = 0xFFFFFFFE
_LONGEST = 20000  # characters; a script for the module has 4095
_OWN_NAME = re.compile(r"[a-z]\d+$")  # the generator uses such names
_CLOCK = [("string", " "), ("call", ("name", "get_hr"), ()), ("string", ":"),
          ("?", ("<", ("call", ("name", "get_min"), ()), ("number", 10)), ("string", "0"), ("string", "")),
          ("call", ("name", "get_min"), ())]  # what the "add the time" option puts after a message


class NoTile(Exception):
    """This piece of code has no tile."""


def need(condition):
    if not condition:
        raise NoTile


def call_of(node):
    """(function name, arguments) of a plain call, otherwise (None, ())."""
    if node and node[0] == "call":
        if node[1][0] == "name":
            return node[1][1], node[2]
        if node[1][0] == "get" and node[1][1] == ("name", "Math"):
            return "Math." + node[1][2], node[2]
    return None, ()


def num(node):
    need(node and node[0] == "number")
    return node[1]


def whole(node):
    value = num(node)
    need(isinstance(value, int) and value >= 0)
    return value


def tidy(value):
    value = round(value, 4)
    return int(value) if float(value).is_integer() else value


def flat(node, operator):
    if node[0] == operator:
        return flat(node[1], operator) + flat(node[2], operator)
    return [node]


def bare(node):
    while node[0] == "()":
        node = node[1]
    return node


def names_in(node):
    """Every variable name in a tree of tuples and lists."""
    if isinstance(node, (tuple, list)):
        if len(node) == 2 and node[0] == "name":
            yield node[1]
        for part in node:
            yield from names_in(part)


def shape(node, renamed):
    """The tree without places in the code and with variables numbered by appearance."""
    if isinstance(node, list):
        return tuple(shape(part, renamed) for part in node)
    if not isinstance(node, tuple) or not node:
        return node
    if node[0] == "()":
        return shape(node[1], renamed)
    if node[0] == "name":
        return ("name", renamed.get(node[1], node[1]))
    if node[0] == "var":
        for name, _ in node[1]:
            renamed.setdefault(name, len(renamed))
        return ("var", tuple((renamed[name], shape(value, renamed)) for name, value in node[1]))
    if node[0] in ("if", "while", "do", "return", "for", "block", "other"):
        node = node[:-2]
    return tuple(shape(part, renamed) for part in node)


class Reader:
    def __init__(self, code, home, used=()):
        """used: ids of devices the script had before, the first choice when the code fits several."""
        self.parser = Parser(code)
        self.code = code
        self.home = copy.deepcopy(home)
        self.used = set(used)
        self.added = {"devices": [], "variables": [], "places": []}
        self.own = []  # pieces kept as they were
        self.program = self.parser.program()
        self.places = {}  # variable name -> numbers of its tokens
        for index, token in enumerate(self.parser.tokens):
            if token.kind == "word":
                self.places.setdefault(token.text, []).append(index)

    # -- things of the house

    def add(self, section, prefix, **entry):
        entry = {"id": prefix + secrets.token_hex(4), **entry}
        self.home[section].append(entry)
        self.added[section].append(entry)
        return entry

    def device(self, kinds, address, number, **extra):
        """Finds the device or adds a new one of the first kind."""
        kinds = (kinds,) if isinstance(kinds, str) else kinds
        for kind in kinds:
            fitting = [d for d in self.home["devices"] if d["type"] == kind and d["address"] == address
                       and (number is None or d["number"] == number)
                       and all(d.get(key) == value for key, value in extra.items())]
            if fitting:
                return next((d for d in fitting if d["id"] in self.used), fitting[0])["id"]
        label = tr(catalog.DEVICE_TYPES[kinds[0]]["label"])
        where = extra.get("zone") or ", ".join(str(part) for part in (address, number) if part is not None)
        if kinds[0] == "notification":
            where = str(number)
        return self.add("devices", "d", label=f"{label} {where}", type=kinds[0], address=address, number=number or 0,
                        placeId="", **extra)["id"]

    def pair(self, kinds, arguments):
        need(len(arguments) >= 2)
        return self.device(kinds, whole(arguments[0]), whole(arguments[1]))

    def variable(self, slot, persistent):
        same = [v for v in self.home["variables"] if v["slot"] == slot]
        for found in same:
            if bool(found["persistent"]) == persistent:
                return found["id"]
        need(not same)
        return self.add("variables", "v", label=tr("Zmienna {0}", slot), slot=slot, persistent=persistent)["id"]

    def place(self, level, room):
        for found in self.home["places"]:
            if found["levelId"] == level and found["roomId"] == room:
                return found["id"]
        need(level <= 31 and room <= 31)
        return self.add("places", "p", label=tr("Pokój {0}/{1}", level, room), levelId=level, roomId=room)["id"]

    def make(self, tile_kind, containers=None, **params):
        """A tile, unless a field would not take the value."""
        spec = catalog.TILES_BY_KIND[tile_kind]
        for field in spec["fields"]:
            params.setdefault(field["name"], field.get("default", ""))
            need(_check_field(field, params[field["name"]], self.home) is None)
        inside = {key: [] for key in spec["containers"]}
        return {"id": "t" + secrets.token_hex(4), "kind": tile_kind, "params": params, **inside, **(containers or {})}

    # -- blocks

    def attempt(self, matcher, *arguments):
        """Runs a matcher; when it gives up, the things it added disappear."""
        sizes = {key: len(entries) for key, entries in self.added.items()}
        own = len(self.own)
        try:
            return matcher(*arguments)
        except NoTile:
            for key, size in sizes.items():
                extra = {entry["id"] for entry in self.added[key][size:]}
                del self.added[key][size:]
                self.home[key] = [entry for entry in self.home[key] if entry["id"] not in extra]
            del self.own[own:]
            return None

    def block(self, statements):
        tiles, at = [], 0
        rest = []  # statements in a row without a tile
        flat_statements = []
        for statement in statements:  # a lone { } changes nothing with var
            flat_statements += statement[1] if statement[0] == "block" else [statement]
        while at < len(flat_statements):
            found = None
            for matcher in (self.structure, self.many, self.simple):
                found = self.attempt(matcher, flat_statements, at)
                if found:
                    break
            if found:
                tiles += self.keep(rest)
                rest = []
                tiles.append(found[0])
                at += found[1]
            else:
                rest.append(flat_statements[at])
                at += 1
        return tiles + self.keep(rest)

    def keep(self, statements):
        """Statements as a tile with the user's own code, comments included."""
        if not statements:
            return []
        first, last = statements[0][-2], statements[-1][-1]
        tokens = self.parser.tokens
        start = tokens[first].start
        pieces, position = [], start
        for token in tokens[first:last]:  # names the generator could give to its own variables
            pieces.append(self.code[position:token.end])
            if token.kind == "word" and _OWN_NAME.match(token.text):
                pieces.append("_")
            position = token.end
        text = "".join(pieces)
        indent = self.code[self.code.rfind("\n", 0, start) + 1:start]
        if not indent.strip():
            text = textwrap.dedent(indent + text)
        self.own.append({"line": self.parser.line(first), "code": text})
        return [self.make("custom", code=text)]

    def only_inside(self, name, statements):
        """Is the variable used nowhere but in these statements?"""
        first, last = statements[0][-2], statements[-1][-1]
        need(all(first <= index < last for index in self.places.get(name, [])))

    @staticmethod
    def get(statements, at, *kind):
        need(at < len(statements) and statements[at][0] in kind)
        return statements[at]

    def new_variable(self, statements, at):
        """(name, value) of a statement like: var name = value"""
        statement = self.get(statements, at, "var")
        need(len(statement[1]) == 1 and statement[1][0][1] is not None)
        return statement[1][0]

    def same_code(self, tile, statements):
        """Does the tile give exactly these statements?"""
        builder = _Script(self.home, None)
        builder.block([tile], set())
        made = Parser("\n".join(line for line, _ in builder.lines)).program()
        need(shape(made, {}) == shape(statements, {}))
        return tile, len(statements)

    # -- tiles made of several statements

    def structure(self, statements, at):
        kind = statements[at][0]
        if kind == "var":
            for matcher in (self.daily, self.counted, self.held, self.dimmer_step, self.readings):
                found = self.attempt(matcher, statements, at)
                if found:
                    return found
        elif kind == "if":
            for matcher in (self.throttled, self.roller_vent, self.roller_position):
                found = self.attempt(matcher, statements, at)
                if found:
                    return found
            return self.condition_tile(statements[at], {}, "if"), 1
        elif kind == "for":
            return self.for_loop(statements, at)
        elif kind == "do":
            return self.attempt(self.roller_vent, statements, at)
        return None

    def daily(self, statements, at):
        name, value = self.new_variable(statements, at)
        test = self.get(statements, at + 1, "if")
        self.only_inside(name, statements[at:at + 2])
        need(shape(value, {}) == ("+", ("*", ("call", ("name", "get_year"), ()), ("number", 1000)),
                                  ("call", ("name", "get_yday"), ())))
        need(test[1][0] == "!=" and test[1][2] == ("name", name) and not test[3] and test[2])
        function, arguments = call_of(test[1][1])
        need(function == "get_global_file" and len(arguments) == 1)
        slot = whole(arguments[0])
        need(test[2][0][0] == "do" and test[2][0][1] == ("call", ("name", "set_global_file"),
                                                         (("number", slot), ("name", name))))
        return self.make("once_per_day", {"then": self.block(test[2][1:])}, slot=slot), 2

    def throttled(self, statements, at):
        test = self.get(statements, at, "if")
        clock = ("call", ("name", "get_time_t"), ())
        condition = test[1]
        need(condition[0] in (">=", ">") and condition[1][0] == "-" and condition[1][1] == clock and not test[3] and test[2])
        function, arguments = call_of(condition[1][2])
        need(function == "get_global_file" and len(arguments) == 1 and num(condition[2]) % 60 == 0)
        slot = whole(arguments[0])
        need(test[2][0][0] == "do" and test[2][0][1] == ("call", ("name", "set_global_file"), (("number", slot), clock)))
        return self.make("throttle", {"then": self.block(test[2][1:])}, slot=slot, minutes=num(condition[2]) // 60), 1

    @staticmethod
    def one_more(node, name):
        """name = name + 1, name += 1 or name++"""
        me, one = ("name", name), ("number", 1)
        return node in (("set", "=", me, ("+", me, one)), ("set", "=", me, ("+", one, me)), ("set", "+=", me, one),
                        ("step", "++", me))

    def counted(self, statements, at):
        """repeat, while and the action tiles built on a counter."""
        name, value = self.new_variable(statements, at)
        need(value == ("number", 0))
        if statements[at + 1:at + 2] and statements[at + 1][0] == "var":
            return self.while_loop(statements, at, name)
        loop = self.get(statements, at + 1, "while")
        own = statements[at:at + 2]
        self.only_inside(name, own)
        need(loop[1][0] == "<" and loop[1][1] == ("name", name))
        count, body = whole(loop[1][2]), loop[2]
        need(body)
        if body[0][0] == "do" and self.one_more(body[0][1], name):
            body = body[1:]
        elif body[-1][0] == "do" and self.one_more(body[-1][1], name):
            body = body[:-1]
        else:
            raise NoTile
        return self.repeated(name, count, body, own), 2

    def for_loop(self, statements, at):
        _, first, test, step, body, _, _ = statements[at]
        need(first and first[0] == "var" and len(first[1]) == 1 and test and step)
        name, value = first[1][0]
        self.only_inside(name, statements[at:at + 1])
        need(self.one_more(step, name) and test[0] in ("<", "<=") and test[1] == ("name", name))
        need(value in (("number", 0), ("number", 1)))
        return self.repeated(name, whole(test[2]) + (test[0] == "<=") - value[1], body, None), 1

    def repeated(self, name, count, body, own):
        need(name not in names_in(body))
        self.no_jumps(body)
        if own:
            for matcher in (self.blink, self.tilt):
                found = self.attempt(matcher, count, body, own)
                if found:
                    return found
        return self.make("repeat", {"then": self.block(body)}, count=count)

    def no_jumps(self, body):
        """"break" and "continue" make sense only in the loop they were written in."""
        need(body and not any(token.text in ("break", "continue") and token.kind == "word"
                              for token in self.parser.tokens[body[0][-2]:body[-1][-1]]))

    def blink(self, count, body, own):
        need(count % 2 == 0 and len(body) == 2)
        function, arguments = call_of(body[0][1])
        need(function == "set_output_toggle")
        tile = self.make("output_blink", device=self.pair("output", arguments), count=count // 2,
                         pause=self.seconds(body[1]))
        return self.same_code(tile, own)[0]

    def tilt(self, count, body, own):
        need(len(body) == 4 and all(s[0] == "do" for s in body))
        function, arguments = call_of(body[0][1])
        need(function in ("set_roller_up", "set_roller_down"))
        tile = self.make("roller_tilt", device=self.pair("roller", arguments), direction=function[11:], count=count,
                         pulse=num(call_of(body[1][1])[1][0]) if call_of(body[1][1])[0] == "msleep" else -1)
        return self.same_code(tile, own)[0]

    def while_loop(self, statements, at, counter):
        again, value = self.new_variable(statements, at + 1)
        loop = self.get(statements, at + 2, "while")
        for name in (counter, again):
            self.only_inside(name, statements[at:at + 3])
        need(value == ("number", 1) and loop[1][0] == "&&")
        need(loop[1][1] == ("==", ("name", again), ("number", 1)) and loop[1][2][0] == "<"
             and loop[1][2][1] == ("name", counter))
        body = loop[2]
        self.no_jumps(body)
        need(len(body) > 2 and body[0][0] == "do" and self.one_more(body[0][1], counter))
        need(body[1][0] == "do" and body[1][1] == ("set", "=", ("name", again), ("number", 0)))
        reads, place = self.leading_reads(body, 2)
        need(place == len(body) - 1 and body[place][0] == "if")
        return self.condition_tile(body[place], reads, "while", again, limit=whole(loop[1][2][2])), 3

    def held(self, statements, at):
        name, value = self.new_variable(statements, at)
        need(call_of(value)[0] == "Math.randInt")
        setter, arguments = call_of(self.get(statements, at + 1, "do")[1])
        need(setter in ("set_global", "set_global_file") and len(arguments) == 2 and arguments[1] == ("name", name))
        seconds = self.seconds(self.get(statements, at + 2, "do"))
        test = self.get(statements, at + 3, "if")
        self.only_inside(name, statements[at:at + 4])
        need(test[1] == ("==", ("call", ("name", "g" + setter[1:]), arguments[:1]), ("name", name)) and not test[3])
        need(name not in names_in(test[2]))
        return self.make("hold", {"then": self.block(test[2])}, seconds=seconds,
                         variable=self.variable(whole(arguments[0]), setter.endswith("_file"))), 4

    def dimmer_step(self, statements, at):
        name, value = self.new_variable(statements, at)
        test = self.get(statements, at + 1, "if")
        self.only_inside(name, statements[at:at + 2])
        function, arguments = call_of(value)
        need(function == "get_dimmer" and len(test[2]) == 1 and test[2][0][0] == "do")
        function, setting = call_of(test[2][0][1])
        need(function == "set_dimmer_set" and len(setting) == 4)
        limit, inner = call_of(setting[2])
        need(limit in ("Math.min", "Math.max") and len(inner) == 2 and inner[1][0] in ("+", "-"))
        tile = self.make("dimmer_step", device=self.pair("dimmer", arguments), step=num(inner[1][2]),
                         direction="up" if limit == "Math.min" else "down", fade=tidy(num(setting[3]) / 100))
        return self.same_code(tile, statements[at:at + 2])

    def roller_vent(self, statements, at):
        only = statements[at][0] == "if"
        own = statements[at:at + (1 if only else 3)]
        body = own[0][2] if only else own
        need(len(body) == 3 and all(s[0] == "do" for s in body))
        function, arguments = call_of(body[0][1])
        need(function == "set_roller_up")
        tile = self.make("roller_vent", device=self.pair("roller", arguments), seconds=self.seconds(body[1]), only=only)
        return self.same_code(tile, own)

    def roller_position(self, statements, at):
        """Finds the rollers and the time of the way back; the generator then confirms the rest."""
        targets, place, end = [], at, None
        while place < len(statements) and statements[place][0] == "if":
            test = statements[place][1]
            function, arguments = call_of(test[1]) if test[0] == "!=" else (None, ())
            if function != "get_roller" or test[2] not in (("number", 4), ("number", 5)):
                break
            need(end in (None, test[2][1]))
            end = test[2][1]
            targets.append(self.pair("roller", arguments))
            place += 1
        need(targets and len(set(targets)) == len(targets))
        first_stop = place + 3 + len(targets)  # var, while, sleep, then every roller goes back
        need(first_stop < len(statements) and statements[first_stop][0] == "do")
        function, arguments = call_of(statements[first_stop][1])
        need(function == "msleep")
        rollers = [next(d for d in self.home["devices"] if d["id"] == target) for target in targets]
        back = "travelDown" if end == 4 else "travelUp"
        need(all(r.get("travelUp") and r.get("travelDown") for r in rollers))
        share = round(num(arguments[0]) / (min(r[back] for r in rollers) * 10))
        opening = 100 - share if end == 4 else share
        size = place - at + 3 + len(targets)
        while at + size < len(statements) and statements[at + size][0] == "do" and call_of(
                statements[at + size][1])[0] in ("msleep", "set_roller_stop"):
            size += 1
            if sum(call_of(s[1])[0] == "set_roller_stop" for s in statements[first_stop:at + size]) == len(targets):
                break
        near = (opening > 50) == (end == 4)
        tile = self.make("roller_position", devices=targets, value=opening,
                         start="near" if near else "up" if end == 4 else "down")
        return self.same_code(tile, statements[at:at + size])

    # -- conditions

    def leading_reads(self, statements, at):
        """Variables that only hold a reading, declared in a row."""
        reads = {}
        while at < len(statements) and statements[at][0] == "var":
            declared = statements[at][1]
            if len(declared) != 1 or not self.is_reading(declared[0][1]):
                break
            reads[declared[0][0]] = declared[0][1]
            at += 1
        return reads, at

    @staticmethod
    def is_reading(node):
        if node and node[0] == "index" and node[2] == ("number", 0):
            return call_of(node[1])[0] == "get_modbus_register"
        return bool(_READERS.match(call_of(node)[0] or ""))

    def readings(self, statements, at):
        reads, place = self.leading_reads(statements, at)
        test = self.get(statements, place, "if")
        for name in reads:
            self.only_inside(name, statements[at:place + 1])
        need(reads)
        return self.condition_tile(test, reads, "if"), place + 1 - at

    def fill(self, node, reads):
        """The condition with the readings put in place of their variables."""
        if node[0] == "name":
            return reads.get(node[1], node)
        return tuple(self.fill(part, reads) if isinstance(part, tuple) and part else part for part in node)

    def is_guard(self, node):
        node = bare(node)
        if node[0] != "!=" or not self.is_reading(node[1]):
            return False
        function = call_of(node[1][1] if node[1][0] == "index" else node[1])[0]
        error = next((value for start, value in _ERRORS.items() if function.startswith(start)), -1)
        return node[2] == ("number", error)

    def without_guards(self, node):
        """Leaves out "the reading is valid", which every condition tile adds by itself."""
        if node[0] == "()":
            inner = self.without_guards(node[1])
            return inner and (("()", inner) if inner[0] in ("&&", "||") else inner)
        if node[0] == "||":
            parts = [self.without_guards(part) for part in flat(node, "||")]
            need(all(parts))
            return self.join("||", parts)
        if node[0] == "&&":
            terms = flat(node, "&&")
            rest = [self.without_guards(term) for term in terms if not self.is_guard(term)]
            need(all(rest))
            for term in terms:  # a guard of something that is not asked about is a condition of its own
                need(not self.is_guard(term) or not rest or self.mentions(rest, bare(term)[1]))
            return self.join("&&", rest) if rest else None
        return None if self.is_guard(node) else node

    @staticmethod
    def join(operator, parts):
        joined = parts[0]
        for part in parts[1:]:
            joined = (operator, joined, part)
        return joined

    def mentions(self, node, wanted):
        return node == wanted or (isinstance(node, (tuple, list)) and any(self.mentions(part, wanted) for part in node))

    def condition_tile(self, test, reads, kind, again=None, **params):
        _, condition, then, otherwise = test[:4]
        names = set(reads)
        condition = self.fill(condition, reads)
        guarded = False
        bare_condition = self.without_guards(condition)
        if bare_condition is None:
            # if (the readings are valid) { if (conditions) ... }
            need(not otherwise and len(then) == 1 and then[0][0] == "if")
            guarded = True
            _, condition, then, otherwise = then[0][:4]
            asked = self.fill(condition, reads)
            for guard in flat(self.fill(test[1], reads), "&&"):
                need(self.mentions(asked, bare(guard)[1]))
            bare_condition = self.without_guards(asked)
            need(bare_condition)
        if again:
            need(kind == "while" and not otherwise and then and then[0][0] == "do"
                 and then[0][1] == ("set", "=", ("name", again), ("number", 1)))
            then = then[1:]
            need(again not in names_in(then))
        if len(otherwise) == 1 and otherwise[0][0] == "if" and not otherwise[0][3] and bare_condition[0] == "||" \
                and all(self.is_guard(g) for g in flat(self.fill(otherwise[0][1], reads), "&&")):
            otherwise = otherwise[0][2]
        need(not names.intersection(names_in(then)) and not names.intersection(names_in(otherwise)))

        levels = self.levels(bare_condition, guarded)
        need(len(levels) == 1 or (kind == "if" and not otherwise))
        inside = {"then": self.block(then)}
        if kind == "if":
            inside["else"] = self.block(otherwise)
        for match, conditions in reversed(levels[1:]):
            inside = {"then": [self.make(kind, {"conditions": conditions, **inside}, match=match)], "else": []}
        return self.make(kind, {"conditions": levels[0][1], **inside}, match=levels[0][0], **params)

    def levels(self, node, guarded):
        """[(match, conditions)]; more than one means an "if" inside an "if"."""
        whole_one = self.attempt(self.single, node, node[0] != "||" or guarded)
        if whole_one:
            return [("all", [whole_one])]
        node = bare(node)
        if node[0] == "||":
            return [("any", self.terms(flat(node, "||"), "||"))]
        need(node[0] == "&&")
        simple, nested = [], []
        for term in flat(node, "&&"):
            if term[0] == "()" and not self.attempt(self.single, term, True):
                nested += self.levels(term[1], False)
            else:
                simple.append(term)
        return ([("all", self.terms(simple, "&&"))] if simple else []) + nested

    def terms(self, terms, operator):
        """Neighbours such as "from" and "to" of an hour range make one condition."""
        found, at = [], 0
        while at < len(terms):
            for end in range(min(len(terms), at + 7), at, -1):
                part = self.join(operator, terms[at:end])
                condition = self.attempt(self.single, part, end - at == 1)
                if condition:
                    found.append(condition)
                    at = end
                    break
            else:
                raise NoTile
        return found

    def single(self, node, many):
        node = bare(node)
        for matcher in (self.calendar, self.many_state) if many else (self.calendar,):
            found = self.attempt(matcher, node)
            if found:
                return found
        return self.comparison(node)

    def calendar(self, node):
        """Conditions on the clock alone: works out when they hold and finds the tile saying the same."""
        functions = {name for name in self.functions(node)}
        need(functions)
        if functions == {"get_wday"}:
            days = [day for day in range(7) if self.value(node, {"get_wday": day})]
            return self.make("weekdays", days=days)
        if functions <= {"get_hr", "get_min"}:
            holds = [bool(self.value(node, {"get_hr": m // 60, "get_min": m % 60})) for m in range(1440)]
            starts = [m for m in range(1440) if holds[m] and not holds[m - 1]]
            ends = [m for m in range(1440) if not holds[m] and holds[m - 1]]
            need(len(starts) == 1)
            return self.make("hours", start=f"{starts[0] // 60:02}:{starts[0] % 60:02}",
                             end=f"{ends[0] // 60:02}:{ends[0] % 60:02}")
        if functions == {"get_yday"}:
            holds = [bool(self.value(node, {"get_yday": day})) for day in range(366)]
            for start in range(1, 13):
                for end in range(1, 13):
                    first, after = _MONTH_STARTS[start - 1], _MONTH_STARTS[end]
                    if holds == [(first <= day < after) if start <= end else (day >= first or day < after)
                                 for day in range(366)]:
                        return self.make("months", start=start, end=end)
        raise NoTile

    def functions(self, node):
        if isinstance(node, tuple):
            name, arguments = call_of(node)
            if name:
                need(not arguments)
                yield name
                return
            need(node[0] in ("number", "()", "&&", "||", "not", "+", "*", *_FLIP))
            for part in node[1:]:
                yield from self.functions(part)

    def value(self, node, now):
        if node[0] == "call":
            return now[node[1][1]]
        if node[0] == "number":
            return node[1]
        parts = [self.value(part, now) for part in node[1:]]
        if len(parts) == 1:
            return not parts[0] if node[0] == "not" else parts[0]
        a, b = parts
        return {"&&": a and b, "||": a or b, "+": a + b, "*": a * b, "<": a < b, "<=": a <= b, ">": a > b,
                ">=": a >= b, "==": a == b, "!=": a != b}[node[0]]

    def compared(self, node):
        """(operator, reading, number) with the number always on the right."""
        node = bare(node)
        if node[0] == "not":
            operator, left, right = self.compared(node[1])
            return _NOT[operator], left, right
        if node[0] in _FLIP:
            operator, left, right = node
            if left[0] == "number":
                operator, left, right = _FLIP[operator], right, left
            return operator, left, right
        return "!=", node, ("number", 0)

    def on_or_off(self, operator, right):
        """The state (1 or 0) asked for by == 1, != 0, > 0 and so on."""
        value = num(right)
        if (operator, value) in (("==", 1), ("!=", 0), (">", 0), (">=", 1)):
            return 1
        need((operator, value) in (("==", 0), ("!=", 1), ("<", 1), ("<=", 0)))
        return 0

    def many_state(self, node):
        need(node[0] in ("&&", "||"))
        devices, states = [], set()
        for term in flat(node, node[0]):
            operator, left, right = self.compared(term)
            function, arguments = call_of(left)
            kind = {"get_dimmer": "dimmer"}.get(function) or _STATES.get(function, (None, None))[1]
            need(kind)
            devices.append(self.pair(kind, arguments))
            need(kind != "dimmer" or (operator, num(right)) != ("==", 1))
            states.add(self.on_or_off(operator, right))
        need(len(states) == 1)
        return self.make("many_state", match="any" if node[0] == "||" else "all", devices=devices, state=states.pop())

    def comparison(self, node):
        operator, left, right = self.compared(node)
        if left[0] == "index":
            function, arguments = call_of(left[1])
            need(function == "get_modbus_register" and left[2] == ("number", 0) and len(arguments) == 3)
            return self.make("modbus", device=self.modbus(arguments), op=operator, value=num(right))
        function, arguments = call_of(left)
        need(function)
        if function == "get_time":
            return self.sun(operator, right)
        if function in _METRICS:
            metric = _METRICS[function]
            value = tidy(num(right) * 100) if metric in _FRACTIONS else num(right)
            return self.make("weather", metric=metric, op=operator, value=value)
        if function == "get_weather_raining":
            return self.make("rain", raining=self.on_or_off(operator, right))
        if function == "get_light":
            return self.make("daylight", light=self.on_or_off(operator, right))
        if function in _STATES:
            kind, device = _STATES[function]
            return self.make(kind, device=self.pair(device, arguments), state=self.on_or_off(operator, right))
        if function == "Math.randInt":
            need(arguments == (("number", 1), ("number", 100)) and operator in ("<=", "<"))
            return self.make("chance", percent=num(right) - (operator == "<"))
        if function == "get_temperature_room":
            need(len(arguments) == 2)
            return self.make("room_temperature", place=self.place(whole(arguments[0]), whole(arguments[1])),
                             op=operator, value=num(right))
        if function in ("get_global", "get_global_file"):
            need(len(arguments) == 1)
            return self.make("variable_is", variable=self.variable(whole(arguments[0]), function.endswith("_file")),
                             op=operator, value=num(right))
        if function in ("get_roller", "get_input"):
            need(operator == "==")
            kind = function[4:]
            return self.make(kind + "_state", device=self.pair(kind, arguments), state=num(right))
        kind, devices = {"get_temperature": ("temperature", "heating"), "get_dimmer": ("dimmer_level", ("dimmer", "rgb")),
                         "get_recuperator": ("recuperator_gear", "recuperator"),
                         "get_counter_value": ("counter", "counter")}.get(function, (None, None))
        need(kind)
        return self.make(kind, device=self.pair(devices, arguments), op=operator, value=num(right))

    def sun(self, operator, node):
        offset = 0
        if node[0] in ("+", "-"):
            offset = round(num(node[2]) * 60)
            need(js_number(offset / 60) == js_number(num(node[2])))
            offset = offset if node[0] == "+" else -offset
            node = node[1]
        function, arguments = call_of(node)
        need(function in ("get_sunset_time", "get_sunrise_time") and not arguments)
        relation = {">=": ">=", ">": ">=", "<": "<", "<=": "<"}.get(operator)
        return self.make("sun", relation=relation, event=function[4:-5], offset=offset)

    # -- single commands

    def seconds(self, statement):
        need(statement[0] == "do")
        function, arguments = call_of(statement[1])
        need(function in ("sleep", "msleep") and len(arguments) == 1)
        return tidy(num(arguments[0]) / (1 if function == "sleep" else 1000))

    def modbus(self, arguments):
        return self.device("modbus", whole(arguments[0]), whole(arguments[1]), registerType=whole(arguments[2]))

    def many(self, statements, at):
        """The same command for several devices in a row, unless comments keep them apart."""
        function, _ = call_of(self.get(statements, at, "do")[1])
        group = {**{f"set_output_{o}": ("outputs_many", "operation", o, "output") for o in ("on", "off", "toggle")},
                 **{f"set_roller_{o}": ("rollers_many", "move", o, "roller") for o in ("up", "down", "stop")}}.get(function)
        need(group)
        kind, field, operation, device = group
        found, place = [], at
        while place < len(statements) and statements[place][0] == "do":
            name, arguments = call_of(statements[place][1])
            if name != function or len(arguments) != 2:
                break
            if place > at and self.comment_between(statements[place - 1], statements[place]):
                break
            target = self.pair(device, arguments)
            if target in found:
                break
            found.append(target)
            place += 1
        need(len(found) > 1)
        return self.make(kind, devices=found, **{field: operation}), place - at

    def comment_between(self, before, after):
        tokens = self.parser.tokens
        between = self.code[tokens[before[-1] - 1].end:tokens[after[-2]].start]
        # The generator puts the names of all the devices, with commas, next to the first of them.
        return bool(between.strip()) and not re.fullmatch(r"\s*//[^\n]*,[^\n]*\s*", between)

    def simple(self, statements, at):
        statement = statements[at]
        if statement[0] == "return" and statement[1] is None:
            return self.make("stop"), 1
        need(statement[0] == "do")
        function, arguments = call_of(statement[1])
        need(function)
        handler = getattr(self, "on_" + function, None)
        if handler:
            need(handler.__code__.co_argcount - 1 == len(arguments))
            return handler(*arguments), 1
        kind, device, count, fields = _COMMANDS.get(function, (None, None, 0, ()))
        need(kind and len(arguments) == 2 + count)
        values = {name: tidy(num(value) / scale) for (name, scale), value in zip(fields, arguments[2:])}
        fixed = {"mode": function[11:]} if kind == "roller_button" else {}
        return self.make(kind, device=self.pair(device, arguments), **values, **fixed), 1

    def on_sleep(self, value):
        function, arguments = call_of(value)
        if function == "Math.randInt":
            need(len(arguments) == 2)
            return self.make("sleep_random", low=num(arguments[0]), high=num(arguments[1]))
        return self.make("sleep", seconds=num(value))

    def on_msleep(self, value):
        return self.make("sleep", seconds=tidy(num(value) / 1000))

    def on_set_output_set(self, address, number, delay, time, last):
        need(last == ("number", 0))
        device = self.pair("output", (address, number))
        if num(delay) == 0:
            return self.make("output_for", device=device, seconds=tidy(num(time) / 10))
        return self.make("output_later", device=device, delay=tidy(num(delay) / 10), seconds=tidy(num(time) / 10))

    def on_set_dimmer_set3x(self, address, red, red_time, green, green_time, blue, blue_time):
        need(red_time == green_time == blue_time)
        levels = [num(channel) for channel in (red, green, blue)]
        need(all(0 <= level <= 100 for level in levels))
        color = "#" + "".join(f"{round(level * 255 / 100):02x}" for level in levels)
        need(_rgb_levels(color) == levels)
        return self.make("rgb_set", device=self.device("rgb", whole(address), None), color=color,
                         fade=tidy(num(red_time) / 100))

    def wave(self, kind, device, step, arguments):
        period = tidy(num(arguments[2]) * step)
        need(max(1, round(period / step)) == num(arguments[2]))
        return self.make(kind, device=self.pair(device, arguments), period=period)

    def on_set_dimmer_wave(self, address, number, steps):
        return self.wave("dimmer_wave", "dimmer", 0.23, (address, number, steps))

    def on_set_dimmer_wavergb(self, address, number, steps):
        return self.wave("rgb_wave", "rgb", 0.76, (address, number, steps))

    def on_set_water_block(self, until):
        need(until[0] == "+" and call_of(until[1])[0] == "get_time_t")
        return self.make("water_block", hours=tidy(num(until[2]) / 3600))

    @staticmethod
    def bits(node):
        mask = whole(node)
        return [bit for bit in range(32) if mask >> bit & 1]

    def area(self, levels, rooms):
        floors = [] if whole(levels) == _ALL else self.bits(levels)
        if whole(rooms) == _ALL:
            return {"floors": floors, "rooms": []}
        found = []
        for room in self.bits(rooms):
            fitting = [p for p in self.home["places"] if p["roomId"] == room]
            best = next((p for p in fitting if p["levelId"] in floors), fitting[0] if fitting else None)
            found.append(best["id"] if best else self.place(floors[0] if floors else 1, room))
        return {"floors": floors, "rooms": found}

    def on_set_group(self, groups, levels, rooms, subgroup, value):
        need(num(subgroup) == 0xFF)
        return self.make("group_lights", groups=self.bits(groups), value=num(value), **self.area(levels, rooms))

    def rollers(self, move, groups, levels, rooms, subgroup):
        directions = [] if num(subgroup) == 0xFF else self.bits(subgroup)
        need(directions or num(subgroup) == 0xFF)
        return self.make("group_rollers", move=move, groups=self.bits(groups), directions=directions,
                         **self.area(levels, rooms))

    def on_set_roller_groupup(self, groups, levels, rooms, subgroup):
        return self.rollers("up", groups, levels, rooms, subgroup)

    def on_set_roller_groupdown(self, groups, levels, rooms, subgroup):
        return self.rollers("down", groups, levels, rooms, subgroup)

    def on_set_roller_groupstop(self, groups, levels, rooms, subgroup):
        return self.rollers("stop", groups, levels, rooms, subgroup)

    def on_notification_send(self, number):
        return self.make("notify", device=self.device("notification", 0, whole(number)))

    @staticmethod
    def text(node):
        need(node[0] == "string")
        return node[1]

    def on_notification_send_text(self, number, title, message):
        time = message[0] == "+"
        if time:  # "text" + " " + hours + ":" + minutes, added from the left
            parts = flat(message, "+")
            need(parts[1:] == _CLOCK)
            message = parts[0]
        return self.make("notify_text", device=self.device("notification", 0, whole(number)), title=self.text(title),
                         message=self.text(message), time=time)

    def on_send_udp(self, host, port, data):
        if (host, port) == (("string", "127.0.0.1"), ("number", 5010)) and data[0] == "string":
            parts = data[1].split(";;")
            if parts[0] == "sonos" and len(parts) > 2:
                return self.sonos(parts[1], parts[2], parts[3:])
        return self.send("udp", host, port, data)

    def on_send_tcp(self, host, port, data):
        return self.send("tcp", host, port, data)

    def send(self, kind, host, port, data):
        parts = flat(data, "+")
        ending = [("call", ("get", ("name", "String"), "fromCharCode"), (("number", code),)) for code in (13, 10)]
        need(len(parts) == 1 or parts[1:] == ending)
        return self.make(kind, host=self.text(host), port=num(port), data=self.text(parts[0]), crlf=len(parts) > 1)

    def sonos(self, command, zone, rest):
        need(zone)
        device = self.device("sonos", 0, 0, zone=zone)
        if command == "volume":
            need(len(rest) == 1 and rest[0].isdecimal())
            return self.make("sonos_volume", device=device, value=int(rest[0]))
        if command in ("say", "say_restore"):
            need(len(rest) == 3 and rest[2].isdecimal())
            return self.make("sonos_say", device=device, message=rest[0], language=rest[1], volume=int(rest[2]),
                             restore=command == "say_restore")
        need(not rest)
        return self.make("sonos", device=device, command=command)

    def on_set_modbus_register(self, address, number, register, value):
        return self.make("modbus_write", device=self.modbus((address, number, register)), value=num(value))

    def on_set_global(self, slot, value):
        return self.set_variable(slot, value, False)

    def on_set_global_file(self, slot, value):
        return self.set_variable(slot, value, True)

    def set_variable(self, slot, value, persistent):
        operation = "set"
        if value[0] in ("+", "-"):
            getter = "get_global_file" if persistent else "get_global"
            need(value[1] == ("call", ("name", getter), (slot,)))
            operation, sign = "add", 1 if value[0] == "+" else -1
            value = ("number", sign * num(value[2]))
        return self.make("variable_set", operation=operation, variable=self.variable(whole(slot), persistent),
                         value=num(value))

    def on_printstr(self, message):
        return self.make("log", message=self.text(message))


# function: (tile, type of device, further arguments, their fields and what to divide them by)
_COMMANDS = {
    "set_output_on": ("output_on", "output", 0, ()),
    "set_output_off": ("output_off", "output", 0, ()),
    "set_output_toggle": ("output_toggle", "output", 0, ()),
    "set_dimmer_set": ("dimmer_set", "dimmer", 2, (("value", 1), ("fade", 100))),
    "set_dimmer_settime": ("dimmer_for", "dimmer", 3, (("value", 1), ("fade", 100), ("hold", 1))),
    "set_dimmer_toggle": ("dimmer_toggle", "dimmer", 2, (("value", 1), ("fade", 100))),
    "set_roller_up": ("roller_up", "roller", 0, ()),
    "set_roller_down": ("roller_down", "roller", 0, ()),
    "set_roller_stop": ("roller_stop", "roller", 0, ()),
    "set_roller_step": ("roller_button", "roller", 0, ()),
    "set_roller_upstop": ("roller_button", "roller", 0, ()),
    "set_roller_downstop": ("roller_button", "roller", 0, ()),
    "set_heatprofile": ("heat_profile", "heating", 1, (("profile", 1),)),
    "set_recuperatorset": ("recuperator_set", "recuperator", 1, (("gear", 1),)),
    "set_recuperatorstop": ("recuperator_stop", "recuperator", 0, ()),
    "set_climaon": ("climate_on", "climate", 0, ()),
    "set_climaoff": ("climate_off", "climate", 0, ()),
    "set_water_on": ("water_on", "watering", 1, (("minutes", 1),)),
    "set_water_off": ("water_off", "watering", 0, ()),
}


def read_script(code, home, used=()):
    """Tiles for the code, the devices, variables and rooms they need, and what has no tile.

    Raises CodeError (a ValueError) when the code is not correct.
    """
    if len(code) > _LONGEST:
        raise ValueError(tr("Kod ma {0} znaków, a skrypt dla modułu najwyżej {1}", len(code), catalog.SCRIPT_LIMIT))
    try:
        return _read(code, home, used)
    except RecursionError:
        raise ValueError(tr("Kod jest zbyt złożony, podziel go na mniejsze części")) from None


def _read(code, home, used):
    code = code.replace("\r\n", "\n").replace("\r", "\n").replace("\ufeff", "")
    reader = Reader(code, home, used)
    if not reader.program:
        raise ValueError(tr("Wklej kod skryptu, tu nie ma żadnych poleceń"))
    tiles = reader.block(reader.program)
    builder = _Script(reader.home, None)
    broken = {p["tileId"] for p in validate_script({"tiles": tiles}, {**reader.home, "scripts": []})
              if p["level"] == "error"}
    builder.block(tiles, broken)
    made = Parser("\n".join(line for line, _ in builder.lines)).program()
    exact = not broken and shape(made, {}) == shape(reader.program, {})
    return {"tiles": tiles, "added": reader.added, "own": reader.own, "exact": exact}
