/**
 * main.ts — l'interface, organisée comme KeePassXC :
 * barre d'outils / arbre des groupes / tableau des entrées / panneau de détail.
 * La logique métier est dans vault.ts (base), generator.ts et storage.ts.
 */
import "./style.css";
import { registerSW } from "virtual:pwa-register";
import { Vault, WrongPasswordError, type EntryInput, type EntryView, type GroupView } from "./vault";
import { DEFAULT_GEN, generate, strength, type GenOptions } from "./generator";
import { pickExisting, pickNew, fileNameFor, type Store } from "./storage";
import { copySecret, clear as clearClipboard, clipboardPending } from "./clipboard";
import {
  $, $in, el, icon, show, toast, ask, prompt, busy,
  openDialog, closeDialog, topDialog, contextMenu, hideMenu, menuOpen, type MenuItem,
} from "./ui/dom";

// ---------- Réglages ----------
const AUTOLOCK_MINUTES = 5;
const mobile = () => matchMedia("(max-width:760px)").matches;

// ---------- État ----------
type SortKey = "title" | "user" | "url" | "notes" | "modified";
const state = {
  vault: null as Vault | null,             // base déchiffrée (seulement quand ouverte)
  store: null as Store | null,             // où lire/écrire le fichier
  lockedBytes: null as ArrayBuffer | null, // base rechiffrée pendant le verrouillage
  dirty: false,
  groupId: "",                             // groupe sélectionné dans l'arbre
  entryId: null as string | null,          // entrée sélectionnée
  editingId: null as string | null,        // entrée ouverte dans l'éditeur (null = nouvelle)
  sort: { key: "title" as SortKey, dir: 1 },
  rows: [] as EntryView[],                 // entrées affichées, dans l'ordre
  showPwd: false,
  lastActivity: Date.now(),
};
const V = () => state.vault!;

$("app-version").textContent = __APP_VERSION__;

// ============================================================
// Écrans
// ============================================================
type Screen = "scr-welcome" | "scr-unlock" | "scr-vault";
function goto(screen: Screen) {
  for (const id of ["scr-welcome", "scr-unlock", "scr-vault"]) show($(id), id === screen);
}
function setDirty(v: boolean) {
  state.dirty = v;
  show($("dirty-dot"), v);
  document.title = (v ? "● " : "") + (state.vault ? `${V().name} — Coffre` : "Coffre");
}
function paintMeter(bar: HTMLElement, label: HTMLElement | null, pwd: string) {
  const { bits, level } = strength(pwd);
  bar.style.width = `${Math.min(100, bits)}%`;
  bar.className = level;
  if (label) {
    label.textContent = pwd
      ? `Force : ${level} (≈ ${Math.round(bits)} bits)`
      : label.id === "new-meter-txt" ? "Astuce : une phrase de 4-5 mots vaut mieux qu'un mot compliqué." : "";
  }
}
const errorText = (e: unknown) =>
  e instanceof WrongPasswordError ? "Mot de passe incorrect." : `Fichier illisible : ${(e as Error).message ?? e}`;
const fmtDate = (d?: Date) =>
  d ? d.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "";
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
function avatar(title: string) {
  const a = el("div", { className: "avatar" }, (title.trim()[0] ?? "?").toUpperCase());
  a.style.background = `hsl(${hue(title)} 55% 48%)`;
  return a;
}

// ============================================================
// Accueil : créer / ouvrir
// ============================================================
async function openFile() {
  if (state.dirty && !(await ask("Des modifications ne sont pas enregistrées. Ouvrir une autre base quand même ?", "Ouvrir", true))) return;
  const store = await pickExisting($in("file-in"));
  if (!store) return;
  state.store = store;
  state.lockedBytes = null;
  state.vault = null;
  setDirty(false);
  showUnlock(null);
}
$("w-open").onclick = () => void openFile();
$("tb-open").onclick = () => void openFile();

