"""Keeps devices, settings and scripts in a small SQLite database.

The rest of the application sees one "home" dictionary; the same dictionary,
written as JSON, is the export and import format.
"""
import copy
import json
import sqlite3
import threading
from contextlib import closing
from pathlib import Path

from studio.i18n import tr
from studio.catalog import DEVICE_TYPES

EMPTY_HOME = {
    "version": 1,
    "revision": 0,
    "settings": {"slotBase": 900},
    "places": [],
    "devices": [],
    "variables": [],
    "scripts": [],
    "customTiles": [],
}

# section -> (table, {key in the dictionary: column}); JSON_KEYS are stored as text.
TABLES = {
    "places": ("places", {"id": "id", "label": "label", "levelId": "level_id", "roomId": "room_id"}),
    "devices": ("devices", {"id": "id", "label": "label", "type": "type", "address": "address",
                            "number": "number", "placeId": "place_id", "registerType": "register_type",
                            "zone": "zone", "travelUp": "travel_up", "travelDown": "travel_down",
                            "floor": "floor"}),
    "variables": ("variables", {"id": "id", "label": "label", "slot": "slot", "persistent": "persistent"}),
    "scripts": ("scripts", {"id": "id", "name": "name", "runNote": "run_note", "tiles": "tiles"}),
    "customTiles": ("custom_tiles", {"id": "id", "name": "name", "category": "category", "code": "code",
                                     "params": "params"}),
}
JSON_KEYS = ("tiles", "params")

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS places (
    position INTEGER, id TEXT PRIMARY KEY, label TEXT, level_id INTEGER, room_id INTEGER);
CREATE TABLE IF NOT EXISTS devices (
    position INTEGER, id TEXT PRIMARY KEY, label TEXT, type TEXT, address INTEGER, number INTEGER,
    place_id TEXT, register_type INTEGER, zone TEXT, travel_up REAL, travel_down REAL,
    floor INTEGER);
CREATE TABLE IF NOT EXISTS variables (
    position INTEGER, id TEXT PRIMARY KEY, label TEXT, slot INTEGER, persistent INTEGER);
CREATE TABLE IF NOT EXISTS scripts (
    position INTEGER, id TEXT PRIMARY KEY, name TEXT, run_note TEXT, tiles TEXT);
CREATE TABLE IF NOT EXISTS custom_tiles (
    position INTEGER, id TEXT PRIMARY KEY, name TEXT, category TEXT, code TEXT, params TEXT);
