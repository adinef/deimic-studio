// Runs one simulation off the main thread, so an endless loop can be killed.
importScripts("sim-core.js");
self.onmessage = (event) => self.postMessage(event.data.period
  ? self.runPeriod(event.data.period) : self.runScript(event.data.code, event.data.env));
