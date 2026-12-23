"""HTTP server: static files from web/ and a small JSON API.

Normally it is local and owns the data. In hosted mode it is public and keeps
nothing: every visitor's data stays in their browser.
"""
import functools
import gzip
import json
import socket
import subprocess
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from studio import catalog, exporter, importer
from studio.generator import generate
from studio.i18n import language, tr, tr_all
from studio.reader import read_script
from studio.store import EMPTY_HOME, ConflictError, Store, StoreError, check_shape
from studio.validation import check_block

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
MAX_BODY = 2 * 1024 * 1024
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8"}
PAGE_POLICY = ("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
               "frame-ancestors 'none'")
# The simulator evaluates the generated code, so it gets no network at all.
WORKER_POLICY = "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'"

SHARED_POSTS = {"/api/generate", "/api/import", "/api/check-block", "/api/read-script"}
LOCAL_POSTS = SHARED_POSTS | {"/api/save-script", "/api/pick-folder", "/api/import-home"}
HOSTED_POSTS = SHARED_POSTS | {"/api/script-files", "/api/check-home"}


@functools.lru_cache(maxsize=64)
def _packed(file, _changed):
    return gzip.compress(file.read_bytes(), 9)


class Handler(BaseHTTPRequestHandler):
    server_version = "DeimicStudio"

    def log_message(self, format, *args):
        pass

    def _reply(self, status, body, content_type, policy=PAGE_POLICY, download=None, library=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=604800" if library else "no-store")
        self.send_header("Vary", "Accept-Encoding")
        if body[:2] == b"\x1f\x8b":
            self.send_header("Content-Encoding", "gzip")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", policy)
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.end_headers()
        self.wfile.write(body)

    def _json(self, data, status=HTTPStatus.OK):
        self._reply(status, json.dumps(data, ensure_ascii=False).encode("utf-8"),
                    "application/json; charset=utf-8")

    def _error(self, status, message):
        self._json({"error": message}, status)

    def _set_language(self):
        """Every connection has its own thread, so the choice reaches only this request."""
        language.set("en" if self.headers.get("X-Language") == "en" else "pl")

    def _trusted(self):
        """Blocks other web pages (DNS rebinding, cross-site requests)."""
        if self.server.hosted:
            return True  # nothing here to protect: no data and no writes
        port = self.server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        return (self.headers.get("Host") in hosts
                and (origin is None or origin in {f"http://{host}" for host in hosts}))

    def _refuse(self, status, message):
        """Reads the unwanted body first: closing with unread data can cut off the answer."""
        length = self.headers.get("Content-Length", "")
        if length.isdecimal() and int(length) <= MAX_BODY:
            self.rfile.read(int(length))
        self._error(status, message)

    def _body(self):
        """Returns the parsed JSON body, or None after replying with an error."""
        if self.headers.get_content_type() != "application/json":
            self._refuse(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, tr("Oczekiwano JSON"))
            return None
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            self.close_connection = True
            self._error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, tr("Za duże żądanie"))
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._error(HTTPStatus.BAD_REQUEST, tr("Błędny JSON"))
            return None

    def do_GET(self):
        self._set_language()
        if not self._trusted():
            return self._error(HTTPStatus.FORBIDDEN, tr("Niedozwolony adres"))
        path = self.path.split("?", 1)[0]
        if path == "/api/catalog":
            mode = ({"hosted": True, "emptyHome": EMPTY_HOME} if self.server.hosted
                    else {"defaultScriptsDir": str(exporter.folder_for({}, self.server.root))})
            return self._json({**tr_all({"tiles": catalog.TILES, "deviceTypes": catalog.DEVICE_TYPES,
                                        "registerTypes": catalog.REGISTER_TYPES, "templates": catalog.TEMPLATES}),
                               "limit": catalog.SCRIPT_LIMIT, **mode})
        if self.server.hosted:
            return self._static(path)
        if path == "/api/home":
            try:
                return self._json(self.server.store.load())
            except StoreError as error:
                return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, str(error))
        if path == "/api/export":
            try:
                body = json.dumps(self.server.store.load(), ensure_ascii=False, indent=2).encode("utf-8")
            except StoreError as error:
                return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, str(error))
            return self._reply(HTTPStatus.OK, body, "application/json; charset=utf-8",
                               download="deimic-studio.json")
        self._static(path)

    def _static(self, path):
        name = "index.html" if path == "/" else path.lstrip("/")
        file = (WEB / name).resolve()
        if file.parent != WEB or file.suffix not in MIME or not file.is_file():
            return self._error(HTTPStatus.NOT_FOUND, tr("Nie ma takiej strony"))
        packed = "gzip" in self.headers.get("Accept-Encoding", "")
        body = _packed(file, file.stat().st_mtime_ns) if packed else file.read_bytes()
        policy = WORKER_POLICY if file.name == "sim-worker.js" else PAGE_POLICY
        # The library is large and never changes.
        self._reply(HTTPStatus.OK, body, MIME[file.suffix], policy, library=file.name.startswith("three."))

    def do_PUT(self):
        self._set_language()
        if not self._trusted():
            return self._refuse(HTTPStatus.FORBIDDEN, tr("Niedozwolony adres"))
        if self.server.hosted or self.path != "/api/home":
            return self._refuse(HTTPStatus.NOT_FOUND, tr("Nie ma takiego zasobu"))
        home = self._body()
        if home is None:
            return
        try:
            self._json({"revision": self.server.store.save(home)})
        except ConflictError as error:
            self._error(HTTPStatus.CONFLICT, str(error))
        except StoreError as error:
            self._error(HTTPStatus.BAD_REQUEST, str(error))
        except OSError as error:
            self._error(HTTPStatus.INTERNAL_SERVER_ERROR, tr("Nie udało się zapisać: {0}", error))

    def do_POST(self):
        self._set_language()
        if not self._trusted():
            return self._refuse(HTTPStatus.FORBIDDEN, tr("Niedozwolony adres"))
        if self.path not in (HOSTED_POSTS if self.server.hosted else LOCAL_POSTS):
            return self._refuse(HTTPStatus.NOT_FOUND, tr("Nie ma takiego zasobu"))
        body = self._body()
        if body is None:
            return
        try:
            if self.path == "/api/import-home":
                self._json({"revision": self.server.store.replace(body["home"])})
            elif self.path == "/api/save-script":
                self._json(exporter.save_script(body["script"], body["home"], self.server.root))
            elif self.path == "/api/pick-folder":
                initial = exporter.folder_for(body["home"], self.server.root)
                self._json({"folder": exporter.pick_folder(initial if initial.is_dir() else self.server.root)})
            elif self.path == "/api/script-files":
                self._json({"files": exporter.script_files(body["script"], body["home"])})
            elif self.path == "/api/check-home":
                check_shape(body["home"])
                self._json({"home": body["home"]})
            elif self.path == "/api/check-block":
                self._json({"messages": check_block(body["block"])})
            elif self.path == "/api/read-script":
                self._json(read_script(str(body["code"]), body["home"], body.get("used", [])))
            elif self.path == "/api/generate":
                self._json(generate(body["script"], body["home"]))
            else:
                self._json({"devices": importer.find_devices(str(body["code"]), body.get("known", []))})
        except (KeyError, TypeError, ValueError, AttributeError, StopIteration) as error:
            message = str(error) if isinstance(error, ValueError) else tr("Błędne dane: {0}", repr(error))
            self._error(HTTPStatus.BAD_REQUEST, message)
        except StoreError as error:
            self._error(HTTPStatus.BAD_REQUEST, str(error))
        except (OSError, subprocess.SubprocessError) as error:
            self._error(HTTPStatus.INTERNAL_SERVER_ERROR, str(error))


class Server(ThreadingHTTPServer):
    # A page is some fifteen files, each on its own connection; the default of 5 waiting ones refuses some.
    request_queue_size = 128


def create_server(data_file=ROOT / "data" / "dom.db", port=8737, root=ROOT):
    server = Server(("127.0.0.1", port), Handler)
    server.hosted = False
    server.store = Store(data_file)
    server.root = Path(root)
    return server


class HostedHandler(Handler):
    timeout = 30  # drops clients that connect and stay silent


class HostedServer(Server):
    """Listens on IPv6 and IPv4 at once; mikr.us reaches the application over IPv6."""
    address_family = socket.AF_INET6
    hosted = True

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


def create_hosted_server(port=9000):
    return HostedServer(("::", port), HostedHandler)
