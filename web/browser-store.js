// The hosted version keeps everything in this browser. Same rules as studio/store.py:
// each save raises the revision and an outdated one is refused.
import { tr } from "./i18n.js";
const KEY = "deimic-studio";

function read() {
  const text = localStorage.getItem(KEY);
  return text === null ? null : JSON.parse(text);
}

function write(home) {
  try {
    localStorage.setItem(KEY, JSON.stringify(home));
  } catch {
    throw new Error(tr("przeglądarka nie pozwala zapisać danych (brak miejsca albo blokada). Wyeksportuj dane do pliku."));
  }
  return { revision: home.revision };
}

export function load(emptyHome) {
  let home;
  try {
    home = read();
  } catch {
    throw new Error(tr("dane w przeglądarce są uszkodzone. Zaimportuj plik z eksportu."));
  }
  if (!home) return structuredClone(emptyHome);
  return { ...emptyHome, ...home, settings: { ...emptyHome.settings, ...home.settings } };
}

export function save(home) {
  const current = read()?.revision ?? 0;
  if (home.revision !== current) {
    const error = new Error(tr("Dane zmieniły się w innej karcie"));
    error.status = 409;
    throw error;
  }
  return write({ ...home, revision: current + 1 });
}

export function replace(home) {
  let current = 0;
  try {
    current = read()?.revision ?? 0;
  } catch {
    // Importing is the way out of damaged data.
  }
  return write({ ...home, revision: current + 1 });
}

// Everything the studio has ever put in this browser.
export function erase() {
  for (const key of [KEY, `${KEY}-ui`]) localStorage.removeItem(key);
}
