"""Finds devices in code pasted from DEIMIC Configurator."""
import re

_PAIR_FUNCTIONS = {
    "output": r"set_output_(?:on|off|toggle|set)|get_output",
    "input": r"get_input",
    "dimmer": r"set_dimmer_(?:set|settime|toggle|wave)|get_dimmer",
    "rgb": r"set_dimmer_wavergb",
    "roller": r"set_roller_(?:upstop|downstop|up|down|stop|step)|get_roller",
    "heating": r"set_heatprofile|get_temperature|get_heat",
    "recuperator": r"set_recuperator(?:set|stop)|get_recuperator",
    "climate": r"set_clima(?:on|off)",
    "watering": r"set_water_(?:on|off)|get_water",
    "counter": r"get_counter_value",
}

_PATTERNS = [
    (kind, re.compile(rf"\b(?:{names})\s*\(\s*(\d+)\s*,\s*(\d+)\s*[,)]"))
    for kind, names in _PAIR_FUNCTIONS.items()
]
_RGB_SET = re.compile(r"\bset_dimmer_set3x\s*\(\s*(\d+)\s*,")
_MODBUS = re.compile(r"\b[sg]et_modbus_register\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-3])\s*[,)]")
_NOTIFICATION = re.compile(r"\bnotification_send(?:_text)?\s*\(\s*(\d+)\s*[,)]")


def _key(device):
    return (device["type"], device.get("address"), device.get("number"), device.get("registerType"))


def find_devices(code, known=()):
    """Returns devices mentioned in the code that are not already known, in order of appearance."""
    found = []
    for kind, pattern in _PATTERNS:
        for match in pattern.finditer(code):
            found.append((match.start(), {"type": kind, "address": int(match[1]), "number": int(match[2])}))
    for match in _RGB_SET.finditer(code):
        found.append((match.start(), {"type": "rgb", "address": int(match[1]), "number": 0}))
    for match in _MODBUS.finditer(code):
        found.append((match.start(), {"type": "modbus", "address": int(match[1]), "number": int(match[2]),
                                      "registerType": int(match[3])}))
    for match in _NOTIFICATION.finditer(code):
        found.append((match.start(), {"type": "notification", "address": 0, "number": int(match[1])}))

    seen = {_key(device) for device in known}
    result = []
    for _, device in sorted(found, key=lambda pair: pair[0]):
        if _key(device) not in seen:
            seen.add(_key(device))
            result.append(device)
    return result
