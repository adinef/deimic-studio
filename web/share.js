// Sharing a script: the system share sheet where there is one, a small dialog elsewhere.
import { copyText, dialog, download, el } from "./ui.js";

const MAIL_LIMIT = 2000; // longer mailto: addresses get cut by mail programs

const fileName = (name) => `${name.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "skrypt"}.js`;

function shareDialog(name, code) {
  const text = encodeURIComponent(code);
  const mail = `mailto:?subject=${encodeURIComponent(name)}&body=${encodeURIComponent(code.replace(/\n/g, "\r\n"))}`;
  const copy = el("button", { class: "button", onclick: async () => {
    copy.textContent = await copyText(code) ? "Skopiowano" : "Nie udało się";
  } }, "Kopiuj");
  dialog(`Udostępnij „${name}”`, el("div", { class: "form" },
    el("div", { class: "share-ways" }, copy,
      el("button", { class: "button", onclick: () => download(fileName(name), code, "text/javascript") }, "Pobierz plik"),
      el("a", { class: "button", href: `https://wa.me/?text=${text}`, target: "_blank", rel: "noopener noreferrer" }, "WhatsApp"),
      mail.length <= MAIL_LIMIT ? el("a", { class: "button", href: mail }, "E-mail") : null),
    el("p", { class: "hint" }, "Do Messengera i innych aplikacji skopiuj tekst i wklej go w rozmowie. Na telefonie, gdy studio "
      + "działa przez https, zamiast tego okna otwiera się systemowa lista aplikacji.")),
  [{ label: "Zamknij", run: () => true }]);
}

export async function shareScript(name, code) {
  if (!navigator.share) return shareDialog(name, code);
  try {
    await navigator.share({ title: name, text: code });
  } catch (error) {
    if (error.name !== "AbortError") shareDialog(name, code); // closing the sheet is not a failure
  }
  return undefined;
}