$("w-create").onclick = () => {
  $in("new-pwd").value = $in("new-pwd2").value = "";
  $("new-err").textContent = "";
  paintMeter($("new-meter"), $("new-meter-txt"), "");
  openDialog("dlg-new", "new-name");
};
$in("new-pwd").oninput = () => paintMeter($("new-meter"), $("new-meter-txt"), $in("new-pwd").value);
$("form-new").onsubmit = async (ev) => {
  ev.preventDefault();
  const p1 = $in("new-pwd").value, p2 = $in("new-pwd2").value;
  const name = $in("new-name").value.trim() || "Mes mots de passe";
  const err = $("new-err");
  if (p1.length < 8) return void (err.textContent = "8 caractères minimum (vise plutôt 15+).");
  if (p1 !== p2) return void (err.textContent = "Les deux mots de passe ne correspondent pas.");
  err.textContent = "";
  const store = await pickNew(fileNameFor(name)); // emplacement choisi tout de suite
  if (!store) return;
  closeDialog("dlg-new");
  state.store = store;
  state.vault = Vault.create(name, p1);
  $in("new-pwd").value = $in("new-pwd2").value = "";
  openVault();
  setDirty(true);
  await save(); // la base existe aussitôt sur le disque
};

// ============================================================
// Déverrouillage (ouverture d'un fichier ou après verrouillage)
// ============================================================
function showUnlock(note: string | null) {
  $("unlock-file").textContent = state.store?.name ?? "";
  $("unlock-note").textContent = note ?? "";
  show($("unlock-note"), !!note);
  $in("unlock-pwd").value = "";
  $in("unlock-pwd").type = "password";
  $("unlock-err").textContent = "";
  goto("scr-unlock");
  $in("unlock-pwd").focus();
}
$("form-unlock").onsubmit = (ev) => {
  ev.preventDefault();
  void busy($("form-unlock"), async () => {
    $("unlock-err").textContent = "Déchiffrement…";
    try {
      const bytes = state.lockedBytes ?? (await state.store!.read());
      state.vault = await Vault.open(bytes, $in("unlock-pwd").value);
      const resumed = !!state.lockedBytes;
      state.lockedBytes = null;
      $in("unlock-pwd").value = "";
      $("unlock-err").textContent = "";
      openVault(resumed);
      setDirty(state.dirty);
    } catch (e) {
      $("unlock-err").textContent = errorText(e);
      $in("unlock-pwd").select();
    }
  });
};
$("unlock-cancel").onclick = async () => {
  if (state.dirty && !(await ask("Des modifications n'ont pas été enregistrées. Fermer la base quand même ?", "Fermer", true))) return;
  Object.assign(state, { lockedBytes: null, store: null, vault: null });
  setDirty(false);
  goto("scr-welcome");
};

// ============================================================
// Coffre ouvert
// ============================================================
function openVault(resume = false) {
  if (!resume || !state.groupId) { state.groupId = V().rootId; state.entryId = null; }
  $in("search").value = "";
  goto("scr-vault");
  refresh();
  state.lastActivity = Date.now();
}

/** Redessine tout (arbre, tableau, détail) à partir de la base. */
function refresh() {
  if (!state.vault) return;
  const groups = V().groups();
  if (!groups.some((g) => g.id === state.groupId)) state.groupId = V().rootId;
  renderTree(groups);
  renderTable();
  renderPreview();
}