"""


class StoreError(Exception):
    """The data is unreadable or has a wrong shape."""


class ConflictError(Exception):
    """Somebody saved a newer revision in the meantime."""


def _whole(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _check_tiles(tiles):
    if not isinstance(tiles, list):
        raise StoreError(tr("Uszkodzony skrypt: kafelki nie są listą"))
    for tile in tiles:
        if not (isinstance(tile, dict) and isinstance(tile.get("id"), str)
                and isinstance(tile.get("kind"), str) and isinstance(tile.get("params"), dict)):
            raise StoreError(tr("Uszkodzony skrypt: niepełny kafelek"))
        for key in ("conditions", "then", "else"):
            _check_tiles(tile.get(key, []))


def check_shape(home):
    """Rejects data the application could not work with."""
    if not isinstance(home, dict) or home.get("version") != 1:
        raise StoreError(tr("Nieznany format pliku z danymi"))
    if not isinstance(home.get("settings"), dict):
        raise StoreError(tr("Brak sekcji ustawień"))
    required = {
        "places": ("id", "label", "levelId", "roomId"),
        "devices": ("id", "label", "type", "address", "number"),
        "variables": ("id", "label", "slot", "persistent"),
        "scripts": ("id", "name", "tiles"),
        "customTiles": ("id", "name", "category", "code", "params"),
    }
    home.setdefault("customTiles", [])  # files written before user blocks existed
    for section, keys in required.items():
        entries = home.get(section)
        if not isinstance(entries, list):
            raise StoreError(tr("Brak listy: {0}", section))
        for entry in entries:
            if not isinstance(entry, dict) or any(key not in entry for key in keys):
                raise StoreError(tr("Niepełny wpis na liście: {0}", section))
        ids = [entry["id"] for entry in entries]
        if not all(isinstance(i, str) for i in ids) or len(set(ids)) != len(ids):
            raise StoreError(tr("Powtórzone albo błędne identyfikatory: {0}", section))
    for device in home["devices"]:
        if device["type"] not in DEVICE_TYPES or not _whole(device["address"]) or not _whole(device["number"]):
            raise StoreError(tr("Błędne urządzenie: {0}", device['label']))
        for key in ("travelUp", "travelDown"):  # seconds a roller needs from end to end
            seconds = device.get(key)
            if seconds is not None and (isinstance(seconds, bool) or not isinstance(seconds, (int, float))
                                        or not 1 <= seconds <= 600):
                raise StoreError(tr("Czas przejazdu musi być od 1 do 600 s: {0}", device['label']))
        floor = device.get("floor")  # only when other than the floor of its room
        if floor is not None and not (_whole(floor) and floor <= 31):
            raise StoreError(tr("Piętro musi być od 0 do 31: {0}", device['label']))
    for place in home["places"]:
        if not all(_whole(place[key]) and place[key] <= 31 for key in ("levelId", "roomId")):
            raise StoreError(tr("ID piętra i pokoju muszą być od 0 do 31: {0}", place['label']))
    for var in home["variables"]:
        if not _whole(var["slot"]):
            raise StoreError(tr("Błędny numer zmiennej: {0}", var['label']))
    for script in home["scripts"]:
        _check_tiles(script["tiles"])


def _read(connection):
    meta = dict(connection.execute("SELECT key, value FROM meta"))
    home = {"version": meta.get("version", 1), "revision": meta.get("revision", 0),
            "settings": {key: json.loads(value) for key, value in
                         connection.execute("SELECT key, value FROM settings")}}
    for section, (table, columns) in TABLES.items():
        rows = connection.execute(f"SELECT {', '.join(columns.values())} FROM {table} ORDER BY position")
        entries = []
        for row in rows:
            entry = {}
            for key, value in zip(columns, row):
                if value is None:
                    continue
                if key in JSON_KEYS:
                    value = json.loads(value)
                elif key == "persistent":
                    value = bool(value)
                entry[key] = value
            entries.append(entry)
        home[section] = entries
    return home


def _write(connection, home, revision):
    connection.execute("DELETE FROM meta")
    connection.executemany("INSERT INTO meta VALUES (?, ?)", [("version", 1), ("revision", revision)])
    connection.execute("DELETE FROM settings")
    connection.executemany("INSERT INTO settings VALUES (?, ?)",
                           [(key, json.dumps(value, ensure_ascii=False)) for key, value in home["settings"].items()])
    for section, (table, columns) in TABLES.items():
        connection.execute(f"DELETE FROM {table}")
        names = ", ".join(["position", *columns.values()])
        marks = ", ".join("?" * (len(columns) + 1))
        rows = []
        for position, entry in enumerate(home[section]):
            values = [json.dumps(entry[key], ensure_ascii=False) if key in JSON_KEYS else entry.get(key)
                      for key in columns]
            rows.append([position, *values])
        connection.executemany(f"INSERT INTO {table} ({names}) VALUES ({marks})", rows)


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.backup = self.path.with_name(self.path.name + ".bak")
        # Data written by the first version of the application.
        self.legacy = self.path.with_suffix(".json")
        self._lock = threading.RLock()

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=5)
        try:
            connection.executescript(SCHEMA)
            # Databases created before rollers had travel times.
            present = {row[1] for row in connection.execute("PRAGMA table_info(devices)")}
            for column in ("travel_up", "travel_down"):
                if column not in present:
                    connection.execute(f"ALTER TABLE devices ADD COLUMN {column} REAL")
        except sqlite3.Error:
            connection.close()  # Windows keeps an open file locked
            raise
        return connection

    def _migrate(self):
        """Copies dom.json into a new database once; the JSON file is left as it was."""
        try:
            home = json.loads(self.legacy.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
            raise StoreError(tr("Nie można odczytać {0}: {1}", self.legacy, error)) from error
        check_shape(home)
        with closing(self._connect()) as connection, connection:
            _write(connection, home, home.get("revision", 0))

    def load(self):
        with self._lock:
            if not self.path.exists():
                if not self.legacy.exists():
                    return copy.deepcopy(EMPTY_HOME)
                self._migrate()
            try:
                with closing(self._connect()) as connection:
                    home = _read(connection)
            except (sqlite3.DatabaseError, json.JSONDecodeError) as error:
                raise StoreError(tr("Nie można odczytać bazy {0}: {1}. Poprzednia wersja jest w {2}.",
                                    self.path, error, self.backup.name)) from error
            home["settings"] = {**EMPTY_HOME["settings"], **home["settings"]}
            return home

    def _replace(self, home, revision):
        """One transaction, after copying the current database aside."""
        with closing(self._connect()) as connection:
            with closing(sqlite3.connect(self.backup)) as copy_to:
                connection.backup(copy_to)
            try:
                with connection:
                    _write(connection, home, revision)
            except (sqlite3.Error, TypeError, OverflowError) as error:
                raise StoreError(tr("Nie udało się zapisać danych: {0}", error)) from error

    def save(self, home):
        """Saves and returns the new revision."""
        check_shape(home)
        with self._lock:
            current = self.load()
            if home.get("revision") != current["revision"]:
                raise ConflictError(tr("Dane zmieniły się w innej karcie"))
            self._replace(home, current["revision"] + 1)
            return current["revision"] + 1

    def replace(self, home):
        """Import: overwrites everything, whatever revision the file carries."""
        check_shape(home)
        with self._lock:
            revision = self.load()["revision"] + 1
            self._replace(home, revision)
            return revision
