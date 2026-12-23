// A file with the devices alone: with their rooms and the look of the house, but without scripts.
import { tr } from "./i18n.js";
import { usedIn } from "./devices.js";

export const DEVICES_ONLY = "deimic-devices";

export const devicesOf = ({ devices, places, settings }) => ({
  version: 1, kind: DEVICES_ONLY, devices, places, layout: settings.layout || {} });

export const withDevices = (home, { devices, places, layout }) => ({
  ...home, devices, places, settings: { ...home.settings, layout: layout || {} } });

// Names of the scripts that use something which the file does not have.
export function scriptsLosing(app, { devices, places }) {
  const kept = new Set([...devices, ...places].map((entry) => entry.id));
  const lost = [...app.home.devices, ...app.home.places].filter((entry) => !kept.has(entry.id));
  return [...new Set(lost.flatMap((entry) => usedIn(app, entry.id)))].map((name) => `„${name || tr("bez nazwy")}”`);
}