// ---------- Arbre des groupes ----------
function renderTree(groups: GroupView[]) {
  const searching = !!$in("search").value.trim();
  $("tree").replaceChildren(...groups.map((g) => {
    const li = el("li", {
      className: ["tree-item", g.id === state.groupId && !searching && "active", g.isBin && "bin", g.inBin && "in-bin"].filter(Boolean).join(" "),
      role: "treeitem", tabIndex: 0,
    },
      icon(g.isBin ? "bin" : g.isRoot ? "db" : "folder"),
      el("span", { className: "name" }, g.isBin ? "Corbeille" : g.name || "(sans nom)"),
      g.entryCount ? el("span", { className: "count" }, String(g.entryCount)) : null);
    li.style.paddingLeft = `${8 + g.depth * 16}px`;
    li.onclick = () => selectGroup(g.id);
    li.onkeydown = (e) => { if (e.key === "Enter") selectGroup(g.id); };
    li.oncontextmenu = (e) => { e.preventDefault(); groupMenu(g, e.clientX, e.clientY); };
    longPress(li, (x, y) => groupMenu(g, x, y));
    // Glisser-déposer : on lâche une entrée sur un groupe pour l'y déplacer
    li.ondragover = (e) => { if (e.dataTransfer?.types.includes("text/x-coffre-entry")) { e.preventDefault(); li.classList.add("drop"); } };
    li.ondragleave = () => li.classList.remove("drop");
    li.ondrop = (e) => {
      e.preventDefault();
      li.classList.remove("drop");
      const id = e.dataTransfer!.getData("text/x-coffre-entry");
      if (id && V().get(id).groupId !== g.id) {
        V().move(id, g.id);
        setDirty(true);
        refresh();
        toast(`Déplacé vers « ${g.isBin ? "Corbeille" : g.name} »`);
      }
    };
    return li;
  }));
}

function selectGroup(id: string) {
  state.groupId = id;
  state.entryId = null;
  $in("search").value = "";
  closeDrawer();
  refresh();
}

function groupMenu(g: GroupView, x: number, y: number) {
  const items: MenuItem[] = g.isBin
    ? [{ label: "Vider la corbeille", icon: "trash", danger: true, disabled: g.entryCount === 0 && !g.hasChildren, run: () => void emptyBin() }]
    : [
        { label: "Nouvelle entrée ici", icon: "plus", disabled: g.inBin, run: () => { selectGroup(g.id); openEditor(null); } },
        { label: "Nouveau sous-groupe", icon: "folder-plus", disabled: g.inBin, run: () => void newGroup(g.id) },
        { sep: true },
        { label: "Renommer", icon: "edit", run: () => void renameGroup(g) },
        { label: g.inBin ? "Supprimer définitivement" : "Supprimer", icon: "trash", danger: true, disabled: g.isRoot, run: () => void deleteGroup(g) },
      ];
  contextMenu(x, y, items);
}

async function newGroup(parentId: string) {
  const name = await prompt("Nom du nouveau groupe :", "", "Créer");
  if (!name?.trim()) return;
  state.groupId = V().createGroup(parentId, name);
  setDirty(true);
  refresh();
}
async function renameGroup(g: GroupView) {
  const name = await prompt("Nouveau nom du groupe :", g.name, "Renommer");
  if (!name?.trim() || name === g.name) return;
  V().renameGroup(g.id, name);
  setDirty(true);
  refresh();
}
async function deleteGroup(g: GroupView) {
  const msg = g.inBin
    ? `Supprimer définitivement « ${g.name} » et tout son contenu ? Impossible à annuler.`
    : `Envoyer le groupe « ${g.name} » et tout son contenu à la corbeille ?`;
  if (!(await ask(msg, "Supprimer", true))) return;
  V().removeGroup(g.id);
  if (state.groupId === g.id) state.groupId = V().rootId;
  setDirty(true);
  refresh();
}
async function emptyBin() {
  if (!(await ask("Vider la corbeille ? Son contenu sera supprimé définitivement.", "Vider", true))) return;
  const n = V().emptyBin();
  setDirty(true);
  refresh();
  toast(`${n} élément(s) supprimé(s) définitivement`);
}
$("tree-add").onclick = () => {
  const g = V().groups().find((x) => x.id === state.groupId);
  void newGroup(g && !g.inBin ? g.id : V().rootId);
};

