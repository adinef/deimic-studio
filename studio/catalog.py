"""Single source of truth for device types, tiles and templates.

The frontend draws tiles from this data and the generator turns them into code.
A sentence holds field placeholders such as "Włącz {device}".
"""

import re

SCRIPT_LIMIT = 4095

USER_PREFIX = "user_"
# {{name}}, {{name.address}} or {{name.number}} inside the code of a user block
PLACEHOLDER = re.compile(r"\{\{\s*(\w+)(?:\.(address|number))?\s*\}\}")
PARAM_TYPES = ("device", "number", "text", "variable")

# address/number: caption of the input in the UI, None when the type does not use it
# example, about: only where the name alone says too little
DEVICE_TYPES = {
    "output": {"label": "Wyjście", "example": "światło, gniazdko", "address": "Adres", "number": "Nr wyjścia",
               "about": "To, co Deimic włącza i wyłącza: światło, gniazdko, pompa. W symulacji wygląda jak lampa."},
    "dimmer": {"label": "Ściemniacz", "address": "Adres", "number": "Nr kanału"},
    "rgb": {"label": "RGB", "address": "Adres", "number": "Nr kanału"},
    "roller": {"label": "Roleta", "address": "Adres", "number": "Nr rolety"},
    "input": {"label": "Wejście", "example": "przycisk, czujnik", "address": "Adres", "number": "Nr wejścia",
              "about": "To, co daje znać Deimicowi: przycisk, czujnik ruchu. Samo niczego nie włącza, za to może uruchomić "
                       "skrypt."},
    "heating": {"label": "Ogrzewanie", "address": "Adres", "number": "Nr sekcji"},
    "recuperator": {"label": "Rekuperator", "address": "Adres", "number": "Numer"},
    "climate": {"label": "Klimakonwektor", "address": "Adres", "number": "Numer"},
    "watering": {"label": "Podlewanie", "address": "Adres", "number": "Nr sekcji"},
    "counter": {"label": "Licznik", "address": "Adres", "number": "Nr wejścia"},
    "modbus": {"label": "Rejestr Modbus", "address": "Nr urządzenia", "number": "Adres rejestru"},
    "notification": {"label": "Powiadomienie", "address": None, "number": "Numer"},
    "sonos": {"label": "Strefa Sonos", "address": None, "number": None},
}

REGISTER_TYPES = [[0, "Coil"], [1, "Discrete input"], [2, "Input register"], [3, "Holding register"]]

COMPARISONS = [[">", "więcej niż"], [">=", "co najmniej"], ["<", "mniej niż"], ["<=", "najwyżej"],
               ["==", "równe"], ["!=", "różne od"]]
ON_OFF = [[1, "włączone"], [0, "wyłączone"]]
WEATHER_METRICS = [["temp", "temperatura (°C)"], ["temp_min", "temp. minimalna dziś (°C)"],
                   ["temp_max", "temp. maksymalna dziś (°C)"], ["wind", "wiatr (m/s)"],
                   ["wind_dir", "kierunek wiatru (°)"], ["cloud", "zachmurzenie (%)"],
                   ["humidity", "wilgotność (%)"], ["pressure", "ciśnienie (hPa)"]]
LIGHT_GROUPS = [[1, "Światła"], [2, "Gniazdka i radio"], [3, "Bramy"], [4, "Światła zewnętrzne"],
                [5, "LED"], [6, "Techniczne"]]
ROLLER_GROUPS = [[1, "Rolety"], [2, "Żaluzje fasadowe"], [4, "Markizy"], [5, "Projektor"]]
DIRECTIONS = [[0, "N"], [1, "NE"], [2, "E"], [3, "SE"], [4, "S"], [5, "SW"], [6, "W"], [7, "NW"]]
MONTHS = [[number, name] for number, name in enumerate(
    ["styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec", "lipiec", "sierpień", "wrzesień",
     "październik", "listopad", "grudzień"], start=1)]
