"""Checks a script against the catalog and reports problems per tile and field."""
import math
import re

from studio.i18n import tr
from studio import catalog
from studio.minify import TokenError, is_balanced, tokenize

_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def problem(message, tile_id=None, field=None, level="error"):
    return {"tileId": tile_id, "field": field, "message": message, "level": level}


def walk(tiles):
    """Yields every tile of a tree, conditions included."""
    for tile in tiles or []:
        yield tile
        for key in ("conditions", "then", "else"):
            yield from walk(tile.get(key))


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _is_int(value):
    return _is_number(value) and float(value).is_integer()


def _check_field(spec, value, home):
    """Returns an error message or None."""
    kind = spec["type"]
    if kind == "device":
        found = next((d for d in home["devices"] if d["id"] == value), None)
        if found is None:
            return tr("Wybierz urządzenie")
        if found["type"] not in spec["deviceTypes"]:
            return tr("To urządzenie ma niewłaściwy typ")
    elif kind == "devices":
        if not isinstance(value, list) or not value:
            return tr("Wybierz co najmniej jedno urządzenie")
        types = {d["id"]: d["type"] for d in home["devices"]}
        if (any(not isinstance(item, str) or types.get(item) not in spec["deviceTypes"] for item in value)
                or len(set(value)) != len(value)):
            return tr("Wybierz urządzenia ponownie")
    elif kind == "number":
        if not _is_number(value):
            return tr("Podaj liczbę")
        if spec["integer"] and not _is_int(value):
            return tr("Podaj liczbę całkowitą")
        if not spec["min"] <= value <= spec["max"]:
            return tr("Zakres: od {0} do {1}", spec['min'], spec['max'])
    elif kind == "select":
        if value not in [option[0] for option in spec["options"]]:
            return tr("Wybierz wartość z listy")
    elif kind == "multi":
        allowed = [option[0] for option in spec["options"]]
        if not isinstance(value, list) or any(item not in allowed for item in value):
            return tr("Nieznana pozycja na liście")
        if spec["name"] == "groups" and not value:
            return tr("Zaznacz co najmniej jedną grupę")
    elif kind == "weekdays":
        if not isinstance(value, list) or not value or any(d not in range(7) for d in value):
            return tr("Zaznacz co najmniej jeden dzień")
    elif kind == "time":
        if not isinstance(value, str) or not _TIME.match(value):
            return tr("Podaj godzinę jako GG:MM")
    elif kind == "color":
        if not isinstance(value, str) or not _COLOR.match(value):
            return tr("Wybierz kolor")
    elif kind == "text":
        if not isinstance(value, str) or (not spec["optional"] and not value.strip()):
            return tr("Uzupełnij tekst")
    elif kind == "code":
        if not isinstance(value, str) or not value.strip():
            return tr("Wpisz kod albo usuń kafelek")
    elif kind == "variable":
        if not any(v["id"] == value for v in home["variables"]):
            return tr("Wybierz zmienną")
    elif kind == "place":
        if not any(p["id"] == value for p in home["places"]):
            return tr("Wybierz pokój")
    elif kind == "places":
        known = {p["id"] for p in home["places"]}
        if not isinstance(value, list) or any(item not in known for item in value):
            return tr("Nieznany pokój")
    elif kind == "floors":
        if not isinstance(value, list) or any(not _is_int(item) or not 0 <= item <= 31 for item in value):
            return tr("Nieznane piętro")
    elif kind == "flag":
        if not isinstance(value, bool):
            return tr("Zaznacz albo odznacz")
    return None


def _check_extra(tile, home):
    """Rules that involve more than one field."""
    kind, params = tile["kind"], tile.get("params", {})
    if kind == "hours" and params.get("start") == params.get("end"):
        return [("end", tr("Początek i koniec muszą się różnić"))]
    if kind == "sleep_random" and _is_number(params.get("low")) and _is_number(params.get("high")) \
            and params["low"] > params["high"]:
        return [("high", tr("Druga liczba nie może być mniejsza od pierwszej"))]
    if kind == "roller_position" and isinstance(params.get("devices"), list) and params.get("value") not in (0, 100):
        missing = [d["label"] for d in home["devices"] if d["id"] in params["devices"]
                   and not (d.get("travelUp") and d.get("travelDown"))]
        if missing:
            return [("devices", tr("Wpisz czasy przejazdu w zakładce Urządzenia: {0}", ', '.join(missing)))]
    if kind.startswith("sonos"):
        zone = next((d.get("zone", "") for d in home["devices"] if d["id"] == params.get("device")), "")
        if ";;" in zone or ";;" in str(params.get("message", "")):
            return [("message", tr("Tekst i nazwa strefy nie mogą zawierać ;;"))]
    if kind == "modbus_write":
        target = next((d for d in home["devices"] if d["id"] == params.get("device")), None)
        if target and target.get("registerType") not in (0, 3):
            return [("device", tr("Zapisać można tylko coil i holding register"))]
        if target and target.get("registerType") == 0 and params.get("value") not in (0, 1):
            return [("value", tr("Coil przyjmuje 0 albo 1"))]
    return []