// ---------- Tableau des entrées ----------
function renderTable() {
  const query = $in("search").value.trim();
  const list = query ? V().entries({ query }) : V().entries({ groupId: state.groupId });
  const { key, dir } = state.sort;
  list.sort((a, b) => {
    if (key === "modified") return dir * ((a.modified?.getTime() ?? 0) - (b.modified?.getTime() ?? 0));
    return dir * a[key].localeCompare(b[key], "fr", { sensitivity: "base", numeric: true });
  });
  state.rows = list;
  if (state.entryId && !list.some((e) => e.id === state.entryId)) state.entryId = null;

  for (const th of document.querySelectorAll<HTMLElement>("#entries th[data-sort]")) {
    th.classList.toggle("asc", th.dataset.sort === key && dir === 1);
    th.classList.toggle("desc", th.dataset.sort === key && dir === -1);
  }

  const group = V().groups().find((g) => g.id === state.groupId);
  $("crumb").textContent = query
    ? `Résultats de recherche : ${list.length} entrée(s) pour « ${query} »`
    : breadcrumb(state.groupId);

  $("rows").replaceChildren(...list.map((e) => {
    const tr = el("tr", { draggable: !mobile() },
      el("td", {}, el("span", { className: "t-cell" }, avatar(e.title || "?"),
        el("span", {}, e.title || "(sans titre)"),
        query && e.groupName ? el("span", { className: "grp muted" }, `· ${e.groupId === V().rootId ? "racine" : e.groupName}`) : null)),
      el("td", {}, e.user),
      el("td", { className: "c-pwd mono" }, e.hasPassword ? "••••••" : ""),
      el("td", { className: "c-url" }, e.url),
      el("td", { className: "c-notes muted" }, e.notes.split("\n")[0]),
      el("td", { className: "c-mod muted" }, e.modified ? e.modified.toLocaleDateString("fr-FR") : ""));
    tr.dataset.id = e.id;
    if (e.id === state.entryId) tr.classList.add("active");
    tr.onclick = () => selectEntry(e.id, true);
    // Double-clic façon KeePassXC : la cellule décide de l'action
    tr.ondblclick = (ev) => {
      const col = (ev.target as HTMLElement).closest("td")?.cellIndex ?? 0;
      if (col === 1) void copySecret(e.user, "Nom d'utilisateur");
      else if (col === 2) void copySecret(V().password(e.id), "Mot de passe");
      else if (col === 3) openUrl(e.id);
      else openEditor(e.id);
    };
    tr.oncontextmenu = (ev) => { ev.preventDefault(); selectEntry(e.id, false); entryMenu(ev.clientX, ev.clientY); };
    longPress(tr, (x, y) => { selectEntry(e.id, false); entryMenu(x, y); });
    tr.ondragstart = (ev) => {
      ev.dataTransfer!.setData("text/x-coffre-entry", e.id);
      ev.dataTransfer!.effectAllowed = "move";
      tr.classList.add("dragging");
    };
    tr.ondragend = () => tr.classList.remove("dragging");
    return tr;
  }));

  const empty = $("empty");
  show(empty, !list.length);
  empty.textContent = query ? "Aucun résultat."
    : group?.isBin ? "La corbeille est vide."
    : "Aucune entrée dans ce groupe. Clique sur + pour en ajouter une.";
  updateToolbar();
}

function breadcrumb(groupId: string): string {
  const groups = V().groups();
  const parts: string[] = [];
  for (let g = groups.find((x) => x.id === groupId); g; g = groups.find((x) => x.id === g!.parentId)) {
    parts.unshift(g.isBin ? "Corbeille" : g.name);
  }
  return parts.join("  ›  ");
}

for (const th of document.querySelectorAll<HTMLElement>("#entries th[data-sort]")) {
  th.onclick = () => {
    const key = th.dataset.sort as SortKey;
    state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : 1 };
    renderTable();
  };
}