SONOS_COMMANDS = [["play", "Odtwarzaj"], ["pause", "Pauza"], ["play_pause", "Odtwarzaj lub pauza"],
                  ["stop", "Zatrzymaj"], ["next", "Następny utwór"], ["previous", "Poprzedni utwór"],
                  ["mute", "Wycisz"], ["unmute", "Cofnij wyciszenie"], ["snapshot", "Zapamiętaj stan"],
                  ["restore", "Przywróć stan"]]


def _field(name, kind, **extra):
    return {"name": name, "type": kind, **extra}


def device(*types, name="device"):
    return _field(name, "device", deviceTypes=list(types))


def number(name, default, minimum, maximum, integer=True):
    return _field(name, "number", default=default, min=minimum, max=maximum, integer=integer)


def select(name, options, default=None):
    return _field(name, "select", options=options, default=options[0][0] if default is None else default)


def text(name, default="", optional=False, placeholder=""):
    return _field(name, "text", default=default, optional=optional, placeholder=placeholder)


def multi(name, options, default=None):
    """A multiple choice; an empty selection is meaningful only when the tile says so."""
    return _field(name, "multi", options=options, default=default or [])


def clock(name, default):
    return _field(name, "time", default=default)


def variable():
    return _field("variable", "variable")


def flag(name, label, default=False):
    return _field(name, "flag", label=label, default=default)


def devices(*types):
    return _field("devices", "devices", deviceTypes=list(types), default=[])


def _tile(kind, group, category, title, sentence, fields=(), containers=(), hint=""):
    return {"kind": kind, "group": group, "category": category, "title": title, "sentence": sentence,
            "fields": list(fields), "containers": list(containers), "hint": hint}


def _action(kind, group, title, sentence, *fields, hint=""):
    return _tile(kind, group, "action", title, sentence, fields, hint=hint)


def _condition(kind, title, sentence, *fields, hint=""):
    return _tile(kind, "Warunki", "condition", title, sentence, fields, hint=hint)


_floors = _field("floors", "floors", default=[])
_rooms = _field("rooms", "places", default=[])
_value = number("value", 0, -1000000, 1000000)

