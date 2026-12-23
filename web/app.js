// Application state, saving and switching between the two views.
import { language, tr, translatePage } from "./i18n.js";
import * as api from "./api.js";
import { renderDevices } from "./devices.js";
import { DEVICES_ONLY, devicesOf, scriptsLosing, withDevices } from "./devices-file.js";
import { renderEditor } from "./editor.js";
import { renderSimulation } from "./simulation.js";
import { prefs, savePrefs } from "./prefs.js";
import { confirmDialog, dialog, download, el } from "./ui.js";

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

const showSaved = () => showStatus(app.catalog.hosted ? tr("Zapisano w tej przeglądarce") : tr("Zapisano"), "ok");

export function showBanner(message) {
  banner.textContent = message;
  banner.hidden = !message;
}

// Call after every edit of app.home.
function changed() {
  dirty += 1;
  if (stuck) return;
  showStatus(tr("Zapisuję…"));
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
    showStatus(tr("Nie zapisano"), "bad");
    showBanner(stuck
      ? tr("Dane zmieniły się w innej karcie. Odśwież stronę (F5); zmiany z tej karty od ostatniego zapisu przepadną.")
      : tr`Nie udało się zapisać: ${error.message}`);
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

const tell = (title, message) => dialog(title, el("p", {}, message), [{ label: tr("Rozumiem"), primary: true, run: () => true }]);

translatePage();

const options = document.getElementById("options");
const optionsMenu = document.getElementById("options-menu");
function openOptions(open) {
  optionsMenu.hidden = !open;
  options.setAttribute("aria-expanded", String(open));
}
options.addEventListener("click", () => openOptions(optionsMenu.hidden));
document.addEventListener("click", (event) => { if (!event.target.closest(".options") || event.target.closest(".options-menu")) openOptions(false); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || optionsMenu.hidden) return;
  openOptions(false);
  options.focus();
});

document.getElementById("export").addEventListener("click", async () => {
  if (!await flush()) return;
  try {
    await api.exportHome();
  } catch (error) {
    tell(tr("Nie wyeksportowano"), error.message);
  }
});
document.getElementById("export-devices").addEventListener("click", () => {
  if (app.home) download("deimic-urzadzenia.json", JSON.stringify(devicesOf(app.home), null, 2), "application/json");
});

for (const button of document.querySelectorAll("[data-language]")) {
  const { language: wanted } = button.dataset;
  button.setAttribute("aria-pressed", String(wanted === language));
  button.addEventListener("click", async () => {
    if (wanted === language || !await flush()) return;
    prefs.language = wanted;
    prefs.groups = []; // names of groups in the old language
    prefs.folded = [];
    savePrefs();
    location.reload(); // texts are chosen when the modules load
  });
}

const importFile = document.getElementById("import-file");
document.getElementById("import").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", async () => {
  const [file] = importFile.files;
  importFile.value = "";
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    tell(tr("Nie zaimportowano"), tr("To nie jest plik JSON z eksportu."));
    return;
  }
  const replaceWith = async (home) => {
    if (!await flush()) return true;
    try {
      await api.importHome(home());
      location.reload();
    } catch (error) {
      tell(tr("Nie zaimportowano"), error.message);
      return false;
    }
    return true;
  };
  const before = app.catalog?.hosted ? tr("Obecne przepadną, więc jeśli są potrzebne, najpierw je wyeksportuj.")
    : tr("Obecna baza trafi do kopii dom.db.bak.");
  if (data?.kind !== DEVICES_ONLY) {
    confirmDialog(tr("Zastąpić wszystko?"), tr`Urządzenia, skrypty, bloki i ustawienia zostaną zastąpione zawartością „${file.name}”. ${before}`,
      tr("Importuj"), () => replaceWith(() => data));
    return;
  }
  if (!app.home || !Array.isArray(data.devices) || !Array.isArray(data.places)) {
    tell(tr("Nie zaimportowano"), app.home ? tr("Plik z urządzeniami jest niepełny.") : tr("Najpierw zaimportuj pełny eksport, bo obecnych danych nie da się odczytać."));
    return;
  }
  const lost = scriptsLosing(app, data);
  confirmDialog(tr("Zastąpić urządzenia?"), tr`Urządzenia (${data.devices.length}), pomieszczenia (${data.places.length}) i układ domu zostaną wzięte z „${file.name}”. `
    + tr`Skrypty zostają. ${before}${lost.length ? tr` Uwaga: skrypty ${lost.join(", ")} używają urządzeń lub pomieszczeń, których nie ma w pliku. Trzeba je będzie wskazać na nowo.` : ""}`,
  tr("Importuj"), () => replaceWith(() => withDevices(app.home, data)));
});