function selectEntry(id: string | null, openPreviewOnMobile: boolean) {
  state.entryId = id;
  state.showPwd = false;
  for (const tr of $("rows").children) tr.classList.toggle("active", (tr as HTMLElement).dataset.id === id);
  renderPreview();
  updateToolbar();
  if (id && openPreviewOnMobile && mobile()) $("preview").classList.add("open");
}

function entryMenu(x: number, y: number) {
  const id = state.entryId!;
  const e = V().get(id);
  const inBin = V().isInBin(id);
  contextMenu(x, y, [
    { label: "Copier le nom d'utilisateur", icon: "user", kbd: "Ctrl+B", disabled: !e.user, run: () => void copySecret(e.user, "Nom d'utilisateur") },
    { label: "Copier le mot de passe", icon: "key", kbd: "Ctrl+C", disabled: !e.hasPassword, run: () => void copySecret(V().password(id), "Mot de passe") },
    { label: "Copier l'URL", icon: "copy", disabled: !e.url, run: () => void copySecret(e.url, "URL") },
    { label: "Ouvrir l'URL", icon: "link", kbd: "Ctrl+U", disabled: !safeUrl(e.url), run: () => openUrl(id) },
    { sep: true },
    { label: "Modifier", icon: "edit", kbd: "Ctrl+E", run: () => openEditor(id) },
    { label: "Dupliquer", icon: "copy", kbd: "Ctrl+K", disabled: inBin, run: () => duplicateEntry(id) },
    { sep: true },
    { label: inBin ? "Supprimer définitivement" : "Supprimer", icon: "trash", kbd: "Suppr", danger: true, run: () => void deleteEntry(id) },
  ]);
}

// ---------- Panneau de détail ----------
function renderPreview() {
  const id = state.entryId;
  show($("preview-empty"), !id);
  show($("preview-body"), !!id);
  if (!id) { $("preview").classList.remove("open"); return; }
  const e = V().get(id);
  $("pv-avatar").replaceWith(Object.assign(avatar(e.title || "?"), { id: "pv-avatar" }));
  $("pv-title").textContent = e.title || "(sans titre)";
  $("pv-group").textContent = `Groupe : ${breadcrumb(e.groupId)}`;
  $("pv-user").textContent = e.user || "—";
  $("pv-pwd").textContent = !e.hasPassword ? "—" : state.showPwd ? V().password(id) : "••••••••••";
  const a = $<HTMLAnchorElement>("pv-url");
  a.textContent = e.url || "—";
  if (safeUrl(e.url)) a.href = e.url; else a.removeAttribute("href");
  $("pv-notes").textContent = e.notes || "—";
  $("pv-dates").textContent = `${fmtDate(e.modified)} · créé le ${fmtDate(e.created)}` +
    (e.historyCount ? ` · ${e.historyCount} version(s) précédente(s)` : "");
}
$("pv-eye").onclick = () => { state.showPwd = !state.showPwd; renderPreview(); };
$("pv-edit").onclick = () => state.entryId && openEditor(state.entryId);
$("pv-back").onclick = () => $("preview").classList.remove("open");
for (const b of document.querySelectorAll<HTMLElement>("[data-pv-copy]")) {
  b.onclick = () => {
    if (!state.entryId) return;
    if (b.dataset.pvCopy === "pwd") void copySecret(V().password(state.entryId), "Mot de passe");
    else void copySecret(V().get(state.entryId).user, "Nom d'utilisateur");
  };
}