TILES = [
    _tile("if", "Logika", "logic", "Jeżeli", "Jeżeli spełnione są {match}",
          [select("match", [["all", "wszystkie warunki"], ["any", "dowolny z warunków"]])],
          ["conditions", "then", "else"]),
    _tile("once_per_day", "Logika", "logic", "Raz dziennie", "Najwyżej raz dziennie", containers=["then"]),
    _tile("throttle", "Logika", "logic", "Nie częściej niż", "Nie częściej niż co {minutes} min",
          [number("minutes", 10, 1, 10080)], ["then"]),
    _tile("sleep", "Logika", "logic", "Czekaj", "Czekaj {seconds} s",
          [number("seconds", 1, 0.1, 3600, integer=False)]),
    _tile("sleep_random", "Logika", "logic", "Czekaj losowo", "Czekaj losowo od {low} do {high} s",
          [number("low", 60, 0, 3600), number("high", 600, 1, 3600)],
          hint="Przydatne do udawania obecności: światła nie zapalają się co do minuty."),
    _tile("repeat", "Logika", "logic", "Powtórz", "Powtórz {count} razy", [number("count", 3, 1, 1000)], ["then"]),
    _tile("while", "Logika", "logic", "Powtarzaj, dopóki",
          "Powtarzaj, dopóki spełnione są {match}, najwyżej {limit} razy",
          [select("match", [["all", "wszystkie warunki"], ["any", "dowolny z warunków"]]),
           number("limit", 100, 1, 5000)], ["conditions", "then"],
          hint="Warunki są sprawdzane przed każdym powtórzeniem. Wstaw do środka „Czekaj”, żeby nie obciążać modułu."),
    _tile("hold", "Logika", "logic", "Długie przytrzymanie",
          "Odczekaj {seconds} s i wykonaj, jeżeli w tym czasie nic nie zmieniło zmiennej {variable}",
          [number("seconds", 2, 0.1, 3600, integer=False), variable()], ["then"],
          hint="Przytrzymanie: ten skrypt na „włączenie” przycisku, a na „wyłączenie” osobny skrypt z „Ustaw "
               "zmienną” na 0. Bez drugiego skryptu działa jak odliczanie od ostatniego wywołania, np. od ostatniego "
               "ruchu. Zmienna musi być używana tylko do tego."),
    _tile("stop", "Logika", "logic", "Zakończ skrypt", "Zakończ skrypt"),

    _condition("hours", "Godziny", "Godzina od {start} do {end}", clock("start", "08:00"), clock("end", "16:00")),
    _condition("weekdays", "Dni tygodnia", "Dzień to {days}",
               _field("days", "weekdays", default=[1, 2, 3, 4, 5])),
    _condition("months", "Miesiące", "Jest miesiąc od {start} do {end}", select("start", MONTHS, 6),
               select("end", MONTHS, 8),
               hint="Łącznie z oboma miesiącami, także przez Nowy Rok. W roku przestępnym granica przesuwa się o dzień."),
    _condition("daylight", "Dzień lub noc", "Jest {light}", select("light", [[1, "dzień"], [0, "noc"]])),
    _condition("sun", "Wschód i zachód", "Jest {relation} {event}, przesunięcie {offset} min",
               select("relation", [[">=", "po"], ["<", "przed"]]),
               select("event", [["sunset", "zachodzie słońca"], ["sunrise", "wschodzie słońca"]]),
               number("offset", 0, -720, 720)),
    _condition("weather", "Pogoda", "Pogoda: {metric} {op} {value}", select("metric", WEATHER_METRICS),
               select("op", COMPARISONS), number("value", 22, -1000, 2000, integer=False)),
    _condition("rain", "Deszcz", "Na zewnątrz {raining}", select("raining", [[1, "pada"], [0, "nie pada"]])),
    _condition("temperature", "Temperatura sekcji", "Temperatura {device} {op} {value} °C",
               device("heating"), select("op", COMPARISONS), number("value", 21, -50, 100, integer=False)),
    _condition("room_temperature", "Temperatura pokoju", "Temperatura w {place} {op} {value} °C",
               _field("place", "place"), select("op", COMPARISONS), number("value", 21, -50, 100, integer=False)),
    _condition("output_state", "Stan wyjścia", "{device} jest {state}", device("output"), select("state", ON_OFF)),
    _condition("dimmer_level", "Poziom ściemniacza", "{device} {op} {value} %",
               device("dimmer", "rgb"), select("op", COMPARISONS), number("value", 0, 0, 100)),
    _condition("roller_state", "Stan rolety", "{device} {state}", device("roller"),
               select("state", [[4, "jest na górze"], [5, "jest na dole"], [2, "jedzie w górę"],
                                [3, "jedzie w dół"], [1, "stoi zatrzymana"], [6, "czeka na zmianę kierunku"],
                                [0, "ma nieznane położenie"]])),
    _condition("many_state", "Stan wielu urządzeń", "{match} z: {devices} {state}",
               select("match", [["any", "Którekolwiek"], ["all", "Każde"]]),
               devices("output", "dimmer", "heating", "watering"),
               select("state", [[1, "jest włączone"], [0, "jest wyłączone"]]),
               hint="Np. włącz pompę, gdy grzeje którakolwiek sekcja."),
    _condition("water_state", "Stan podlewania", "Podlewanie {device} jest {state}", device("watering"),
               select("state", ON_OFF)),
    _condition("chance", "Losowo", "Losowo, z szansą {percent} %", number("percent", 50, 1, 99)),
    _condition("input_state", "Stan wejścia", "{device}: {state}", device("input"),
               select("state", [[1, "krótkie kliknięcie"], [2, "długie kliknięcie"], [0, "brak sygnału"]])),
    _condition("heat_state", "Stan grzania", "Grzanie {device} jest {state}", device("heating"),
               select("state", ON_OFF)),
    _condition("recuperator_gear", "Bieg rekuperatora", "Bieg {device} {op} {value}", device("recuperator"),
               select("op", COMPARISONS), number("value", 1, 0, 4)),
    _condition("variable_is", "Zmienna", "Zmienna {variable} {op} {value}", variable(),
               select("op", COMPARISONS, "=="), _value),
    _condition("counter", "Licznik impulsów", "{device} {op} {value}", device("counter"),
               select("op", COMPARISONS), _value),
    _condition("modbus", "Odczyt Modbus", "{device} {op} {value}", device("modbus"),
               select("op", COMPARISONS, "=="), _value),

    _action("output_on", "Światła i wyjścia", "Włącz", "Włącz {device}", device("output")),
    _action("output_off", "Światła i wyjścia", "Wyłącz", "Wyłącz {device}", device("output")),
    _action("output_toggle", "Światła i wyjścia", "Przełącz", "Przełącz {device}", device("output")),
    _action("output_for", "Światła i wyjścia", "Włącz na czas", "Włącz {device} na {seconds} s",
            device("output"), number("seconds", 60, 1, 86400)),
    _action("output_later", "Światła i wyjścia", "Włącz z opóźnieniem", "Włącz {device} za {delay} s na {seconds} s",
            device("output"), number("delay", 30, 1, 86400), number("seconds", 60, 1, 86400),
            hint="Odlicza sam moduł, więc skrypt od razu idzie dalej."),
    _action("output_blink", "Światła i wyjścia", "Zamrugaj", "Zamrugaj {device} {count} razy, zmiana co {pause} s",
            device("output"), number("count", 3, 1, 100), number("pause", 0.5, 0.1, 60, integer=False),
            hint="Na końcu wraca do stanu sprzed mrugania."),
    _action("outputs_many", "Światła i wyjścia", "Wiele wyjść naraz", "{operation}: {devices}",
            select("operation", [["on", "Włącz"], ["off", "Wyłącz"], ["toggle", "Przełącz"]], "off"),
            devices("output")),
    _action("dimmer_set", "Światła i wyjścia", "Ustaw ściemniacz", "Ustaw {device} na {value} % w {fade} s",
            device("dimmer"), number("value", 50, 0, 100), number("fade", 1, 0, 600, integer=False)),
    _action("dimmer_for", "Światła i wyjścia", "Ściemniacz na czas",
            "Ustaw {device} na {value} % w {fade} s, zgaś po {hold} s", device("dimmer"),
            number("value", 70, 1, 100), number("fade", 1, 0, 600, integer=False),
            number("hold", 120, 1, 86400)),
    _action("dimmer_toggle", "Światła i wyjścia", "Przełącz ściemniacz", "Przełącz {device} ({value} %) w {fade} s",
            device("dimmer"), number("value", 100, 1, 100), number("fade", 1, 0, 600, integer=False)),
    _action("dimmer_step", "Światła i wyjścia", "Jaśniej lub ciemniej", "{direction} {device} o {step} % w {fade} s",
            select("direction", [["up", "Rozjaśnij"], ["down", "Przyciemnij"]]), device("dimmer"),
            number("step", 20, 1, 100), number("fade", 0.5, 0, 600, integer=False),
            hint="Liczy od obecnej jasności i zatrzymuje się na 0 albo 100 %."),
    _action("dimmer_wave", "Światła i wyjścia", "Fala ściemniacza", "Uruchom lub zatrzymaj falę {device}, krok {period} s",
            device("dimmer"), number("period", 1.15, 0.23, 60, integer=False)),
    _action("rgb_set", "Światła i wyjścia", "Kolor RGB", "Ustaw kolor {device} na {color} w {fade} s",
            device("rgb"), _field("color", "color", default="#ff9933"),
            number("fade", 1, 0, 600, integer=False)),
    _action("rgb_wave", "Światła i wyjścia", "Fala RGB", "Uruchom lub zatrzymaj falę {device}, krok {period} s",
            device("rgb"), number("period", 1.5, 0.76, 60, integer=False)),
    _action("roller_up", "Rolety", "Podnieś roletę", "Podnieś {device}", device("roller")),
    _action("roller_down", "Rolety", "Opuść roletę", "Opuść {device}", device("roller")),
    _action("roller_stop", "Rolety", "Zatrzymaj roletę", "Zatrzymaj {device}", device("roller")),
    _action("roller_position", "Rolety", "Otwórz częściowo", "Ustaw {devices} na {value} % otwarcia, zaczynając {start}",
            devices("roller"), number("value", 50, 0, 100),
            select("start", [["near", "od bliższego końca"], ["down", "od dołu"], ["up", "od góry"]]),
            hint="0 % to zamknięta, 100 % otwarta. Deimic nie zna położenia rolety, więc najpierw jedzie ona do końca, "
                 "a potem tyle czasu, ile trzeba. Położenie jest przybliżone, a skrypt czeka, aż rolety staną. "
                 "Czasy przejazdu wpisz przy rolecie w zakładce Urządzenia."),
    _action("roller_vent", "Rolety", "Rozszczelnij roletę", "Rozszczelnij {device}, podnosząc przez {seconds} s {only}",
            device("roller"), number("seconds", 5, 0.1, 120, integer=False),
            _field("only", "flag", label="tylko gdy jest na dole", default=True)),
    _action("roller_tilt", "Rolety", "Przechyl lamele", "Przechyl lamele {device} {direction}, {count} razy po {pulse} ms",
            device("roller"), select("direction", [["up", "w górę"], ["down", "w dół"]]),
            number("count", 3, 1, 50), number("pulse", 50, 20, 2000),
            hint="Krótkie impulsy silnika. Czas i liczbę impulsów dobierz do swoich żaluzji."),
    _action("roller_button", "Rolety", "Roleta jednym przyciskiem", "{device}: {mode}", device("roller"),
            select("mode", [["step", "kolejno góra, stop, dół, stop"], ["upstop", "podnieś, a w ruchu zatrzymaj"],
                            ["downstop", "opuść, a w ruchu zatrzymaj"]])),
    _action("rollers_many", "Rolety", "Wiele rolet naraz", "{move}: {devices}",
            select("move", [["up", "Podnieś"], ["down", "Opuść"], ["stop", "Zatrzymaj"]], "down"), devices("roller")),
    _action("heat_profile", "Klimat", "Profil ogrzewania", "Ustaw {device} na profil {profile}",
            device("heating"), select("profile", [[0, "wyłączone"], [1, "eco"], [2, "komfort"], [3, "max"]], 2)),
    _action("recuperator_set", "Klimat", "Bieg rekuperatora", "Ustaw {device} na bieg {gear}",
            device("recuperator"), number("gear", 2, 0, 4)),
    _action("recuperator_stop", "Klimat", "Zatrzymaj rekuperator", "Zatrzymaj {device}",
            device("recuperator")),
    _action("climate_on", "Klimat", "Włącz klimę", "Włącz {device}", device("climate")),
    _action("climate_off", "Klimat", "Wyłącz klimę", "Wyłącz {device}", device("climate")),
    _action("water_on", "Podlewanie", "Podlewaj", "Podlewaj {device} przez {minutes} min",
            device("watering"), number("minutes", 10, 1, 255)),
    _action("water_off", "Podlewanie", "Zatrzymaj podlewanie", "Zatrzymaj {device}", device("watering")),
    _action("water_block", "Podlewanie", "Zablokuj podlewanie", "Zablokuj podlewanie na {hours} h",
            number("hours", 24, 1, 720)),

    _action("group_lights", "Grupy", "Grupa świateł",
            "Ustaw grupę {groups} na {value} %, piętra: {floors}, pokoje: {rooms}",
            multi("groups", LIGHT_GROUPS, [1]), number("value", 0, 0, 100), _floors, _rooms),
    _action("group_rollers", "Grupy", "Grupa rolet",
            "{move} grupę {groups}, piętra: {floors}, pokoje: {rooms}, strony świata: {directions}",
            select("move", [["up", "Podnieś"], ["down", "Opuść"], ["stop", "Zatrzymaj"]], "down"),
            multi("groups", ROLLER_GROUPS, [1]), _floors, _rooms, multi("directions", DIRECTIONS)),

    _action("notify", "Inne", "Powiadomienie", "Wyślij {device}", device("notification")),
    _action("notify_text", "Inne", "Powiadomienie z treścią", "Wyślij {device}: {title} / {message} {time}",
            device("notification"), text("title", placeholder="tytuł"), text("message", placeholder="treść"),
            flag("time", "dopisz godzinę")),
    _action("sonos", "Inne", "Sonos", "{command} w {device}", select("command", SONOS_COMMANDS), device("sonos")),
    _action("sonos_volume", "Inne", "Głośność Sonos", "Ustaw głośność {device} na {value} %",
            device("sonos"), number("value", 20, 0, 100)),
    _action("sonos_say", "Inne", "Powiedz w Sonos",
            "Powiedz w {device}: {message}, język {language}, głośność {volume} {restore}",
            device("sonos"), text("message", placeholder="co powiedzieć"), text("language", "pl"),
            number("volume", 0, 0, 100), flag("restore", "potem przywróć odtwarzanie")),
    _action("udp", "Inne", "Wyślij UDP", "UDP do {host}:{port} dane {data} {crlf}",
            text("host", placeholder="192.168.1.50"), number("port", 7777, 1, 65535),
            text("data", placeholder="treść"), flag("crlf", "zakończ CR LF")),
    _action("tcp", "Inne", "Wyślij TCP", "TCP do {host}:{port} dane {data} {crlf}",
            text("host", placeholder="192.168.1.50"), number("port", 23, 1, 65535),
            text("data", placeholder="treść"), flag("crlf", "zakończ CR LF")),
    _action("modbus_write", "Inne", "Zapis Modbus", "Zapisz do {device} wartość {value}",
            device("modbus"), _value),
    _action("variable_set", "Inne", "Ustaw zmienną", "{operation} {variable} {value}",
            select("operation", [["set", "Ustaw zmienną"], ["add", "Zwiększ zmienną o"]]), variable(), _value),
    _action("log", "Inne", "Wypisz w konsoli", "Wypisz w konsoli {message}", text("message", placeholder="treść"),
            hint="Widać to w teście skryptu w konfiguratorze."),
    _action("custom", "Inne", "Własny kod", "Własny kod JavaScript {code}",
            _field("code", "code", default="")),
]

