#!/usr/bin/env bash
# Run ON THE SERVER, as root, from the uploaded project: bash deploy/deploy-local.sh [port, default 9000]
# Installs or updates the public version in /opt/deimic-studio. data/ is not used.
set -euo pipefail
app=/opt/deimic-studio
port=${1:-9000}
source=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)

fail() { echo "BŁĄD: $*" >&2; exit 1; }
answers() { /usr/bin/python3 -c "import socket; socket.create_connection(('$1', $port), 2).close()" 2>/dev/null; }

[ "$(id -u)" = 0 ] || fail "uruchom jako root (sudo bash deploy/deploy-local.sh)"
command -v systemctl >/dev/null || fail "ten serwer nie ma systemd"
for item in start.py studio/server.py web/index.html web/browser-store.js web/en.json; do
  [ -f "$source/$item" ] || fail "brakuje $source/$item. Wgraj start.py, studio/ i web/ obok katalogu deploy/"
done
grep -q -- --hosted "$source/start.py" || fail "start.py jest w starej wersji, wgraj aktualny"

[ -x /usr/bin/python3 ] || { apt-get update && apt-get install -y python3; }
id deimic >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin deimic

systemctl stop deimic-studio 2>/dev/null || true
if answers ::1 || answers 127.0.0.1; then
  fail "port $port zajmuje inny program, może studio uruchomione ręcznie. Znajdź go: ss -ltnp | grep :$port, zakończ i spróbuj ponownie"
fi

if [ "$source" != "$app" ]; then
  mkdir -p "$app"
  rm -rf "$app/studio" "$app/web"
  cp -r "$source/start.py" "$source/studio" "$source/web" "$app/"
fi
chmod go+rx "$app"
chmod -R go+rX "$app/start.py" "$app/studio" "$app/web"

cat > /etc/systemd/system/deimic-studio.service <<UNIT
[Unit]
Description=Deimic Studio (wersja publiczna, bez danych na serwerze)
After=network.target

[Service]
User=deimic
WorkingDirectory=$app
ExecStart=/usr/bin/python3 -B start.py --hosted --port $port
Restart=always
RestartSec=3
NoNewPrivileges=true
MemoryMax=200M

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable deimic-studio
systemctl restart deimic-studio

for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  if answers ::1; then echo "Działa na porcie $port"; exit 0; fi
done
journalctl -u deimic-studio -n 30 --no-pager >&2
fail "usługa nie odpowiada na porcie $port, powyżej jej logi"