def code_problem(code, expression=False):
    """Why this code would break the script around it, or None."""
    try:
        tokens = tokenize(code)
    except TokenError as error:
        return str(error)
    if not is_balanced(tokens):
        return tr("Nawiasy się nie zgadzają")
    if expression:
        if any(kind == "comment" for kind, _, _ in tokens):
            return tr("Warunek nie może mieć komentarzy")
        if any(text == ";" for kind, text, _ in tokens if kind == "punct"):
            return tr("Warunek to jedno wyrażenie, bez średnika")
    return None


def check_block(definition):
    """Problems with a block the user wrote, as a list of messages."""
    messages = []
    if not str(definition.get("name", "")).strip():
        messages.append(tr("Nazwij blok"))
    if definition.get("category") not in ("action", "condition"):
        messages.append(tr("Wybierz: instrukcja albo warunek"))
    code = str(definition.get("code", ""))
    if not code.strip():
        messages.append(tr("Wpisz kod"))
    names = [param.get("name") for param in definition.get("params", [])]
    if any(param.get("type") not in catalog.PARAM_TYPES for param in definition.get("params", [])):
        messages.append(tr("Nieznany typ parametru"))
    if len(set(names)) != len(names):
        messages.append(tr("Dwa parametry mają tę samą nazwę"))
    params = {param.get("name"): param for param in definition.get("params", [])}
    for name, part in catalog.PLACEHOLDER.findall(code):
        if name not in params:
            messages.append(tr("Brak parametru dla {{{0}}}", name))
        elif part and params[name].get("type") != "device":
            messages.append(tr("{0}.{1}: tylko urządzenie ma adres i numer", name, part))
    plain = catalog.PLACEHOLDER.sub("0", code)
    if "{{" in plain:
        messages.append(tr("Niepoprawny zapis {{parametru}}"))
    elif code.strip():
        broken = code_problem(plain, definition.get("category") == "condition")
        if broken:
            messages.append(broken)
    return messages


def _used_slots(home):
    """Maps a global variable number to the number of its owners."""
    owners = {}
    for var in home["variables"]:
        owners[var["slot"]] = owners.get(var["slot"], 0) + 1
    for script in home["scripts"]:
        for tile in walk(script.get("tiles")):
            if tile.get("kind") in catalog.SLOT_KINDS:
                slot = tile.get("params", {}).get("slot")
                owners[slot] = owners.get(slot, 0) + 1
    return owners


def validate_script(script, home):
    problems = []
    slots = _used_slots(home)
    tiles_by_kind = catalog.tiles_for(home)
    blocks = {catalog.USER_PREFIX + d["id"]: d for d in home.get("customTiles", [])}

    def check(tiles, category):
        for tile in tiles or []:
            tile_id = tile.get("id")
            spec = tiles_by_kind.get(tile.get("kind"))
            if spec is None or (spec["category"] == "condition") != (category == "condition"):
                problems.append(problem(tr("Tego kafelka nie można tu użyć"), tile_id))
                continue
            params = tile.get("params", {})
            for field in spec["fields"]:
                message = _check_field(field, params.get(field["name"]), home)
                if message:
                    problems.append(problem(message, tile_id, field["name"]))
            for field, message in _check_extra(tile, home):
                problems.append(problem(message, tile_id, field))
            if spec["kind"] in blocks:
                problems.extend(problem(message, tile_id) for message in check_block(blocks[spec["kind"]]))
            if spec["kind"] == "custom" and isinstance(params.get("code"), str):
                broken = code_problem(params["code"])
                if broken:
                    problems.append(problem(broken, tile_id, "code"))
            if spec["kind"] in catalog.SLOT_KINDS:
                slot = params.get("slot")
                if not _is_int(slot) or slot < 0:
                    problems.append(problem(tr("Brak numeru zmiennej: usuń kafelek i dodaj go ponownie"), tile_id))
                elif slots.get(slot, 0) > 1:
                    problems.append(problem(tr("Zmienna {0} jest używana w dwóch miejscach", slot), tile_id))
            if "conditions" in spec["containers"] and not tile.get("conditions"):
                problems.append(problem(tr("Dodaj warunek"), tile_id))
            if spec["kind"] == "while" and tile.get("then") and not any(
                    inner.get("kind") in ("sleep", "sleep_random") for inner in walk(tile["then"])):
                problems.append(problem(tr("Dodaj w środku „Czekaj”, inaczej pętla obciąży moduł"), tile_id,
                                        level="warning"))
            if "then" in spec["containers"] and not tile.get("then") and not tile.get("else"):
                problems.append(problem(tr("Blok jest pusty"), tile_id, level="warning"))
            check(tile.get("conditions"), "condition")
            check(tile.get("then"), "body")
            check(tile.get("else"), "body")

    check(script.get("tiles"), "body")
    return problems