// ---- what is stored and where

function showPrivacy() {
  const { hosted } = app.catalog || {};
  const list = (items) => el("ul", {}, items.map((item) => el("li", {}, item)));
  dialog(tr("Dane i prywatność"), el("div", { class: "privacy" },
    el("p", {}, tr("Deimic Studio nie używa plików cookie, statystyk, reklam ani śledzenia i nie wymaga konta.")),
    el("h3", {}, tr("Co jest zapisywane")),
    list(hosted ? [tr("Urządzenia, pomieszczenia, skrypty, bloki i ustawienia: w pamięci tej przeglądarki (localStorage, wpis „deimic-studio”)."),
      tr("Język, układ okien, wybory w symulacji i to, że znasz tę informację: tamże, wpis „deimic-studio-ui”.")]
      : [tr("Urządzenia, pomieszczenia, skrypty, bloki i ustawienia: w pliku data/dom.db na tym komputerze."),
        tr("Język, układ okien i wybory w symulacji: w pamięci tej przeglądarki (localStorage, wpis „deimic-studio-ui”).")]),
    el("p", {}, tr("Te zapisy są niezbędne do działania aplikacji, dlatego nie wymagają zgody. Zostają do czasu, aż je usuniesz.")),
    hosted ? el("h3", {}, tr("Co trafia na serwer")) : null,
    hosted ? el("p", {}, tr("Skrypty i lista urządzeń są wysyłane, żeby serwer sprawdził dane i ułożył kod JavaScript. ")
      + tr("Aplikacja odsyła wynik i niczego z tego nie zapisuje. Jak przy każdej stronie, serwer widzi adres IP połączenia; aplikacja go nie zapisuje.")) : null,
    hosted ? el("h3", {}, tr("Twoja kontrola")) : null,
    hosted ? el("p", {}, tr("Swoje dane pobierzesz przez „Opcje”, „Eksportuj wszystko”, a usuniesz przyciskiem poniżej.")) : null), [
    ...(hosted ? [{ label: tr("Usuń moje dane"), run: () => { confirmErase(); return false; } }] : []),
    { label: tr("Zamknij"), primary: true, run: () => true },
  ]);
}

function confirmErase() {
  confirmDialog(tr("Usunąć wszystkie dane?"), tr("Urządzenia, skrypty i ustawienia znikną z tej przeglądarki i nie da się ich odzyskać bez pliku z eksportu."),
    tr("Usuń moje dane"), () => {
      stuck = true; // nothing may be saved again before the page is gone
      clearTimeout(timer);
      api.eraseAll();
      location.reload();
    });
}

function showNotice() {
  const notice = document.getElementById("notice");
  if (!app.catalog.hosted || prefs.privacySeen) return;
  notice.replaceChildren(el("p", {}, tr("Nie używamy plików cookie ani śledzenia. Twoje urządzenia, skrypty i ustawienia zapisujemy w pamięci tej przeglądarki (localStorage), ")
    + tr("bo bez tego aplikacja nie działa.")),
  el("button", { class: "head-button", onclick: showPrivacy }, tr("Szczegóły")),
  el("button", { class: "head-button", onclick: () => {
    prefs.privacySeen = true;
    savePrefs();
    notice.hidden = true;
  } }, tr("Rozumiem")));
  notice.hidden = false;
}
document.getElementById("privacy").addEventListener("click", showPrivacy);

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
    showNotice();
    app.home = await api.loadHome();
    // Page files are read from disk on every request, the server code only when it starts.
    if (!Array.isArray(app.home.customTiles)) {
      showBanner(tr("Studio działa jeszcze w starej wersji. Zamknij jego okno (Ctrl+C), uruchom start.bat i odśwież stronę. Dane są bezpieczne."));
      return;
    }
    revision = app.home.revision;
    render();
    showSaved();
  } catch (error) {
    showBanner(tr`Nie udało się wczytać danych: ${error.message}`);
  }
}

start();