TILES_BY_KIND = {tile["kind"]: tile for tile in TILES}


def _user_field(param):
    # The prefix keeps user names away from "device" and "slot", which have a meaning.
    name = "p_" + param["name"]
    if param["type"] == "device":
        return device(param.get("deviceType", "output"), name=name)
    if param["type"] == "number":
        return number(name, 0, -1000000000, 1000000000, integer=False)
    if param["type"] == "variable":
        return _field(name, "variable")
    return text(name)


def user_tile(definition):
    """The catalog entry of a block the user wrote."""
    fields = [_user_field(param) for param in definition["params"]]
    words = [definition["name"]]
    words += [f"{param.get('label') or param['name']} {{p_{param['name']}}}" for param in definition["params"]]
    category = definition["category"]
    return _tile(USER_PREFIX + definition["id"], "Własne", category, definition["name"], ", ".join(words), fields)


def tiles_for(home):
    """Built-in tiles plus the blocks of this home, by kind."""
    own = [user_tile(definition) for definition in home.get("customTiles", [])]
    return {**TILES_BY_KIND, **{tile["kind"]: tile for tile in own}}

# Tiles that keep their own persistent variable slot.
SLOT_KINDS = ("once_per_day", "throttle")


def _template_tile(tile_id, kind, params=None, **containers):
    defaults = {f["name"]: f.get("default", "") for f in TILES_BY_KIND[kind]["fields"]}
    return {"id": tile_id, "kind": kind, "params": {**defaults, **(params or {})}, **containers}


