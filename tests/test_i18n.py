"""The English version: a complete dictionary and texts of the server in the language of the request."""
import ast
import http.client
import json
import re
import threading
import unittest

from test_core import ROOT, sample_home

from studio import catalog
from studio.generator import generate
from studio.i18n import language
from studio.server import create_hosted_server

WORDS = json.loads((ROOT / "web" / "en.json").read_text(encoding="utf-8"))
POLISH = re.compile("[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]")
PLACE = re.compile(r"\{\w+\}")
PAGES = [file for file in sorted((ROOT / "web").glob("*.js")) if not file.name.startswith("three.")]


def page_keys(code):
    """Keys of tr("...") and tr`...` in a JavaScript file."""
    for match in re.finditer(r'\btr\(("(?:[^"\\]|\\.)*")', code):
        yield json.loads(match[1])
    for match in re.finditer(r"\btr`", code):
        at, key, count = match.end(), "", 0
        while code[at] != "`":
            if code.startswith("${", at):
                depth, at = 1, at + 2
                while depth:
                    depth += {"{": 1, "}": -1}.get(code[at], 0)
                    at += 1
                key += f"{{{count}}}"
                count += 1
            else:
                key += code[at]
                at += 1
        yield key


def server_keys(code):
    for node in ast.walk(ast.parse(code)):
        if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "tr" and isinstance(node.args[0], ast.Constant):
            yield node.args[0].value


def texts(data):
    if isinstance(data, str):
        yield data
    elif isinstance(data, dict):
        for value in data.values():
            yield from texts(value)
    elif isinstance(data, (list, tuple)):
        for value in data:
            yield from texts(value)


class DictionaryTests(unittest.TestCase):
    def test_every_text_has_a_translation(self):
        keys = {key for file in PAGES for key in page_keys(file.read_text(encoding="utf-8"))}
        for file in (ROOT / "studio").glob("*.py"):
            keys.update(server_keys(file.read_text(encoding="utf-8")))
        self.assertGreater(len(keys), 400)
        shown = texts([catalog.TILES, catalog.DEVICE_TYPES, catalog.REGISTER_TYPES, catalog.TEMPLATES])
        keys.update(text for text in shown if re.search(r"[^\W\d_]{2}", PLACE.sub("", text)) and (POLISH.search(text) or " " in text))
        page = re.sub(r"<[^>]*>", "\n", (ROOT / "web" / "index.html").read_text(encoding="utf-8"))
        keys.update(line.strip() for line in page.splitlines() if POLISH.search(line))
        self.assertEqual(sorted(keys - WORDS.keys() - {"Coil", "Discrete input", "Input register", "Holding register"}), [])

    def test_translations_keep_the_placeholders(self):
        for polish, english in WORDS.items():
            polish, english = polish.replace("lampa}}", "lamp}}").replace("sekundy}}", "seconds}}"), english
            if "{{" in polish and "address" in polish or polish.startswith(("Wpisz {{", "Warunek to", "Niepoprawny")):
                continue  # an example of a placeholder, not a placeholder
            self.assertEqual(sorted(PLACE.findall(polish)), sorted(PLACE.findall(english)), polish)
            self.assertIsNone(POLISH.search(english), english)

    def test_no_polish_text_is_left_outside(self):
        for file in PAGES:
            code = re.sub(r"(^|\s)//[^\n]*", "", file.read_text(encoding="utf-8"))
            for match in re.finditer(r'(tr\()?"((?:[^"\\\n]|\\.)*)"', code):
                if POLISH.search(match[2]):
                    self.assertTrue(match[1], f"{file.name}: {match[2]}")


    def test_no_polish_text_is_left_outside_on_the_server(self):
        for file in (ROOT / "studio").glob("*.py"):
            if file.name == "catalog.py":  # translated as a whole
                continue
            tree = ast.parse(file.read_text(encoding="utf-8"))
            fine = {id(inner) for node in ast.walk(tree)
                    if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "tr" or isinstance(node, ast.Expr)
                    and isinstance(node.value, ast.Constant) for inner in ast.walk(node)}
            left = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str)
                    and POLISH.search(node.value) and id(node) not in fine]
            self.assertEqual([text for text in left if text not in ("ł", "Ł", "śr")], [], file.name)


class ServerLanguageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = create_hosted_server(0)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def ask(self, method, path, wanted, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(connection.close)
        connection.request(method, path, json.dumps(body) if body else None,
                           {"X-Language": wanted, "Content-Type": "application/json"})
        return json.loads(connection.getresponse().read())

    def test_language_belongs_to_the_request(self):
        def title(wanted):
            return next(t for t in self.ask("GET", "/api/catalog", wanted)["tiles"] if t["kind"] == "output_on")["title"]
        self.assertEqual([title("en"), title("pl"), title("xx")], ["Turn on", "Włącz", "Włącz"])
        self.assertEqual(self.ask("POST", "/api/read-script", "en", {"code": "sleep(1);\nset_output_on(41, 1) sleep(1);", "home": sample_home()}),
                         {"error": "Line 2: a semicolon or an operator is missing before “sleep”"})

    def test_descriptions_in_the_code(self):
        home = sample_home()
        home["customTiles"] = [{"id": "x", "name": "Dom", "category": "action", "params": [], "code": "foo();"}]
        script = {"id": "s", "name": "", "tiles": [
            {"id": "a", "kind": "if", "params": {"match": "all"}, "else": [], "then": [{"id": "u", "kind": "user_x", "params": {}}],
             "conditions": [{"id": "b", "kind": "daylight", "params": {"light": 0}},
                            {"id": "c", "kind": "weekdays", "params": {"days": [1, 6]}}]}]}
        token = language.set("en")
        self.addCleanup(language.reset, token)
        lines = generate(script, home)["variants"]["full"]["code"].split("\n")
        self.assertEqual(lines[0], "// If: It is night AND The day is Mon, Sat")
        self.assertIn("  // Dom", lines)  # a name given by the user is not a text of the studio


if __name__ == "__main__":
    unittest.main()
