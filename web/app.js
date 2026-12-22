// Application state, saving and switching between the two views.
import * as api from "./api.js";
import { renderDevices } from "./devices.js";
import { renderEditor } from "./editor.js";
import { renderSimulation } from "./simulation.js";
import { confirmDialog, dialog, el } from "./ui.js";

const VIEWS = { scripts: renderEditor, devices: renderDevices, simulation: renderSimulation };
const viewInAddress = location.hash.slice(1);

export const app = {
  home: null,
  catalog: null,
  view: viewInAddress in VIEWS ? viewInAddress : "scripts",
  render,
  changed,
};

let revision = 0;
let dirty = 0;
let saved = 0;
let saving = false;
let timer = null;
let stuck = false;

const status = document.getElementById("save-state");
const banner = document.getElementById("banner");

function showStatus(text, kind = "") {
  status.textContent = text;
  status.className = `save-state ${kind}`;
}

const showSaved = () => showStatus(app.catalog.hosted ? "Zapisano w tej przeglądarce" : "Zapisano", "ok");

export function showBanner(message) {
  banner.textContent = message;
  banner.hidden = !message;
}

// Call after every edit of app.home.
function changed() {
  dirty += 1;
  if (stuck) return;
  showStatus("Zapisuję…");
  clearTimeout(timer);
  timer = setTimeout(save, 500);
}

async function save() {
  if (saving || stuck || dirty === saved) return;
  saving = true;
  const version = dirty;
  try {
    ({ revision } = await api.saveHome({ ...app.home, revision }));
    saved = version;
    showBanner("");
    if (dirty === saved) showSaved();
  } catch (error) {
    stuck = error.status === 409;
    showStatus("Nie zapisano", "bad");
    showBanner(stuck
      ? "Dane zmieniły się w innej karcie. Odśwież stronę (F5); zmiany z tej karty od ostatniego zapisu przepadną."
      : `Nie udało się zapisać: ${error.message}`);
  } finally {
    saving = false;
    // Retry slowly after a failure, quickly when more edits arrived during the save.
    if (!stuck && dirty !== saved) timer = setTimeout(save, banner.hidden ? 100 : 5000);
  }
}

// Export and import work on the saved data, so wait until the edits are there.
async function flush() {
  clearTimeout(timer);
  while (!stuck && dirty !== saved) {
    await save();
    if (!banner.hidden) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !stuck;
}

const importFile = document.getElementById("import-file");
const tell = (title, message) => dialog(title, el("p", {}, message), [{ label: "Rozumiem", primary: true, run: () => true }]);

document.getElementById("export").addEventListener("click", async () => {
  if (!await flush()) return;
  try {
    await api.exportHome();
  } catch (error) {
    tell("Nie wyeksportowano", error.message);
  }
});
document.getElementById("import").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", async () => {
  const [file] = importFile.files;
  importFile.value = "";
  if (!file) return;
  let home;
  try {
    home = JSON.parse(await file.text());
  } catch {
    tell("Nie zaimportowano", "To nie jest plik JSON z eksportu.");
    return;
  }
  confirmDialog("Zastąpić wszystko?",
    `Urządzenia, skrypty, bloki i ustawienia zostaną zastąpione zawartością „${file.name}”. ${app.catalog?.hosted
      ? "Obecne dane przepadną, więc jeśli są potrzebne, najpierw je wyeksportuj."
      : "Obecna baza trafi do kopii dom.db.bak."}`,
    "Importuj", async () => {
      if (!await flush()) return true;
      try {
        await api.importHome(home);
        location.reload();
      } catch (error) {
        tell("Nie zaimportowano", error.message);
        return false;
      }
      return true;
    });
});

function render() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.classList.toggle("active", tab.dataset.view === app.view);
  }
  if (app.view !== "scripts") document.getElementById("limit-toast").hidden = true;
  const view = document.getElementById("view");
  view.className = app.view;
  VIEWS[app.view](view, app);
}

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => {
    app.view = tab.dataset.view;
    location.hash = app.view;
    render();
  });
}

window.addEventListener("beforeunload", (event) => {
  if (dirty !== saved) event.preventDefault();
});

async function start() {
  try {
    app.catalog = await api.loadCatalog();
    app.home = await api.loadHome();
    // Page files are read from disk on every request, the server code only when it starts.
    if (!Array.isArray(app.home.customTiles)) {
      showBanner("Studio działa jeszcze w starej wersji. Zamknij jego okno (Ctrl+C), uruchom start.bat i odśwież stronę. Dane są bezpieczne.");
      return;
    }
    revision = app.home.revision;
    render();
    showSaved();
  } catch (error) {
    showBanner(`Nie udało się wczytać danych: ${error.message}`);
  }
}

start();