// ---------- Barre d'outils ----------
function updateToolbar() {
  for (const b of document.querySelectorAll<HTMLButtonElement>(".tb.needs-entry")) b.disabled = !state.entryId;
  const g = V().groups().find((x) => x.id === state.groupId);
  ($("tb-new") as HTMLButtonElement).disabled = !!g?.inBin && !$in("search").value;
}
$("tb-save").onclick = () => void busy($("tb-save"), save);
$("tb-lock").onclick = () => void lock("manual");
$("tb-new").onclick = () => openEditor(null);
$("tb-edit").onclick = () => state.entryId && openEditor(state.entryId);
$("tb-del").onclick = () => state.entryId && void deleteEntry(state.entryId);
$("tb-cuser").onclick = () => state.entryId && void copySecret(V().get(state.entryId).user, "Nom d'utilisateur");
$("tb-cpwd").onclick = () => state.entryId && void copySecret(V().password(state.entryId), "Mot de passe");
$("tb-url").onclick = () => state.entryId && openUrl(state.entryId);
$("tb-gen").onclick = () => openGenerator(false);
$in("search").oninput = () => { state.entryId = null; refresh(); };

// ---------- Tiroir des groupes (mobile) ----------
$("tb-groups").onclick = () => { $("tree-pane").classList.add("open"); show($("scrim")); };
function closeDrawer() { $("tree-pane").classList.remove("open"); show($("scrim"), false); }
$("scrim").onclick = closeDrawer;

// ============================================================
// Actions sur les entrées
// ============================================================
const safeUrl = (u: string) => /^https?:\/\//i.test(u.trim());
function openUrl(id: string) {
  const url = V().get(id).url;
  if (safeUrl(url)) window.open(url, "_blank", "noopener,noreferrer");
  else toast(url ? "URL non prise en charge (http/https uniquement)" : "Pas d'URL pour cette entrée");
}
function duplicateEntry(id: string) {
  state.entryId = V().duplicate(id);
  setDirty(true);
  refresh();
  toast("Entrée dupliquée");
}
async function deleteEntry(id: string) {
  const e = V().get(id);
  const inBin = V().isInBin(id);
  const msg = inBin
    ? `Supprimer définitivement « ${e.title} » ? Impossible à annuler.`
    : `Envoyer « ${e.title || "cette entrée"} » à la corbeille ?`;
  if (!(await ask(msg, "Supprimer", true))) return;
  V().remove(id);
  state.entryId = null;
  setDirty(true);
  refresh();
  toast(inBin ? "Entrée supprimée définitivement" : "Entrée envoyée à la corbeille");
}

// ---------- Éditeur ----------
const FORM: Record<keyof EntryInput, string> = {
  Title: "e-title", UserName: "e-user", Password: "e-pwd", URL: "e-url", Notes: "e-notes",
};
function openEditor(id: string | null) {
  hideMenu();
  state.editingId = id;
  $("entry-h").textContent = id ? "Modifier l'entrée" : "Nouvelle entrée";
  const data = id ? V().read(id) : null;
  for (const [field, inputId] of Object.entries(FORM)) $in(inputId).value = data ? data[field as keyof EntryInput] : "";
  if (!id) $in("e-pwd").value = generate(readGenOptions()); // mot de passe fort d'office
  $in("e-pwd").type = "password";
  paintMeter($("e-meter"), $("e-meter-txt"), $in("e-pwd").value);

  // Liste des groupes (hors corbeille, sauf si l'entrée y est déjà)
  const current = id ? V().get(id).groupId : (V().groups().find((g) => g.id === state.groupId && !g.inBin)?.id ?? V().rootId);
  const sel = $<HTMLSelectElement>("e-group");
  sel.replaceChildren(...V().groups()
    .filter((g) => !g.inBin || g.id === current)
    .map((g) => el("option", { value: g.id, selected: g.id === current },
      `${"\u00a0\u00a0\u00a0".repeat(g.depth)}${g.isBin ? "Corbeille" : g.name}`)));
  const ev = id ? V().get(id) : null;
  $("e-dates").textContent = ev ? `Créée le ${fmtDate(ev.created)} · modifiée le ${fmtDate(ev.modified)}` : "";
  openDialog("dlg-entry", "e-title");
}
$in("e-pwd").oninput = () => paintMeter($("e-meter"), $("e-meter-txt"), $in("e-pwd").value);
$("e-gen").onclick = () => openGenerator(true);
$("form-entry").onsubmit = (ev) => {
  ev.preventDefault();
  const data = Object.fromEntries(Object.entries(FORM).map(([f, i]) => [f, $in(i).value])) as EntryInput;
  const groupId = $<HTMLSelectElement>("e-group").value;
  state.entryId = V().upsert(data, state.editingId ?? undefined, groupId);
  if (!$in("search").value) state.groupId = groupId; // on suit l'entrée dans son groupe
  setDirty(true);
  closeDialog("dlg-entry");
  refresh();
};
$("dlg-entry").addEventListener("closed", () => { $in("e-pwd").value = ""; state.editingId = null; });

