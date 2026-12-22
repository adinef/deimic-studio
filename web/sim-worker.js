// Runs one simulation off the main thread, so an endless loop can be killed.
importScripts("sim-core.js");
self.onmessage = (event) => self.postMessage(self.runScript(event.data.code, event.data.env));
