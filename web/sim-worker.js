// Runs one simulation off the main thread, so an endless loop can be killed.
importScripts("sim-core.js");
self.onmessage = (event) => {
  self.words = event.data.words;
  self.postMessage(self.runPeriod(event.data.period));
};
