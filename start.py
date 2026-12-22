"""Starts Deimic Studio and opens it in the browser."""
import argparse
import webbrowser

from studio.server import create_hosted_server, create_server


def main():
    parser = argparse.ArgumentParser(description="Deimic Studio")
    parser.add_argument("--port", type=int, help="domyślnie 8737, z --hosted 9000")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--hosted", action="store_true",
                        help="wersja publiczna: dane zostają w przeglądarce, serwer nic nie zapisuje")
    arguments = parser.parse_args()
    if arguments.port is None:
        arguments.port = 9000 if arguments.hosted else 8737

    try:
        server = (create_hosted_server if arguments.hosted else create_server)(port=arguments.port)
    except OSError:
        raise SystemExit(f"Port {arguments.port} jest zajęty. Może studio już działa? "
                         f"Inny port: python start.py --port {arguments.port + 1}")
    address = f"http://127.0.0.1:{server.server_address[1]}/"
    print(f"Deimic Studio: {address}\nZakończ przez Ctrl+C.", flush=True)
    if not arguments.no_browser and not arguments.hosted:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
