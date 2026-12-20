/**
 * dom.ts — petits utilitaires d'interface.
 *
 * Règle de sécurité : on n'utilise JAMAIS innerHTML avec des données de la base.
 * Tout passe par textContent, donc un titre piégé (<img onerror=…>) s'affiche
 * comme du texte au lieu de s'exécuter.
 */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} introuvable`);
  return el as T;
}
export const $in = (id: string) => $<HTMLInputElement>(id);

type Child = Node | string | null | false | undefined;
/** Crée un élément : el("div", {className: "x"}, "texte", autreElement) */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...(children.filter(Boolean) as (Node | string)[])); // les chaînes deviennent du texte
  return node;
}

/** Icône du sprite SVG défini dans index.html. */
export function icon(name: string): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "ic");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

export function show(el: HTMLElement, visible = true) { el.classList.toggle("hidden", !visible); }

let toastTimer: number | undefined;
export function toast(msg: string) {
  const t = $("toast");
  t.textContent = msg;
  show(t);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => show(t, false), 2600);
}

/** Pile des dialogues ouverts : Échap ferme le dernier. */
const openDialogs: HTMLElement[] = [];
export function openDialog(id: string, focusId?: string) {
  const d = $(id);
  show(d);
  openDialogs.push(d);
  (focusId ? $(focusId) : d.querySelector<HTMLElement>("input,select,textarea,button"))?.focus();
}
export function closeDialog(id: string) {
  const d = $(id);
  show(d, false);
  const i = openDialogs.indexOf(d);
  if (i >= 0) openDialogs.splice(i, 1);
  d.dispatchEvent(new Event("closed"));
}
export const topDialog = () => openDialogs.at(-1) ?? null;

// Boutons [data-close] et clic sur le fond : fermeture
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const closer = t.closest("[data-close]");
  if (closer) return closeDialog(closer.closest(".modal")!.id);
  if (t.classList.contains("modal")) closeDialog(t.id);
});

/** Confirmation intégrée (remplace confirm()). */
export function ask(message: string, yesLabel = "OK", danger = false): Promise<boolean> {
  return dialogAsk(message, yesLabel, null, danger).then((v) => v !== null);
}
/** Saisie intégrée (remplace prompt()). Renvoie null si annulé. */
export function prompt(message: string, initial = "", yesLabel = "OK"): Promise<string | null> {
  return dialogAsk(message, yesLabel, initial);
}
function dialogAsk(message: string, yesLabel: string, initial: string | null, danger = false): Promise<string | null> {
  const form = $<HTMLFormElement>("form-ask"), input = $in("ask-input"), yes = $("ask-yes");
  $("ask-msg").textContent = message;
  yes.textContent = yesLabel;
  yes.classList.toggle("danger-btn", danger);
  show(input, initial !== null);
  input.value = initial ?? "";
  openDialog("dlg-ask", initial !== null ? "ask-input" : "ask-yes");
  if (initial !== null) input.select();
  return new Promise((resolve) => {
    let result: string | null = null;
    const dlg = $("dlg-ask");
    form.onsubmit = (e) => { e.preventDefault(); result = initial !== null ? input.value : ""; closeDialog("dlg-ask"); };
    $("ask-no").onclick = () => closeDialog("dlg-ask");
    dlg.addEventListener("closed", () => resolve(result), { once: true });
  });
}

/** Désactive un bloc pendant une opération longue (Argon2 prend ~1 s). */
export async function busy<T>(block: HTMLElement, fn: () => Promise<T>): Promise<T> {
  block.classList.add("busy");
  try { return await fn(); } finally { block.classList.remove("busy"); }
}

// ---------- Menu contextuel ----------
export interface MenuItem {
  label?: string;
  icon?: string;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  sep?: boolean;
  run?: () => void;
}
export function contextMenu(x: number, y: number, items: MenuItem[]) {
  const menu = $("ctx");
  menu.replaceChildren(...items.map((it) => {
    if (it.sep) return el("li", { className: "sep" });
    const li = el("li", {
      className: [it.danger && "danger", it.disabled && "disabled"].filter(Boolean).join(" "),
      tabIndex: -1, role: "menuitem",
    }, it.icon ? icon(it.icon) : el("span", { className: "ic" }), it.label ?? "", it.kbd ? el("span", { className: "kbd" }, it.kbd) : null);
    li.onclick = () => { hideMenu(); it.run?.(); };
    li.onkeydown = (e) => { if (e.key === "Enter") li.click(); };
    return li;
  }));
  show(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  menu.querySelector<HTMLElement>("li:not(.sep):not(.disabled)")?.focus();
}
export function hideMenu() { show($("ctx"), false); }
export const menuOpen = () => !$("ctx").classList.contains("hidden");
document.addEventListener("pointerdown", (e) => {
  if (menuOpen() && !(e.target as HTMLElement).closest("#ctx")) hideMenu();
});