TEMPLATES = [
    {"name": "Upał", "runNote": "Timer co 15 minut", "tiles": [
        _template_tile("t1", "if", conditions=[
            _template_tile("t2", "weekdays"),
            _template_tile("t3", "hours"),
        ], then=[
            _template_tile("t4", "if", conditions=[_template_tile("t5", "weather")],
                           then=[_template_tile("t6", "roller_down"), _template_tile("t7", "output_on")],
                           **{"else": [_template_tile("t8", "roller_up")]}),
        ], **{"else": []}),
    ]},
    {"name": "Wyjście z domu", "runNote": "Przycisk przy drzwiach", "tiles": [
        _template_tile("t1", "group_lights", {"groups": [1, 5]}),
        _template_tile("t2", "group_rollers"),
        _template_tile("t3", "notify"),
    ]},
    {"name": "Światło z czujnika ruchu", "runNote": "Wejście z czujnikiem ruchu", "tiles": [
        _template_tile("t1", "if", conditions=[_template_tile("t2", "daylight", {"light": 0})],
                       then=[_template_tile("t3", "dimmer_for")], **{"else": []}),
    ]},
    {"name": "Rolety po zachodzie", "runNote": "Timer co 5 minut", "tiles": [
        _template_tile("t1", "if", conditions=[_template_tile("t2", "sun")], then=[
            _template_tile("t3", "once_per_day", then=[_template_tile("t4", "group_rollers")]),
        ], **{"else": []}),
    ]},
    {"name": "Rolety do połowy", "runNote": "Przycisk albo timer", "tiles": [
        _template_tile("t1", "roller_position"),
    ]},
    {"name": "Rozszczelnienie na noc", "runNote": "Timer o 22:00, latem", "tiles": [
        _template_tile("t1", "if", conditions=[_template_tile("t2", "months")],
                       then=[_template_tile("t3", "roller_vent")], **{"else": []}),
    ]},
    {"name": "Symulacja obecności", "runNote": "Timer co godzinę, wieczorem", "tiles": [
        _template_tile("t1", "if", conditions=[_template_tile("t2", "daylight", {"light": 0}),
                                               _template_tile("t3", "chance")], then=[
            _template_tile("t4", "sleep_random"), _template_tile("t5", "output_for", {"seconds": 1200}),
        ], **{"else": []}),
    ]},
    {"name": "Pompa ogrzewania", "runNote": "Skrypt każdej sekcji grzania", "tiles": [
        _template_tile("t1", "if", conditions=[_template_tile("t2", "many_state")],
                       then=[_template_tile("t3", "output_on")], **{"else": [_template_tile("t4", "output_off")]}),
    ]},
    {"name": "Mruganie, dopóki włączone", "runNote": "Włączenie wirtualnego wyjścia", "tiles": [
        _template_tile("t1", "while", conditions=[_template_tile("t2", "output_state")],
                       then=[_template_tile("t3", "output_toggle"), _template_tile("t4", "sleep", {"seconds": 0.5})]),
    ]},
    {"name": "Długie przytrzymanie", "runNote": "Wejście, typ wciśnięcia: włączenie", "tiles": [
        _template_tile("t1", "hold", then=[_template_tile("t2", "output_toggle")]),
    ]},
]