// ---------- Générateur ----------
const GEN_KEYS = ["upper", "lower", "digits", "symbols", "noAmbiguous"] as const;
function readGenOptions(): GenOptions {
  const o: GenOptions = { ...DEFAULT_GEN, length: Number($in("gen-len").value) };
  for (const k of GEN_KEYS) o[k] = $in(`gen-${k}`).checked;
  return o;
}
function refreshGen() {
  $("gen-len-v").textContent = $in("gen-len").value;
  $in("gen-out").value = generate(readGenOptions());
  paintMeter($("gen-meter"), $("gen-meter-txt"), $in("gen-out").value);
}
function openGenerator(forEditor: boolean) {
  show($("gen-apply"), forEditor);
  refreshGen();
  openDialog("dlg-gen", forEditor ? "gen-apply" : "gen-copy");
}
for (const id of ["gen-len", ...GEN_KEYS.map((k) => `gen-${k}`)]) $in(id).oninput = refreshGen;
$("gen-again").onclick = refreshGen;
$("gen-copy").onclick = () => void copySecret($in("gen-out").value, "Mot de passe");
$("gen-apply").onclick = () => {
  $in("e-pwd").value = $in("gen-out").value;
  paintMeter($("e-meter"), $("e-meter-txt"), $in("e-pwd").value);
  closeDialog("dlg-gen");
};
$("dlg-gen").addEventListener("closed", () => { $in("gen-out").value = ""; });

// ---------- Boutons 👁 ----------
document.addEventListener("click", (ev) => {
  const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-toggle]");
  if (!t) return;
  const input = $in(t.dataset.toggle!);
  input.type = input.type === "password" ? "text" : "password";
});

// ---------- Appui long = clic droit (tactile) ----------
function longPress(node: HTMLElement, fn: (x: number, y: number) => void) {
  let timer: number | undefined;
  node.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    timer = window.setTimeout(() => { fn(t.clientX, t.clientY); timer = undefined; }, 550);
  }, { passive: true });
  for (const type of ["touchend", "touchmove", "touchcancel"]) {
    node.addEventListener(type, () => clearTimeout(timer), { passive: true });
  }
}

// ============================================================
// Enregistrer
// ============================================================
async function save() {
  if (!state.vault || !state.store) return;
  try {
    await state.store.write(await V().save());
    setDirty(false);
    toast(state.store.writesInPlace ? "Enregistré ✓" : "Fichier téléchargé ✓ — remplace l'ancien dans ton dossier Google Drive");
  } catch (e) {
    toast(`Échec de l'enregistrement : ${(e as Error).message}`);
  }
}

// ============================================================
// Verrouillage
// ============================================================
// On rechiffre la base en mémoire puis on jette l'objet déchiffré :
// les modifs non enregistrées survivent, mais rien n'est lisible sans le mot de passe.
async function lock(reason: "manual" | "auto") {
  if (!state.vault) return;
  hideMenu();
  for (const id of ["dlg-entry", "dlg-gen", "dlg-ask"]) if (!$(id).classList.contains("hidden")) closeDialog(id);
  state.lockedBytes = await V().save();
  state.vault = null;
  $("rows").replaceChildren();
  $("tree").replaceChildren();
  closeDrawer();
  const unsaved = state.dirty ? " Tes modifications non enregistrées sont conservées (chiffrées)." : "";
  showUnlock((reason === "auto" ? `Verrouillée après ${AUTOLOCK_MINUTES} min d'inactivité.` : "Base verrouillée.") + unsaved);
}

