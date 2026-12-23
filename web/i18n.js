// The language of the page. The texts in the code are Polish and serve as keys of en.json,
// which the server uses too. Names given by the user never go through tr().
const KEY = "deimic-studio-ui"; // see prefs.js

function chosen() {
  try {
    return JSON.parse(localStorage.getItem(KEY))?.language === "en" ? "en" : "pl";
  } catch {
    return "pl";
  }
}

export const language = chosen();
// The modules that import this one wait, so their constants may use tr() as well.
export const words = language === "en" ? await fetch("en.json").then((answer) => answer.json()) : {};

// tr("Usuń") or tr`Zapisano w ${folder}`, where the key is "Zapisano w {0}".
export function tr(text, ...values) {
  const key = typeof text === "string" ? text : text.reduce((all, part, i) => `${all}{${i - 1}}${part}`);
  return (words[key] ?? key).replace(/\{(\d+)\}/g, (whole, i) => (i < values.length ? values[i] : whole));
}

// The texts written straight in index.html.
export function translatePage() {
  document.documentElement.lang = language;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.data.trim();
    if (text) walker.currentNode.data = walker.currentNode.data.replace(text, () => tr(text));
  }
  for (const node of document.querySelectorAll("body [aria-label]")) node.ariaLabel = tr(node.ariaLabel);
}
