// Addresses are relative, so the studio also works under a path such as /deimic/.
// In the hosted version the data lives in this browser; see browser-store.js.
import * as browserStore from "./browser-store.js";
import { language } from "./i18n.js";
import { download } from "./ui.js";

let hosted = false;
let emptyHome = null;

async function call(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { "X-Language": language, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || response.statusText);
    error.status = response.status;
    throw error;
  }
  return data;
}

// Has to be called first: the answer says which version this is.
export async function loadCatalog() {
  const catalog = await call("GET", "api/catalog");
  hosted = Boolean(catalog.hosted);
  emptyHome = catalog.emptyHome;
  return catalog;
}

export async function loadHome() {
  return hosted ? browserStore.load(emptyHome) : call("GET", "api/home");
}

const checkHome = (home) => call("POST", "api/check-home", { home });

export async function saveHome(home) {
  if (!hosted) return call("PUT", "api/home", home);
  try {
    await checkHome(home);
  } catch (error) {
    // Only wrong data stops the save; a server that is down must not cost anybody their work.
    if (error.status === 400) throw error;
  }
  return browserStore.save(home);
}

export async function exportHome() {
  if (!hosted) return location.assign("api/export");
  return download("deimic-studio.json", JSON.stringify(browserStore.load(emptyHome), null, 2), "application/json");
}

export const eraseAll = () => browserStore.erase();

export const generate = (script, home) => call("POST", "api/generate", { script, home });
export const importDevices = (code, known) => call("POST", "api/import", { code, known });
export const readScript = (code, home, used) => call("POST", "api/read-script", { code, home, used });
export const checkBlock = (block) => call("POST", "api/check-block", { block });

export async function saveScript(script, home) {
  if (!hosted) return call("POST", "api/save-script", { script, home });
  const { files } = await call("POST", "api/script-files", { script, home });
  for (const { name, code } of files) download(name, code, "text/javascript");
  return { files };
}

export const pickFolder = (home) => call("POST", "api/pick-folder", { home });

export async function importHome(home) {
  if (!hosted) return call("POST", "api/import-home", { home });
  return browserStore.replace((await checkHome(home)).home);
}