// Inactivité : on compare des horodatages plutôt que de compter sur un minuteur,
// car les navigateurs gèlent les minuteurs des onglets en arrière-plan.
for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
  document.addEventListener(type, () => { state.lastActivity = Date.now(); }, { passive: true });
}
function checkIdle() {
  if (state.vault && Date.now() - state.lastActivity > AUTOLOCK_MINUTES * 60_000) void lock("auto");
}
setInterval(checkIdle, 10_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    checkIdle();
    if (clipboardPending()) void clearClipboard();
  }
});
window.addEventListener("beforeunload", (e) => { if (state.dirty) e.preventDefault(); });

// ============================================================
// Raccourcis clavier (ceux de KeePassXC)
// ============================================================
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (menuOpen()) return hideMenu();
    const d = topDialog();
    if (d) return closeDialog(d.id);
    if ($("preview").classList.contains("open")) return $("preview").classList.remove("open");
    if ($in("search").value) { $in("search").value = ""; state.entryId = null; refresh(); return; }
    return;
  }
  if (!state.vault || topDialog()) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const typing = (e.target as HTMLElement).matches("input,textarea,select");
  const id = state.entryId;
  const act = (fn: () => void) => { e.preventDefault(); fn(); };

  if (ctrl && k === "s") return act(() => void busy($("tb-save"), save));
  if (ctrl && k === "l") return act(() => void lock("manual"));
  if (ctrl && k === "f") return act(() => { $in("search").focus(); $in("search").select(); });
  if (ctrl && k === "n") return act(() => openEditor(null));
  if (ctrl && k === "g") return act(() => openGenerator(false));
  if (!id) {
    if (!typing && (e.key === "ArrowDown" || e.key === "ArrowUp") && state.rows.length) act(() => selectEntry(state.rows[0].id, false));
    return;
  }
  if (ctrl && k === "b") return act(() => void copySecret(V().get(id).user, "Nom d'utilisateur"));
  if (ctrl && k === "c" && !typing && !getSelection()?.toString()) return act(() => void copySecret(V().password(id), "Mot de passe"));
  if (ctrl && k === "u") return act(() => openUrl(id));
  if (ctrl && k === "e") return act(() => openEditor(id));
  if (ctrl && k === "k") return act(() => duplicateEntry(id));
  if (typing) return;
  if (e.key === "Enter") return act(() => openEditor(id));
  if (e.key === "Delete") return act(() => void deleteEntry(id));
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    act(() => {
      const i = state.rows.findIndex((r) => r.id === id) + (e.key === "ArrowDown" ? 1 : -1);
      const next = state.rows[Math.max(0, Math.min(state.rows.length - 1, i))];
      selectEntry(next.id, false);
      document.querySelector(`#rows tr.active`)?.scrollIntoView({ block: "nearest" });
    });
  }
});
// Depuis la recherche, Flèche bas descend dans le tableau
$in("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && state.rows.length) {
    e.preventDefault();
    $in("search").blur();
    selectEntry(state.rows[0].id, false);
  }
});

// ============================================================
// Mise à jour de l'appli (PWA)
// ============================================================
// Une nouvelle version ne s'installe jamais toute seule : tu cliques quand tu veux.
// (Rien à faire quand l'appli est ouverte comme simple fichier local.)
if (location.protocol.startsWith("http")) {
  const updateSW = registerSW({
    onNeedRefresh() {
      show($("update-banner"));
      $("btn-update").onclick = async () => {
        if (state.dirty && !(await ask("Des modifications ne sont pas enregistrées. Mettre à jour quand même ?", "Mettre à jour", true))) return;
        void updateSW(true);
      };
    },
  });
}
