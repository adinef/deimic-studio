"""Writes generated scripts to .js files in the folder the user chose."""
import subprocess
import sys
from pathlib import Path

from studio.i18n import tr
from studio.generator import ascii_comment, generate

SUFFIXES = {"full": ".js", "plain": ".bez-etykiet.js", "min": ".min.js"}
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(10)), *(f"LPT{n}" for n in range(10))}

# The folder dialog runs in its own process: Tk does not like server threads.
_PICKER = """
import sys, tkinter
from tkinter import filedialog
root = tkinter.Tk()
root.withdraw()
root.attributes("-topmost", True)
folder = filedialog.askdirectory(title=sys.argv[2], initialdir=sys.argv[1])
sys.stdout.buffer.write(folder.encode("utf-8"))
"""


def folder_for(home, root):
    """The chosen folder, or "scripts" next to the application."""
    chosen = str(home.get("settings", {}).get("scriptsDir", "")).strip()
    # A relative path is relative to the application, not to wherever it was started from.
    return Path(root) / (chosen or "scripts")


def file_stem(script, scripts):
    def clean(name):
        kept = "".join(c if c.isalnum() or c in " -_" else " " for c in ascii_comment(name))
        stem = "-".join(kept.split())[:60] or "skrypt"
        return f"skrypt-{stem}" if stem.upper() in _RESERVED else stem

    stem = clean(script.get("name", ""))
    twins = [s for s in scripts if clean(s.get("name", "")).lower() == stem.lower()]
    # Scripts that would share a file name get their id appended.
    return f"{stem}-{clean(script['id'])}" if len(twins) > 1 else stem


def script_files(script, home):
    """The three variants as named files. Raises ValueError when the tiles have errors."""
    result = generate(script, home)
    if any(p["level"] == "error" for p in result["problems"]):
        raise ValueError(tr("Najpierw popraw błędy w kafelkach"))
    stem = file_stem(script, home.get("scripts", []))
    files = []
    for variant, suffix in SUFFIXES.items():
        data = result["variants"][variant]
        files.append({"name": stem + tr(suffix), "code": data["code"], "length": data["length"],
                      "fits": data["length"] <= result["limit"]})
    return files


def save_script(script, home, root):
    """Writes the three variants to the chosen folder."""
    files = script_files(script, home)
    folder = folder_for(home, root)
    folder.mkdir(parents=True, exist_ok=True)
    for file in files:
        (folder / file["name"]).write_text(file.pop("code"), encoding="utf-8", newline="\n")
    return {"folder": str(folder), "files": files}


def pick_folder(initial):
    """Opens the system folder dialog; returns "" when cancelled."""
    done = subprocess.run([sys.executable, "-c", _PICKER, str(initial), tr("Katalog na skrypty")], capture_output=True, timeout=600)
    if done.returncode != 0:
        raise OSError(tr("Nie udało się otworzyć okna wyboru katalogu. Wpisz ścieżkę ręcznie."))
    return done.stdout.decode("utf-8")
