"""Starts Deimic Studio and opens it in the browser."""
import argparse
import webbrowser

from studio.server import create_server


def main():
    parser = argparse.ArgumentParser(description="Deimic Studio")
    parser.add_argument("--port", type=int, default=8737)
    parser.add_argument("--no-browser", action="store_true")
    arguments = parser.parse_args()

    try:
        server = create_server(port=arguments.port)
    except OSError:
        raise SystemExit(f"Port {arguments.port} jest zajęty. Może studio już działa? "
                         f"Inny port: python start.py --port {arguments.port + 1}")
    address = f"http://127.0.0.1:{server.server_address[1]}/"
    print(f"Deimic Studio: {address}\nZakończ przez Ctrl+C.")
    if not arguments.no_browser:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
