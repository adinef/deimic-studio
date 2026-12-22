async function call(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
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

export const loadCatalog = () => call("GET", "/api/catalog");
export const loadHome = () => call("GET", "/api/home");
export const saveHome = (home) => call("PUT", "/api/home", home);
export const generate = (script, home) => call("POST", "/api/generate", { script, home });
export const importDevices = (code, known) => call("POST", "/api/import", { code, known });
export const checkBlock = (block) => call("POST", "/api/check-block", { block });
export const saveScript = (script, home) => call("POST", "/api/save-script", { script, home });
export const pickFolder = (home) => call("POST", "/api/pick-folder", { home });
export const importHome = (home) => call("POST", "/api/import-home", { home });
