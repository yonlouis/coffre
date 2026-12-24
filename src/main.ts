/**
 * main.ts — l'interface, organisée comme KeePassXC :
 * barre d'outils / arbre des groupes / tableau des entrées / panneau de détail.
 * La logique métier est dans vault.ts (base), sync.ts (Google Drive),
 * generator.ts et storage.ts (fichiers locaux).
 */
// Polices embarquées dans l'appli (aucun chargement depuis Google : la CSP l'interdit)
import "@fontsource/rubik-mono-one/400.css";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "./style.css";
import { registerSW } from "virtual:pwa-register";
import { Vault, WrongPasswordError, type EntryInput, type EntryView, type GroupView, type AttachmentInfo, type FileChanges, type NoteItem, type NoteKind, type BudgetItem, type BudgetKind, type BudgetFreq } from "./vault";
import { monthly, nextDue, remaining, totalMonthly, isOver, euros } from "./budget";
import { DEFAULT_GEN, generate, strength, type GenOptions } from "./generator";
import { pickExisting, pickNew, fileNameFor, type Store } from "./storage";
import { copySecret, clear as clearClipboard, clipboardPending } from "./clipboard";
import { googleConfigured, accessToken, signIn, consumeRedirect, rememberedAccount, rememberAccount, redirectUri, calendarGranted, tokenHasCalendar, type AuthIntent } from "./google-auth";
import { ensureCalendar, createReminder, deleteReminder, CalendarAuth, CalendarOffline } from "./calendar";

type Tab = "pwd" | "budget" | "notes";
const PENDING_REMIND = "coffre.pending.reminder"; // tuile dont le rappel attend l'autorisation Google
const PENDING_TILE = "coffre.pending.tile";       // tuile à ouvrir (lien reçu dans un rappel)

import { listBases, reachable, accountEmail, AuthRequired, Offline, DriveError } from "./drive";
import { DriveSync, loadForOpen, createInDrive, type SyncStatus } from "./sync";
import { checkPasswords, BreachOffline } from "./breach";
import { parseOtp, normalizeOtp, totpCode, formatCode, OtpError } from "./totp";
import { scanCamera, decodeImage, cameraAvailable } from "./qr";
import { recents, forget, dropCached, getCached, type CachedBase } from "./cache";
import {
  info as quickInfo, support as quickSupport, enableDevice, enablePhone, unlock as quickUnlock,
  disable as quickDisable, touchFullUnlock, isDesktop, QuickUnlockError, QUICK_MAX_DAYS, type QuickMode,
} from "./quick-unlock";
import {
  $, $in, el, icon, show, toast, ask, prompt, busy,
  openDialog, closeDialog, topDialog, contextMenu, hideMenu, menuOpen, type MenuItem,
} from "./ui/dom";

// ---------- Réglages ----------
const AUTOLOCK_MINUTES = 5;
const SYNC_DELAY_MS = 1500;       // envoi vers Drive 1,5 s après la dernière modification
const PULL_EVERY_MS = 60_000;     // vérification des changements faits ailleurs
const mobile = () => matchMedia("(max-width:760px)").matches;

// ---------- État ----------
type SortKey = "title" | "user" | "url" | "notes" | "modified";
const state = {
  vault: null as Vault | null,             // base déchiffrée (seulement quand ouverte)
  store: null as Store | null,             // fichier local (si la base n'est pas dans Drive)
  sync: null as DriveSync | null,          // synchro Drive (si la base est dans Drive)
  opening: null as { bytes: ArrayBuffer; cache: CachedBase; status: SyncStatus } | null, // base Drive en attente de déverrouillage
  lockedBytes: null as ArrayBuffer | null, // base rechiffrée pendant le verrouillage
  dirty: false,                            // modifs pas encore enregistrées NULLE PART
  newMode: "drive" as "drive" | "local",
  groupId: "",                             // groupe sélectionné dans l'arbre
  entryId: null as string | null,          // entrée sélectionnée
  editingId: null as string | null,
  // pièces jointes en cours d'édition : gardées, retirées, ajoutées (validées avec « OK »)
  files: { kept: [] as AttachmentInfo[], removed: [] as string[], added: [] as { name: string; bytes: Uint8Array }[] },
  filesOwner: { list: "e-files", id: null as string | null }, // éditeur dont on édite les documents
  viewing: null as { id: string; name: string } | null,
  tab: "pwd" as Tab,                         // onglet affiché
  noteFilter: "all",                         // filtre de l'onglet Notes
  noteId: null as string | null,             // tuile ouverte dans l'éditeur
  budgetId: null as string | null,           // abonnement ouvert dans l'éditeur        // entrée ouverte dans l'éditeur (null = nouvelle)
  sort: { key: "title" as SortKey, dir: 1 },
  rows: [] as EntryView[],                 // entrées affichées, dans l'ordre
  showPwd: false,
  lastActivity: Date.now(),
  syncTimer: undefined as number | undefined,
  syncState: "synced" as SyncStatus["state"],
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
  show($("dirty-dot"), v || !!state.sync?.pending);
  document.title = (v ? "● " : "") + (state.vault ? `${V().name} — Coffre` : "Coffre");
  if (v && state.sync) scheduleSync();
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
  // Direction C : initiale à l'encre sur fond blanc ou rose (alterné selon le titre)
  return el("div", { className: hue(title) % 2 ? "avatar pink" : "avatar" }, (title.trim()[0] ?? "?").toUpperCase());
}
function welcomeError(msg: string) { $("welcome-err").textContent = msg; }
const driveErrorText = (e: unknown) =>
  e instanceof Offline ? "Pas de connexion Internet."
  : e instanceof AuthRequired ? "Connexion Google expirée, réessaie."
  : e instanceof DriveError ? e.message
  : `Erreur : ${(e as Error).message ?? e}`;

// ============================================================
// Accueil
// ============================================================
async function renderWelcome() {
  show($("drive-zone"), googleConfigured());
  const acc = rememberedAccount();
  $("g-email").textContent = acc ?? "";
  show($("g-account"), !!acc);
  ($("local-zone") as HTMLDetailsElement).open = !googleConfigured();
  const list = $("recent-list");
  const items = await Promise.all(recents().map(async (r) => ({ r, cached: await getCached(r.fileId) })));
  list.replaceChildren(...items.map(({ r, cached }) => {
    const x = el("button", { className: "btn icon ghost r-x", title: "Retirer de la liste (le fichier reste dans Drive)" }, icon("x"));
    x.onclick = async (e) => {
      e.stopPropagation();
      const warn = cached?.pending ? " Attention : des modifications faites hors ligne n'ont pas encore été envoyées et seront perdues." : "";
      if (!(await ask(`Retirer « ${r.name} » de cet appareil ? Le fichier reste dans Google Drive.${warn}`, "Retirer", !!cached?.pending))) return;
      forget(r.fileId);
      await dropCached(r.fileId);
      void renderWelcome();
    };
    const li = el("li", { tabIndex: 0 },
      icon("cloud"),
      el("div", {},
        el("div", { className: "r-name" }, r.name.replace(/\.kdbx$/i, "")),
        el("div", { className: "r-sub" }, cached?.pending ? "Google Drive · modifications en attente d'envoi" : "Google Drive")),
      x);
    li.onclick = () => void openDrive(r.fileId);
    li.onkeydown = (e) => { if (e.key === "Enter") void openDrive(r.fileId); };
    return li;
  }));
  show(list, items.length > 0);
}

/** Exécute une action Drive, en passant d'abord par Google si besoin. */
function withGoogle(intent: AuthIntent, run: () => void) {
  welcomeError("");
  if (accessToken()) return run();
  signIn(intent); // la page part vers Google et revient avec l'intention à reprendre
}

$("w-drive-create").onclick = () => withGoogle({ do: "create" }, () => openNewDialog("drive"));
$("w-drive-open").onclick = () => withGoogle({ do: "pick" }, () => void showPick());
$("w-drive-import").onclick = () => withGoogle({ do: "import" }, () => void importToDrive());
$("w-open").onclick = () => void openLocalFile();
$("g-switch").onclick = (e) => {
  e.preventDefault();
  rememberAccount(null); // la prochaine connexion reproposera le choix du compte
  void renderWelcome();
  toast("Le choix du compte Google sera proposé à la prochaine connexion");
};
$("w-create").onclick = () => openNewDialog("local");

async function showPick() {
  const list = $("pick-list");
  list.replaceChildren(el("li", { className: "muted" }, "Chargement…"));
  openDialog("dlg-pick");
  try {
    const files = await listBases();
    list.replaceChildren(...(files.length ? files.map((f) => {
      const li = el("li", { tabIndex: 0 }, icon("db"), el("span", {}, f.name),
        el("span", { className: "p-sub" }, new Date(f.modifiedTime).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })));
      li.onclick = () => { closeDialog("dlg-pick"); void openDrive(f.id); };
      li.onkeydown = (e) => { if (e.key === "Enter") li.click(); };
      return li;
    }) : [el("li", { className: "muted" }, "Aucune base pour l'instant. Crée-en une ou importe un fichier.")]));
  } catch (e) {
    if (e instanceof AuthRequired) return signIn({ do: "pick" });
    list.replaceChildren(el("li", { className: "err" }, driveErrorText(e)));
  }
}

async function importToDrive() {
  const input = $in("file-in");
  input.value = "";
  const file = await new Promise<File | null>((resolve) => {
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return;
  try {
    // Le fichier est envoyé tel quel, toujours chiffré : pas besoin du mot de passe ici.
    const cache = await busy($("scr-welcome"), async () => createInDrive(file.name, await file.arrayBuffer()));
    toast("Fichier importé dans Google Drive ✓");
    state.opening = { bytes: cache.bytes, cache, status: { state: "synced", message: "Synchronisé" } };
    showUnlock(null, cache.name, "drive");
  } catch (e) {
    if (e instanceof AuthRequired) return signIn({ do: "import" });
    welcomeError(`Import impossible : ${driveErrorText(e)}`);
  }
}

/** Ouvre une base Drive : télécharge (ou reprend la copie locale), puis demande le mot de passe. */
async function openDrive(fileId: string) {
  welcomeError("");
  const cached = await getCached(fileId);
  // Pas de jeton : on passe par Google… sauf si on est hors ligne avec une copie locale.
  if (!accessToken()) {
    if (!cached || await busy($("scr-welcome"), () => reachable())) return signIn({ do: "open", fileId });
  }
  try {
    state.opening = await busy($("scr-welcome"), () => loadForOpen(fileId));
    state.store = null;
    showUnlock(state.opening.status.state === "synced" ? null : state.opening.status.message, state.opening.cache.name, "drive", true);
  } catch (e) {
    if (e instanceof AuthRequired) return signIn({ do: "open", fileId });
    goto("scr-welcome");
    welcomeError(`Ouverture impossible : ${driveErrorText(e)}`);
  }
}

async function openLocalFile() {
  const store = await pickExisting($in("file-in"));
  if (!store) return;
  state.store = store;
  state.sync = null;
  state.opening = null;
  showUnlock(null, store.name, "local", true);
}

function openNewDialog(mode: "drive" | "local") {
  state.newMode = mode;
  $("new-h").textContent = mode === "drive" ? "Créer une base dans Google Drive" : "Créer un fichier local";
  $in("new-pwd").value = $in("new-pwd2").value = "";
  $("new-err").textContent = "";
  paintMeter($("new-meter"), $("new-meter-txt"), "");
  openDialog("dlg-new", "new-name");
}
$in("new-pwd").oninput = () => paintMeter($("new-meter"), $("new-meter-txt"), $in("new-pwd").value);
$("form-new").onsubmit = async (ev) => {
  ev.preventDefault();
  const p1 = $in("new-pwd").value, p2 = $in("new-pwd2").value;
  const name = $in("new-name").value.trim() || "Mes mots de passe";
  const err = $("new-err");
  if (p1.length < 8) return void (err.textContent = "8 caractères minimum (vise plutôt 15+).");
  if (p1 !== p2) return void (err.textContent = "Les deux mots de passe ne correspondent pas.");
  err.textContent = "";

  if (state.newMode === "drive") {
    await busy($("form-new"), async () => {
      err.textContent = "Création dans Google Drive…";
      const vault = Vault.create(name, p1);
      try {
        const cache = await createInDrive(fileNameFor(name), await vault.save());
        closeDialog("dlg-new");
        $in("new-pwd").value = $in("new-pwd2").value = "";
        state.vault = vault;
        state.store = null;
        startSync(cache, { state: "synced", message: "Synchronisé", at: new Date() });
        openVault();
        setDirty(false);
        toast("Base créée dans Google Drive (dossier « Coffre ») ✓");
        await refreshBioToolbar();
        void offerBio(cache.fileId);
      } catch (e) {
        if (e instanceof AuthRequired) return signIn({ do: "create" });
        err.textContent = `Création impossible : ${driveErrorText(e)}`;
      }
    });
    return;
  }

  const store = await pickNew(fileNameFor(name)); // emplacement choisi tout de suite
  if (!store) return;
  closeDialog("dlg-new");
  state.store = store;
  state.sync = null;
  state.vault = Vault.create(name, p1);
  $in("new-pwd").value = $in("new-pwd2").value = "";
  openVault();
  setDirty(true);
  await save(); // la base existe aussitôt sur le disque
  await refreshBioToolbar();
  void offerBio(`local:${store.name}`);
};

// ============================================================
// Déverrouillage (ouverture ou après verrouillage)
// ============================================================
/** `autoBio` : lancer tout de suite l'empreinte (à l'ouverture d'une base, jamais juste après un verrouillage). */
function showUnlock(note: string | null, fileName?: string, source?: "drive" | "local", autoBio = false) {
  if (fileName) $("unlock-file").textContent = fileName;
  if (source) $("unlock-src-ic").firstElementChild!.setAttribute("href", source === "drive" ? "#i-cloud" : "#i-db");
  $("unlock-note").textContent = note ?? "";
  show($("unlock-note"), !!note);
  $in("unlock-pwd").value = "";
  $in("unlock-pwd").type = "password";
  $("unlock-err").textContent = "";
  goto("scr-unlock");
  void prepareBio(autoBio);
}

/** Identifiant de la base ouverte pour l'empreinte (id Drive, ou nom du fichier local). */
function baseKey(): string | null {
  const id = state.sync?.fileId ?? state.opening?.cache.fileId;
  if (id) return id;
  return state.store ? `local:${state.store.name}` : null;
}

/** Affiche (ou non) le bouton empreinte sur l'écran de déverrouillage, et le lance si possible. */
async function prepareBio(auto: boolean) {
  const key = baseKey();
  const { state: st0, mode } = key ? await quickInfo(key) : { state: "unsupported" as const, mode: "device" as QuickMode };
  let st: string = st0;
  let note = st === "expired"
    ? `Pour ta sécurité, le mot de passe maître est redemandé tous les ${QUICK_MAX_DAYS} jours. L'empreinte refonctionnera ensuite.`
    : "";
  // L'empreinte du téléphone passe par Internet (et le Bluetooth) : inutile de la proposer hors ligne
  if (st === "ready" && mode === "phone" && !(await reachable())) {
    st = "offline";
    note = "Hors ligne : l'empreinte du téléphone a besoin d'Internet. Utilise ton mot de passe maître.";
  }
  $("unlock-bio-label").textContent = mode === "phone" ? "Déverrouiller avec l'empreinte du téléphone" : "Déverrouiller avec l'empreinte";
  $("unlock-bio").querySelector("use")!.setAttribute("href", mode === "phone" ? "#i-phone" : "#i-finger");
  show($("unlock-bio"), st === "ready");
  show($("bio-or"), st === "ready");
  $("bio-note").textContent = note;
  show($("bio-note"), !!note);
  if (st === "ready") {
    // Le navigateur n'accepte la demande d'empreinte que juste après un geste de l'utilisateur.
    const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (auto && ua?.isActive) void bioUnlock(); else $("unlock-bio").focus();
  } else {
    $in("unlock-pwd").focus();
  }
}

async function bioUnlock() {
  const key = baseKey();
  if (!key) return;
  await busy($("form-unlock"), async () => {
    $("unlock-err").textContent = "";
    let hash: Uint8Array | null = null;
    try {
      hash = await quickUnlock(key);
      const vault = await Vault.openWithHash(await unlockBytes(), hash);
      await finishUnlock(vault);
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        // Le mot de passe maître a changé (sur un autre appareil) : l'empreinte n'est plus valable
        await quickDisable(key);
        $("unlock-err").textContent = "Le mot de passe maître a changé : empreinte désactivée. Saisis le nouveau mot de passe.";
        void prepareBio(false);
      } else {
        $("unlock-err").textContent = e instanceof QuickUnlockError ? e.message : errorText(e);
      }
      $in("unlock-pwd").focus();
    } finally {
      hash?.fill(0); // on efface l'empreinte de la mémoire
    }
  });
}
$("unlock-bio").onclick = () => void bioUnlock();

const unlockBytes = async () => state.lockedBytes ?? state.opening?.bytes ?? (await state.store!.read());

/** Fin commune du déverrouillage (mot de passe ou empreinte). */
async function finishUnlock(vault: Vault, withPassword = false) {
  state.vault = vault;
  const resumed = !!state.lockedBytes;
  state.lockedBytes = null;
  $in("unlock-pwd").value = "";
  $("unlock-err").textContent = "";
  if (state.opening) {
    // Base Drive tout juste ouverte : on démarre la synchro
    const { cache, status } = state.opening;
    state.opening = null;
    startSync(cache, status);
    if (status.state !== "synced") void syncNow();
  }
  openVault(resumed);
  setDirty(state.dirty);
  if (resumed && state.sync) void syncNow();
  const key = baseKey()!;
  if (withPassword) await touchFullUnlock(key);
  await refreshBioToolbar();
  if (withPassword) void offerBio(key);
}

$("form-unlock").onsubmit = (ev) => {
  ev.preventDefault();
  void busy($("form-unlock"), async () => {
    $("unlock-err").textContent = "Déchiffrement…";
    try {
      const vault = await Vault.open(await unlockBytes(), $in("unlock-pwd").value);
      await finishUnlock(vault, true);
    } catch (e) {
      $("unlock-err").textContent = errorText(e);
      $in("unlock-pwd").select();
    }
  });
};

// ---------- Empreinte : activation / désactivation ----------
const askedKey = (key: string) => `coffre.bio.asked.${key}`;

/** Propose l'empreinte une fois par base et par appareil, juste après une ouverture au mot de passe. */
async function offerBio(key: string) {
  if ((await quickInfo(key)).state !== "off") return;
  try { if (localStorage.getItem(askedKey(key))) return; localStorage.setItem(askedKey(key), "1"); } catch { return; }
  const sup = await quickSupport();
  if (sup.phone) return chooseBio(key, sup.device); // PC : téléphone ou Windows Hello
  if (await ask("Déverrouiller cette base avec ton empreinte digitale (ou ton visage) sur cet appareil, au lieu de taper le mot de passe maître ?", "Activer")) {
    await enableBio(key, "device");
  }
}

/** Sur PC : choix entre l'empreinte du téléphone et Windows Hello. */
function chooseBio(key: string, deviceAvailable: boolean) {
  show($("bio-pick-device"), deviceAvailable);
  $("bio-pick-phone").onclick = () => { closeDialog("dlg-bio"); void enableBio(key, "phone"); };
  $("bio-pick-device").onclick = () => { closeDialog("dlg-bio"); void enableBio(key, "device"); };
  openDialog("dlg-bio", "bio-pick-phone");
}

async function enableBio(key: string, mode: QuickMode) {
  if (!state.vault) return;
  let hash: Uint8Array | null = null;
  try {
    hash = await V().passwordHash();
    if (mode === "phone") {
      toast("Scanne le QR code avec ton téléphone, puis pose ton doigt");
      await enablePhone(key, hash);
    } else {
      await enableDevice(key, `Coffre – ${V().name}`, hash);
    }
    toast(`${mode === "phone" ? "Empreinte du téléphone" : "Empreinte"} activée ✓ — mot de passe maître redemandé tous les ${QUICK_MAX_DAYS} jours`);
  } catch (e) {
    toast(e instanceof QuickUnlockError ? e.message : `Activation impossible : ${(e as Error).message}`);
  } finally {
    hash?.fill(0);
  }
  await refreshBioToolbar();
}

async function refreshBioToolbar() {
  const key = baseKey();
  const st = key ? (await quickInfo(key)).state : "unsupported";
  show($("tb-bio"), st !== "unsupported" || isDesktop()); // sur PC, toujours visible pour expliquer quoi faire
  show($("bio-dot"), st === "ready" || st === "expired");
  $("tb-bio").title = st === "off" ? "Activer le déverrouillage par empreinte" : "Déverrouillage par empreinte activé — cliquer pour le désactiver";
}

$("tb-bio").onclick = async () => {
  const key = baseKey();
  if (!key || !state.vault) return;
  const { state: st } = await quickInfo(key);
  if (st === "unsupported") {
    return toast("Empreinte indisponible sur ce PC : allume le Bluetooth (pour utiliser l'empreinte du téléphone), ou mets Windows à jour (pour Windows Hello), puis recharge Coffre.");
  }
  if (st === "off") {
    const sup = await quickSupport();
    return sup.phone ? chooseBio(key, sup.device) : void enableBio(key, "device");
  }
  if (await ask("Désactiver le déverrouillage par empreinte pour cette base sur cet appareil ? Le mot de passe maître sera de nouveau demandé.", "Désactiver", true)) {
    await quickDisable(key);
    await refreshBioToolbar();
    toast("Empreinte désactivée sur cet appareil");
  }
};
$("unlock-cancel").onclick = () => void closeVault();

/** Ferme la base et revient à l'accueil (en envoyant d'abord ce qui doit l'être). */
async function closeVault() {
  if (state.vault && state.sync) await syncNow();
  if (state.dirty && !state.sync && !(await ask("Des modifications n'ont pas été enregistrées. Fermer la base quand même ?", "Fermer", true))) return;
  if (state.sync?.pending) toast("Modifications gardées sur l'appareil : elles seront envoyées à la prochaine ouverture");
  clearTimeout(state.syncTimer);
  Object.assign(state, { lockedBytes: null, store: null, vault: null, sync: null, opening: null });
  show($("tb-sync"), false);
  setDirty(false);
  $("rows").replaceChildren();
  $("tree").replaceChildren();
  goto("scr-welcome");
  void renderWelcome();
}
$("tb-open").onclick = () => void closeVault();

// ============================================================
// Synchro Google Drive
// ============================================================
function startSync(cache: CachedBase, status: SyncStatus) {
  state.sync = new DriveSync(cache, setSyncStatus);
  show($("tb-sync"));
  setSyncStatus(status);
}

function setSyncStatus(s: SyncStatus) {
  state.syncState = s.state;
  const btn = $("tb-sync");
  btn.className = `sync-btn ${s.state}`;
  btn.title = s.state === "auth" ? "Cliquer pour se reconnecter à Google" : `${s.message} — cliquer pour synchroniser`;
  const ic = { synced: "cloud-ok", syncing: "sync", pending: "cloud", offline: "cloud-off", auth: "cloud-off", error: "cloud-off" }[s.state];
  btn.querySelector("use")!.setAttribute("href", `#i-${ic}`);
  $("sync-text").textContent =
    s.state === "synced" ? (s.at ? `Synchronisé ${s.at.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "Synchronisé")
    : s.state === "syncing" ? "Synchro…"
    : s.state === "auth" ? "Se reconnecter"
    : s.state === "offline" ? "Hors ligne"
    : s.state === "pending" ? "En attente"
    : "Erreur de synchro";
  show($("dirty-dot"), state.dirty || !!state.sync?.pending);
  if (s.state === "error") toast(s.message);
}

function scheduleSync() {
  clearTimeout(state.syncTimer);
  state.syncTimer = window.setTimeout(() => void syncNow(), SYNC_DELAY_MS);
}

/** Synchronise maintenant. Les modifs locales sont soit envoyées, soit gardées sur l'appareil. */
async function syncNow(): Promise<void> {
  clearTimeout(state.syncTimer);
  if (!state.vault || !state.sync) return;
  if (!accessToken()) {
    // Jeton expiré : on garde les modifs sur l'appareil en attendant la reconnexion
    if (state.dirty) await state.sync.stash(V());
    state.dirty = false;
    setSyncStatus(await reachable()
      ? { state: "auth", message: "Reconnexion Google nécessaire" }
      : { state: "offline", message: state.sync.pending ? "Hors ligne — modifications en attente" : "Hors ligne" });
    return;
  }
  const local = state.dirty;
  state.dirty = false; // à partir d'ici, les modifs sont soit envoyées, soit gardées en attente
  const merged = await state.sync.sync(V(), local);
  setDirty(state.dirty);
  if (merged) {
    refresh();
    toast("Changements faits sur un autre appareil fusionnés ✓");
  }
}

$("tb-sync").onclick = async () => {
  if (!state.sync) return;
  if (state.syncState === "auth") {
    // Repasser par Google quitte la page : on verrouille d'abord (base gardée chiffrée sur l'appareil)
    const fileId = state.sync.fileId;
    if (!(await ask("Pour se reconnecter, Coffre va passer par la page Google puis te redemander ton mot de passe maître. Tes modifications sont gardées.", "Continuer"))) return;
    if (state.vault) await state.sync.stash(V());
    state.vault = null;
    state.dirty = false;
    signIn({ do: "resume", fileId });
    return;
  }
  await syncNow();
};

// Changements faits ailleurs : vérification régulière, au retour sur l'appli et au retour du réseau
setInterval(() => { if (document.visibilityState === "visible" && state.vault && state.sync) void syncNow(); }, PULL_EVERY_MS);
window.addEventListener("online", () => { if (state.vault && state.sync) void syncNow(); });

// ============================================================
// Coffre ouvert
// ============================================================
function openVault(resume = false) {
  if (!resume || !state.groupId) { state.groupId = V().rootId; state.entryId = null; }
  $in("search").value = "";
  goto("scr-vault");
  refresh();
  state.lastActivity = Date.now();
  void afterOpen();
}

/** Redessine tout (arbre, tableau, détail) à partir de la base. */
function refresh() {
  if (!state.vault) return;
  const groups = V().groups();
  if (!groups.some((g) => g.id === state.groupId)) state.groupId = V().rootId;
  renderTree(groups);
  renderTable();
  renderPreview();
  renderBudget();
  renderNotes();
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
        el("span", { className: "t-text" }, el("span", {}, e.title || "(sans titre)",
          e.attachments.length ? el("span", { className: "att-ind", title: `${e.attachments.length} pièce(s) jointe(s)` }, icon("clip")) : null),
          el("span", { className: "sub" }, e.user || "—")),
        query && e.groupName ? el("span", { className: "grp muted" }, `· ${e.groupId === V().rootId ? "racine" : e.groupName}`) : null)),
      el("td", {}, e.user),
      el("td", { className: "c-pwd mono" }, e.hasPassword ? "••••••" : ""),
      el("td", { className: "c-url" }, e.url),
      el("td", { className: "c-notes muted" }, e.notes.split("\n")[0]),
      el("td", { className: "c-mod muted" }, e.modified ? e.modified.toLocaleDateString("fr-FR") : ""),
      el("td", { className: "c-act" }, copyBtn(e)));
    tr.dataset.id = e.id;
    if (e.id === state.entryId) tr.classList.add("active");
    tr.onclick = () => selectEntry(e.id, true);
    // Double-clic façon KeePassXC : la cellule décide de l'action
    tr.ondblclick = (ev) => {
      const col = (ev.target as HTMLElement).closest("td")?.cellIndex ?? 0;
      if (col === 1) void copySecret(e.user, "Nom d'utilisateur");
      else if (col === 2) void copySecret(V().password(e.id), "Mot de passe");
      else if (col === 3 && e.url) void copySecret(e.url, "URL");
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

/** Bouton « copier le mot de passe » des cartes (téléphone). */
function copyBtn(e: EntryView) {
  const b = el("button", { className: "btn icon ghost", title: "Copier le mot de passe", ariaLabel: `Copier le mot de passe de ${e.title || "l'entrée"}` }, icon("key"));
  b.disabled = !e.hasPassword;
  b.onclick = (ev) => { ev.stopPropagation(); void copySecret(V().password(e.id), "Mot de passe"); };
  b.ondblclick = (ev) => ev.stopPropagation();
  return b;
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
    { label: "Copier le code 2FA", icon: "shield", disabled: !e.hasOtp, run: () => void copyOtp(id) },
    { label: "Copier l'URL", icon: "copy", disabled: !e.url, run: () => void copySecret(e.url, "URL") },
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
  for (const n of document.querySelectorAll<HTMLElement>(".pv-otp-row")) show(n, e.hasOtp);
  for (const n of document.querySelectorAll<HTMLElement>(".pv-files-row")) show(n, e.attachments.length > 0);
  $("pv-files").replaceChildren(...e.attachments.map((a) => {
    const b = el("button", { className: "chip", title: `Ouvrir (${fmtSize(a.size)})` }, icon("clip"), a.name);
    b.onclick = () => openFile(id, a.name);
    return b;
  }));
  void tickOtp();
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
    else if (b.dataset.pvCopy === "otp") void copyOtp(state.entryId);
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
$("fab-new").onclick = () => { if (state.tab === "budget") return openBudgetEditor(null); if (state.tab === "notes") return openNoteEditor(null); if (!($("tb-new") as HTMLButtonElement).disabled) openEditor(null); };
$("tb-edit").onclick = () => state.entryId && openEditor(state.entryId);
$("tb-del").onclick = () => state.entryId && void deleteEntry(state.entryId);
$("tb-cuser").onclick = () => state.entryId && void copySecret(V().get(state.entryId).user, "Nom d'utilisateur");
$("tb-cpwd").onclick = () => state.entryId && void copySecret(V().password(state.entryId), "Mot de passe");
$("tb-gen").onclick = () => openGenerator(false);
$("tb-breach").onclick = () => openBreach();
$in("search").oninput = () => { state.entryId = null; refresh(); };

// ---------- Tiroir des groupes (mobile) ----------
$("tb-groups").onclick = () => { $("tree-pane").classList.add("open"); show($("scrim")); };
function closeDrawer() { $("tree-pane").classList.remove("open"); show($("scrim"), false); }
$("scrim").onclick = closeDrawer;

// ============================================================
// Actions sur les entrées
// ============================================================
const safeUrl = (u: string) => /^https?:\/\//i.test(u.trim());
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
  Title: "e-title", UserName: "e-user", Password: "e-pwd", URL: "e-url", Notes: "e-notes", otp: "e-otp",
};
function openEditor(id: string | null) {
  hideMenu();
  state.editingId = id;
  $("entry-h").textContent = id ? "Modifier l'entrée" : "Nouvelle entrée";
  const data = id ? V().read(id) : null;
  for (const [field, inputId] of Object.entries(FORM)) $in(inputId).value = data ? data[field as keyof EntryInput] ?? "" : "";
  if (!id) $in("e-pwd").value = generate(readGenOptions()); // mot de passe fort d'office
  $in("e-pwd").type = "password";
  $in("e-otp").type = "password";
  void paintOtpHint();
  startFiles("e-files", id ?? null, id ? V().get(id).attachments : []);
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
$("form-entry").onsubmit = async (ev) => {
  ev.preventDefault();
  const data = Object.fromEntries(Object.entries(FORM).map(([f, i]) => [f, $in(i).value])) as EntryInput;
  try {
    data.otp = normalizeOtp(data.otp ?? "", data.Title);
  } catch (err) {
    if (!(err instanceof OtpError)) throw err;
    $in("e-otp").type = "text";
    $in("e-otp").focus();
    return void paintOtpHint();
  }
  const groupId = $<HTMLSelectElement>("e-group").value;
  state.entryId = V().upsert(data, state.editingId ?? undefined, groupId, await pendingFiles());
  if (!$in("search").value) state.groupId = groupId; // on suit l'entrée dans son groupe
  setDirty(true);
  closeDialog("dlg-entry");
  refresh();
};
$("dlg-entry").addEventListener("closed", () => {
  $in("e-pwd").value = ""; $in("e-otp").value = ""; state.editingId = null;
  state.files = { kept: [], removed: [], added: [] };
});

// ---------- Pièces jointes ----------
const MAX_FILE = 20 * 1024 * 1024;
const fmtSize = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} Ko` : `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} Mo`;
const IMAGE_TYPES: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp", gif: "gif", bmp: "bmp", avif: "avif" };

/** Prépare l'édition des documents d'un éditeur (fiche, abonnement ou tuile). */
function startFiles(list: string, id: string | null, kept: AttachmentInfo[]) {
  state.files = { kept, removed: [], added: [] };
  state.filesOwner = { list, id };
  renderFiles();
}

function renderFiles() {
  const f = state.files, owner = state.filesOwner;
  const item = (name: string, size: number, onRemove: () => void, canOpen: boolean) => {
    const rm = el("button", { type: "button", className: "btn icon ghost", title: `Retirer ${name}` }, icon("x"));
    rm.onclick = () => { onRemove(); renderFiles(); };
    const label = canOpen
      ? el("button", { type: "button", className: "att-name link", title: "Ouvrir" }, name)
      : el("span", { className: "att-name" }, name);
    if (canOpen) label.onclick = () => openFile(owner.id!, name);
    return el("li", {}, icon("clip"), label, el("span", { className: "muted small" }, fmtSize(size)), rm);
  };
  $(owner.list).replaceChildren(
    ...f.kept.filter((a) => !f.removed.includes(a.name)).map((a) => item(a.name, a.size, () => f.removed.push(a.name), !!owner.id)),
    ...f.added.map((a, i) => item(a.name, a.bytes.length, () => f.added.splice(i, 1), false)));
}

/** Documents prêts à enregistrer avec l'élément. */
async function pendingFiles(): Promise<FileChanges> {
  const add = await Promise.all(state.files.added.map((f) => V().prepareFile(f.name, f.bytes)));
  return { add, remove: state.files.removed };
}

/** Petites pastilles cliquables pour les documents d'une tuile. */
function fileChips(id: string, files: AttachmentInfo[]): HTMLElement | null {
  if (!files.length) return null;
  return el("div", { className: "att-chips small-chips" }, ...files.map((a) => {
    const b = el("button", { className: "chip", title: `Ouvrir (${fmtSize(a.size)})` }, icon("clip"), a.name);
    b.onclick = (ev) => { ev.stopPropagation(); openFile(id, a.name); };
    return b;
  }));
}

/** Photos de téléphone : réduites à 2400 px en JPEG si ça les allège (lisible, base plus légère). */
async function shrink(file: File): Promise<{ name: string; bytes: Uint8Array }> {
  const original = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  if (!/^image\/(jpeg|png|webp|heic|heif|avif)$/.test(file.type) || file.size < 600 * 1024) return original;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return original;
    return { name: file.name.replace(/\.[^.]+$/, "") + ".jpg", bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch { return original; }
}

for (const input of document.querySelectorAll<HTMLInputElement>(".att-input")) input.onchange = async () => {
  const files = [...(input.files ?? [])];
  input.value = "";
  const tooBig: string[] = [];
  for (const file of files) {
    const f = await shrink(file);
    if (f.bytes.length > MAX_FILE) { tooBig.push(file.name); continue; }
    state.files.added.push(f);
  }
  renderFiles();
  if (tooBig.length) toast(`Trop lourd (20 Mo maximum) : ${tooBig.join(", ")}`);
};

function openFile(id: string, name: string) {
  state.viewing = { id, name };
  $("file-h").textContent = name;
  const img = $<HTMLImageElement>("file-img");
  const type = IMAGE_TYPES[name.split(".").pop()!.toLowerCase()];
  show(img.parentElement!, !!type);
  show($("file-noview"), !type);
  if (type) {
    const bytes = V().attachment(id, name);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    img.src = `data:image/${type};base64,${btoa(bin)}`;
    img.alt = name;
  }
  openDialog("dlg-file", "file-dl");
}
$("file-dl").onclick = () => {
  const v = state.viewing;
  if (!v || !state.vault) return;
  const url = URL.createObjectURL(new Blob([V().attachment(v.id, v.name) as BlobPart]));
  const a = Object.assign(document.createElement("a"), { href: url, download: v.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};
$("dlg-file").addEventListener("closed", () => { $<HTMLImageElement>("file-img").removeAttribute("src"); state.viewing = null; });


// ---------- Double authentification (TOTP) ----------
async function copyOtp(id: string) {
  const uri = V().otp(id);
  if (!uri) return toast("Pas de code de double authentification pour cette entrée");
  try {
    const { code, remaining } = await totpCode(parseOtp(uri));
    await copySecret(code, `Code 2FA (encore ${remaining} s)`);
  } catch { toast("Code de double authentification illisible : modifie l'entrée pour le corriger"); }
}

/** Met à jour le code affiché dans le détail ; appelé chaque seconde. */
async function tickOtp() {
  const id = state.entryId;
  if (!state.vault || !id || document.hidden) return;
  let e;
  try { e = V().get(id); } catch { return; }
  if (!e.hasOtp) return;
  try {
    const otp = parseOtp(V().otp(id));
    const { code, remaining } = await totpCode(otp);
    if (state.entryId !== id) return;
    $("pv-otp").textContent = formatCode(code);
    $("pv-otp-bar").style.width = `${(remaining / otp.period) * 100}%`;
    $("pv-otp-left").classList.toggle("soon", remaining <= 5);
    $("pv-otp-left").title = `Change dans ${remaining} s`;
  } catch {
    $("pv-otp").textContent = "code illisible";
  }
}
setInterval(() => void tickOtp(), 1000);

/** Sous le champ de l'éditeur : code actuel si la clé est bonne, sinon l'erreur. */
async function paintOtpHint() {
  const v = $in("e-otp").value.trim();
  const hint = $("e-otp-txt");
  hint.classList.remove("ok", "bad");
  if (!v) { hint.textContent = "Facultatif. Quand un site affiche un QR code de double authentification, scanne-le ici."; return; }
  try {
    const otp = parseOtp(v);
    const { code } = await totpCode(otp);
    if ($in("e-otp").value.trim() !== v) return;
    const who = [otp.issuer, otp.account].filter(Boolean).join(" · ");
    hint.textContent = `✓ Code actuel : ${formatCode(code)}${who ? ` (${who})` : ""}. Tape-le sur le site pour terminer l'activation.`;
    hint.classList.add("ok");
  } catch (err) {
    hint.textContent = err instanceof OtpError ? err.message : "Clé illisible";
    hint.classList.add("bad");
  }
}
$in("e-otp").oninput = () => void paintOtpHint();

let stopCamera: (() => void) | null = null;
function useQr(text: string) {
  try {
    parseOtp(text);
  } catch (err) {
    $("qr-status").textContent = err instanceof OtpError ? err.message : "QR code illisible";
    $("qr-status").className = "small br-status bad";
    return false;
  }
  $in("e-otp").value = text.trim();
  closeDialog("dlg-qr");
  void paintOtpHint();
  toast("QR code lu");
  return true;
}
async function startCamera() {
  const video = $<HTMLVideoElement>("qr-video");
  if (!cameraAvailable()) { show(video.parentElement!, false); return; }
  show(video.parentElement!);
  $("qr-status").textContent = "Vise le QR code avec la caméra…";
  try {
    stopCamera = await scanCamera(video, (text) => { stopCamera = null; if (!useQr(text)) void startCamera(); });
    if ($("dlg-qr").classList.contains("hidden")) stopCamera?.();
  } catch {
    show(video.parentElement!, false);
    $("qr-status").textContent = "Caméra indisponible : choisis plutôt une image du QR code.";
  }
}
$("e-otp-scan").onclick = () => {
  $("qr-status").className = "small br-status";
  $("qr-status").textContent = "";
  openDialog("dlg-qr");
  void startCamera();
};
$("dlg-qr").addEventListener("closed", () => { stopCamera?.(); stopCamera = null; });
async function qrFromImage(file: Blob) {
  $("qr-status").className = "small br-status";
  $("qr-status").textContent = "Lecture de l'image…";
  try {
    const text = await decodeImage(file);
    if (text) useQr(text);
    else { $("qr-status").textContent = "Aucun QR code trouvé dans cette image."; $("qr-status").className = "small br-status bad"; }
  } catch { $("qr-status").textContent = "Image illisible."; $("qr-status").className = "small br-status bad"; }
}
$in("qr-file").onchange = () => { const f = $in("qr-file").files?.[0]; $in("qr-file").value = ""; if (f) void qrFromImage(f); };
document.addEventListener("paste", (ev) => {
  if ($("dlg-qr").classList.contains("hidden")) return;
  const item = [...(ev.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
  const f = item?.getAsFile();
  if (f) { ev.preventDefault(); void qrFromImage(f); }
});

// ---------- Vérification des fuites (à la demande uniquement) ----------
function openBreach() {
  $("br-status").textContent = "";
  $("br-status").className = "br-status";
  $("br-list").replaceChildren();
  show($("br-meter"), false);
  show($("br-intro"));
  $("br-run").lastChild!.textContent = "Lancer la vérification";
  openDialog("dlg-breach", "br-run");
}

$("br-run").onclick = () => void busy($("dlg-breach"), async () => {
  if (!state.vault) return;
  const entries = V().entries(); // toute la base, sans la corbeille
  const status = $("br-status"), list = $("br-list"), bar = $("br-bar");
  list.replaceChildren();
  status.className = "br-status";
  if (!entries.some((e) => e.hasPassword)) { status.textContent = "Aucun mot de passe à vérifier pour l'instant."; return; }
  show($("br-meter"));
  bar.className = "solide";
  bar.style.width = "0%";
  status.textContent = "Vérification en cours…";
  try {
    const r = await checkPasswords(
      entries.map((e) => ({ id: e.id, password: V().password(e.id) })),
      (done, total) => { bar.style.width = `${total ? Math.round((done / total) * 100) : 100}%`; },
    );
    if (!state.vault) return;
    show($("br-intro"), false);
    $("br-run").lastChild!.textContent = "Relancer";
    if (!r.hits.size) {
      status.className = "br-status ok";
      status.textContent = `✓ Aucun de tes ${r.checked} mots de passe n'apparaît dans les fuites connues.`;
      return;
    }
    status.className = "br-status bad";
    status.textContent = `${r.hits.size} mot${r.hits.size > 1 ? "s" : ""} de passe sur ${r.checked} ${r.hits.size > 1 ? "apparaissent" : "apparaît"} dans des fuites connues : change-les.`;
    const fmt = new Intl.NumberFormat("fr-FR");
    for (const [id, count] of [...r.hits.entries()].sort((a, b) => b[1] - a[1])) {
      const e = V().get(id);
      const change = el("button", { className: "btn small primary" }, "Changer");
      change.onclick = () => {
        closeDialog("dlg-breach");
        selectEntry(id, false);
        openEditor(id);
        openGenerator(true); // nouveau mot de passe proposé tout de suite
      };
      list.append(el("li", { className: "leak" }, icon("alert"),
        el("span", { className: "b-txt" },
          el("b", {}, e.title || "(sans titre)"),
          el("span", { className: "b-count" }, `${e.user ? e.user + " · " : ""}vu ${fmt.format(count)} fois dans des fuites`)),
        change));
    }
  } catch (e) {
    status.className = "br-status bad";
    status.textContent = e instanceof BreachOffline
      ? "Pas de connexion Internet : la vérification a besoin du réseau."
      : (e as Error).message;
  } finally {
    show($("br-meter"), false);
  }
});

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
  if (!state.vault) return;
  if (state.sync) {
    await syncNow();
    if (state.syncState === "synced") toast("Synchronisé avec Google Drive ✓");
    else if (state.syncState !== "error") toast("Modifications gardées sur l'appareil : envoi dès que possible");
    return;
  }
  if (!state.store) return;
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
  for (const id of ["dlg-entry", "dlg-gen", "dlg-ask", "dlg-qr", "dlg-breach", "dlg-file", "dlg-budget", "dlg-note"]) if (!$(id).classList.contains("hidden")) closeDialog(id);
  clearTimeout(state.syncTimer);
  state.lockedBytes = await V().save();
  // Base Drive : les modifs pas encore envoyées sont gardées (chiffrées) sur l'appareil
  if (state.sync && state.dirty) { await state.sync.stashBytes(state.lockedBytes); state.dirty = false; }
  state.vault = null;
  $("rows").replaceChildren();
  $("tree").replaceChildren();
  closeDrawer();
  const unsaved = state.dirty || state.sync?.pending ? " Tes modifications non envoyées sont conservées (chiffrées)." : "";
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
    if (state.vault && state.sync) void syncNow(); // récupère ce qui a changé ailleurs
  } else if (state.vault && state.sync && state.dirty) {
    void state.sync.stash(V()).then(() => { state.dirty = false; }); // l'appli passe en arrière-plan : on met à l'abri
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
  if (state.tab !== "pwd") {
    if (ctrl && k === "n") act(() => (state.tab === "budget" ? openBudgetEditor(null) : openNoteEditor(null)));
    return;
  }
  if (ctrl && k === "f") return act(() => { $in("search").focus(); $in("search").select(); });
  if (ctrl && k === "n") return act(() => openEditor(null));
  if (ctrl && k === "g") return act(() => openGenerator(false));
  if (!id) {
    if (!typing && (e.key === "ArrowDown" || e.key === "ArrowUp") && state.rows.length) act(() => selectEntry(state.rows[0].id, false));
    return;
  }
  if (ctrl && k === "b") return act(() => void copySecret(V().get(id).user, "Nom d'utilisateur"));
  if (ctrl && k === "c" && !typing && !getSelection()?.toString()) return act(() => void copySecret(V().password(id), "Mot de passe"));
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
// Démarrage : retour de Google ?
// ============================================================
{
  takeTileLink(); // ouvert depuis un rappel : la tuile s'affichera une fois la base déverrouillée
  const back = consumeRedirect();
  void renderWelcome();
  if (back && "error" in back) {
    welcomeError(back.error);
    if (back.error.includes("annulée")) rememberAccount(null); // mauvais compte ? on reproposera le choix
  } else if (back) {
    // Mémorise le compte utilisé : Google ne demandera plus de le choisir
    void accountEmail().then((email) => { if (email) { rememberAccount(email); void renderWelcome(); } });
    const i = back.intent;
    if (i.do === "open" || i.do === "resume") void openDrive(i.fileId);
    else if (i.do === "pick") void showPick();
    else if (i.do === "create") openNewDialog("drive");
    else if (i.do === "import") toast("Connecté à Google ✓ — clique à nouveau sur « Importer » pour choisir le fichier");
  }
}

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

// ============================================================
// Onglet Abonnements & crédits
// ============================================================
const KIND_LABEL: Record<BudgetKind, string> = { abonnement: "Abonnements", credit: "Crédits", autre: "Autres dépenses" };
const DATE_FR = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
const DATE_FR_Y = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric" });
const MONTH_FR = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });

function setTab(tab: Tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll<HTMLElement>("#tabs .tab")) {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  }
  $("scr-vault").classList.toggle("mode-other", tab !== "pwd");
  show($("budget"), tab === "budget");
  show($("notes"), tab === "notes");
  $("fab-new").setAttribute("aria-label", tab === "budget" ? "Nouvel abonnement" : tab === "notes" ? "Nouvelle tuile" : "Nouvelle entrée");
  if (tab !== "pwd") $("preview").classList.remove("open");
  renderBudget();
  renderNotes();
}
for (const b of document.querySelectorAll<HTMLElement>("#tabs .tab")) b.onclick = () => setTab(b.dataset.tab as Tab);

function budgetCard(b: BudgetItem, today: Date): HTMLElement {
  const over = isOver(b, today);
  const due = nextDue(b, today);
  const per = b.freq === "annuel" ? "/ an" : "/ mois";
  const lines: string[] = [];
  if (over) lines.push(`Terminé (dernière échéance : ${MONTH_FR.format(new Date(b.end + "-01"))})`);
  else if (due) {
    const days = Math.round((due.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
    const when = days === 0 ? "aujourd'hui" : days === 1 ? "demain" : `le ${(due.getFullYear() === today.getFullYear() ? DATE_FR : DATE_FR_Y).format(due)}`;
    lines.push(`Prochain prélèvement ${when}${days > 1 && days <= 7 ? ` (dans ${days} jours)` : ""}`);
  }
  if (b.freq === "annuel") lines.push(`soit ${euros(monthly(b))} par mois`);
  const rest = remaining(b, today);
  if (rest && !over) lines.push(`Reste ${euros(rest.total)} (${rest.count} échéance${rest.count > 1 ? "s" : ""}, jusqu'en ${MONTH_FR.format(new Date(b.end + "-01"))})`);
  const card = el("div", { tabIndex: 0, role: "button", className: `b-card${over ? " over" : ""}${due && !over && (due.getTime() - today.getTime()) < 3 * 86_400_000 ? " soon" : ""}` },
    el("div", { className: "b-top" }, el("span", { className: "b-name" }, b.name), el("span", { className: "b-amount" }, euros(b.amount), el("small", {}, ` ${per}`))),
    ...lines.map((l) => el("div", { className: "b-line" }, l)),
    b.notes ? el("div", { className: "b-line muted" }, b.notes.split("\n")[0]) : null,
    fileChips(b.id, b.attachments));
  card.onclick = () => openBudgetEditor(b);
  card.onkeydown = (ev) => { if (ev.key === "Enter") openBudgetEditor(b); };
  return card;
}

function renderBudget() {
  if (!state.vault || state.tab !== "budget") return;
  const today = new Date();
  const items = V().budgetItems();
  const total = totalMonthly(items, today);
  $("b-total").textContent = euros(total);
  $("b-year").textContent = items.length ? `soit ${euros(total * 12)} par an` : "";
  show($("b-empty"), items.length === 0);
  const sections = (Object.keys(KIND_LABEL) as BudgetKind[]).map((kind) => {
    const list = items.filter((b) => b.kind === kind)
      .sort((a, b) => Number(isOver(a, today)) - Number(isOver(b, today)) || monthly(b) - monthly(a) || a.name.localeCompare(b.name, "fr"));
    if (!list.length) return null;
    const sub = totalMonthly(list, today);
    return el("section", { className: "b-section" },
      el("h3", {}, KIND_LABEL[kind], el("span", { className: "b-sub" }, `${euros(sub)} / mois`)),
      el("div", { className: "b-grid" }, ...list.map((b) => budgetCard(b, today))));
  });
  $("b-sections").replaceChildren(...sections.filter((x): x is HTMLElement => !!x));
}

function syncCreditFields() { for (const n of document.querySelectorAll<HTMLElement>("#form-budget .credit-only")) show(n, $<HTMLSelectElement>("b-kind").value === "credit"); }
$("b-kind").onchange = syncCreditFields;

function openBudgetEditor(b: BudgetItem | null) {
  state.budgetId = b?.id ?? null;
  $("bud-h").textContent = b ? "Modifier" : "Nouvel abonnement";
  $in("b-name").value = b?.name ?? "";
  $<HTMLSelectElement>("b-kind").value = b?.kind ?? "abonnement";
  $in("b-amount").value = b ? String(b.amount).replace(".", ",") : "";
  $<HTMLSelectElement>("b-freq").value = b?.freq ?? "mensuel";
  $in("b-next").value = b?.next ?? "";
  $in("b-end").value = b?.end ?? "";
  $<HTMLTextAreaElement>("b-notes").value = b?.notes ?? "";
  show($("b-del"), !!b);
  syncCreditFields();
  startFiles("b-files", b?.id ?? null, b?.attachments ?? []);
  openDialog("dlg-budget", "b-name");
}
$("b-add").onclick = () => openBudgetEditor(null);

$("form-budget").onsubmit = async (ev) => {
  ev.preventDefault();
  const amount = Number($in("b-amount").value.replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(amount) || amount < 0) { toast("Montant invalide : par exemple 12,99"); $in("b-amount").focus(); return; }
  V().saveBudgetItem({
    name: $in("b-name").value,
    kind: $<HTMLSelectElement>("b-kind").value as BudgetKind,
    amount,
    freq: $<HTMLSelectElement>("b-freq").value as BudgetFreq,
    next: $in("b-next").value,
    end: $in("b-end").value,
    notes: $<HTMLTextAreaElement>("b-notes").value,
  }, state.budgetId ?? undefined, await pendingFiles());
  setDirty(true);
  closeDialog("dlg-budget");
  renderBudget();
};
$("b-del").onclick = async () => {
  const id = state.budgetId;
  if (!id) return;
  const name = $in("b-name").value || "cet élément";
  if (!(await ask(`Supprimer « ${name} » ? Il ira dans la corbeille.`, "Supprimer", true))) return;
  V().removeBudgetItem(id);
  setDirty(true);
  closeDialog("dlg-budget");
  refresh();
};
$("dlg-budget").addEventListener("closed", () => { state.budgetId = null; });

// ============================================================
// Onglet Notes : tuiles (notes, définitions, tâches) et rappels
// ============================================================
const NOTE_KIND: Record<NoteKind, string> = { note: "Note", definition: "Définition", tache: "Tâche" };
const tileLink = (id: string) => `${redirectUri()}#tuile=${encodeURIComponent(id)}`;

const pad2 = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const HOUR = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short" });
function fmtWhen(d: Date): string {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  const h = HOUR.format(d).replace(":", " h ");
  return diff === 0 ? `aujourd'hui à ${h}` : diff === 1 ? `demain à ${h}` : `${DAY.format(d)} à ${h}`;
}

function noteCard(n: NoteItem): HTMLElement {
  const now = Date.now();
  const at = n.remindAt ? new Date(n.remindAt) : null;
  let remind: HTMLElement | null = null;
  if (at) {
    const past = at.getTime() <= now;
    const placed = n.eventId && n.eventAt === n.remindAt;
    remind = el("div", { className: `n-remind${past ? " past" : placed ? "" : " todo"}` }, icon("bell"),
      past ? `Rappel passé (${fmtWhen(at)})` : placed ? fmtWhen(at) : `${fmtWhen(at)} · pas encore programmé`);
  }
  const card = el("div", { className: `n-card k-${n.kind}${n.done ? " done" : ""}`, tabIndex: 0, role: "button" },
    el("div", { className: "n-top" }, el("span", { className: "n-kind" }, NOTE_KIND[n.kind])),
    el("div", { className: "n-title" }, n.title),
    n.text ? el("div", { className: "n-text" }, n.text) : null,
    fileChips(n.id, n.attachments),
    remind);
  if (n.kind === "tache") {
    const box = el("button", { className: `n-check${n.done ? " on" : ""}`, title: n.done ? "Marquer à faire" : "Marquer comme faite" }, icon("check"));
    box.setAttribute("aria-pressed", String(n.done));
    box.onclick = (ev) => {
      ev.stopPropagation();
      V().setNoteDone(n.id, !n.done);
      setDirty(true);
      renderNotes();
    };
    card.querySelector(".n-top")!.prepend(box);
  }
  card.onclick = () => openNoteEditor(n.id);
  card.onkeydown = (ev) => { if (ev.key === "Enter") openNoteEditor(n.id); };
  return card;
}

function renderNotes() {
  if (!state.vault || state.tab !== "notes") return;
  const f = state.noteFilter;
  const all = V().notes();
  const list = all.filter((n) => f === "all" || n.kind === f)
    .sort((a, b) => Number(a.done) - Number(b.done)
      || (b.modified?.getTime() ?? 0) - (a.modified?.getTime() ?? 0));
  for (const c of document.querySelectorAll<HTMLElement>("#n-filters .chip")) c.classList.toggle("on", c.dataset.f === f);
  show($("n-empty"), all.length === 0);
  $("n-grid").replaceChildren(...list.map(noteCard));
  if (all.length && !list.length) $("n-grid").replaceChildren(el("p", { className: "muted" }, "Aucune tuile dans ce filtre."));
}
for (const c of document.querySelectorAll<HTMLElement>("#n-filters .chip")) c.onclick = () => { state.noteFilter = c.dataset.f!; renderNotes(); };

function syncTaskField() { show(document.querySelector<HTMLElement>("#form-note .task-only")!, $<HTMLSelectElement>("n-kind").value === "tache"); }
$("n-kind").onchange = syncTaskField;

function openNoteEditor(id: string | null) {
  const n = id ? V().notes().find((x) => x.id === id) ?? null : null;
  state.noteId = n?.id ?? null;
  $("note-h").textContent = n ? NOTE_KIND[n.kind] : "Nouvelle tuile";
  $in("n-title").value = n?.title ?? "";
  $<HTMLSelectElement>("n-kind").value = n?.kind ?? "note";
  $in("n-done").checked = !!n?.done;
  $<HTMLTextAreaElement>("n-text").value = n?.text ?? "";
  $in("n-remind").value = n?.remindAt ?? "";
  $in("n-remind").min = toLocalInput(new Date());
  show($("n-del"), !!n);
  syncTaskField();
  startFiles("n-files", n?.id ?? null, n?.attachments ?? []);
  openDialog("dlg-note", n ? "n-text" : "n-title");
}
$("n-add").onclick = () => openNoteEditor(null);

for (const q of document.querySelectorAll<HTMLElement>("#n-quick .chip")) q.onclick = () => {
  const d = new Date();
  if (q.dataset.q === "none") { $in("n-remind").value = ""; return; }
  if (q.dataset.q === "tonight") { d.setHours(19, 0, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); }
  if (q.dataset.q === "tomorrow") { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
  if (q.dataset.q === "week") { d.setDate(d.getDate() + 7); d.setHours(9, 0, 0, 0); }
  $in("n-remind").value = toLocalInput(d);
};

$("form-note").onsubmit = async (ev) => {
  ev.preventDefault();
  const remindAt = $in("n-remind").value;
  const before = state.noteId ? V().notes().find((x) => x.id === state.noteId) : null;
  if (remindAt && remindAt !== before?.remindAt && new Date(remindAt).getTime() <= Date.now() + 30_000) {
    toast("Choisis une heure à venir pour le rappel");
    $in("n-remind").focus();
    return;
  }
  const id = V().saveNote({
    title: $in("n-title").value,
    kind: $<HTMLSelectElement>("n-kind").value as NoteKind,
    text: $<HTMLTextAreaElement>("n-text").value,
    done: $in("n-done").checked,
    remindAt,
  }, state.noteId ?? undefined, await pendingFiles());
  setDirty(true);
  closeDialog("dlg-note");
  renderNotes();
  void syncReminder(id, true);
};

$("n-del").onclick = async () => {
  const id = state.noteId;
  if (!id) return;
  const n = V().notes().find((x) => x.id === id);
  if (!(await ask(`Supprimer « ${n?.title || "cette tuile"} » ? Elle ira dans la corbeille${n?.eventId ? ", et son rappel sera annulé" : ""}.`, "Supprimer", true))) return;
  if (n?.eventId && V().calendarId && tokenHasCalendar()) {
    try { await deleteReminder(V().calendarId, n.eventId); } catch { toast("Rappel non annulé dans l'agenda : supprime-le à la main dans Google Agenda"); }
  }
  V().removeNote(id);
  setDirty(true);
  closeDialog("dlg-note");
  refresh();
};
$("dlg-note").addEventListener("closed", () => { state.noteId = null; });

/**
 * Met l'agenda « Coffre » en accord avec la tuile : crée, déplace ou annule l'événement.
 * interactive = false : n'ouvre pas la page Google (après un retour de Google, par exemple).
 */
async function syncReminder(id: string, interactive: boolean): Promise<void> {
  const n = V().notes().find((x) => x.id === id);
  if (!n || n.eventAt === n.remindAt) return; // déjà en place (ou aucun rappel)
  const future = !!n.remindAt && new Date(n.remindAt).getTime() > Date.now();
  if (!future && !n.eventId) return; // rappel passé jamais programmé : rien à faire
  if (!tokenHasCalendar()) {
    if (interactive) await askCalendarAccess(id);
    else { toast("Rappel enregistré, mais pas programmé : autorisation Google Agenda manquante"); renderNotes(); }
    return;
  }
  try {
    let cal = V().calendarId;
    if (n.eventId && cal) await deleteReminder(cal, n.eventId);
    let eventId = "";
    if (future) {
      cal = await ensureCalendar(cal);
      if (cal !== V().calendarId) V().calendarId = cal;
      eventId = await createReminder(cal, n.title, new Date(n.remindAt), tileLink(id));
    }
    V().setNoteEvent(id, eventId, future ? n.remindAt : "");
    setDirty(true);
    renderNotes();
    toast(future ? `Rappel programmé ${fmtWhen(new Date(n.remindAt))} ✓` : "Rappel annulé ✓");
  } catch (e) {
    renderNotes();
    if (e instanceof CalendarAuth) {
      if (interactive) await askCalendarAccess(id);
      else toast("Rappel non programmé : connexion Google à refaire");
    } else if (e instanceof CalendarOffline) toast("Pas de connexion : rappel pas encore programmé. Valide à nouveau la tuile une fois en ligne.");
    else toast(`Rappel non programmé : ${(e as Error).message}`);
  }
}

/** Passage (unique) par Google pour autoriser l'agenda « Coffre », puis reprise automatique. */
async function askCalendarAccess(id: string) {
  const sync = state.sync;
  if (!sync) { toast("Les rappels ont besoin d'une base enregistrée dans Google Drive"); renderNotes(); return; }
  const msg = calendarGranted()
    ? "Ta connexion Google a expiré. Coffre passe par Google, te redemande ton empreinte ou ton mot de passe, puis programme le rappel."
    : "Pour t'envoyer des rappels, Google va te demander une seule fois d'autoriser Coffre à créer son propre agenda « Coffre ». Coffre ne voit pas tes autres agendas. Ensuite, Coffre te redemande ton empreinte ou ton mot de passe, et programme le rappel.";
  if (!(await ask(msg, "Continuer"))) { toast("Tuile enregistrée, rappel pas encore programmé"); renderNotes(); return; }
  sessionStorage.setItem(PENDING_REMIND, id);
  await sync.stash(V());
  state.vault = null;
  state.dirty = false;
  signIn({ do: "resume", fileId: sync.fileId }, undefined, true);
}

/** Après chaque ouverture de base : rappel en attente, ou tuile demandée par un lien. */
async function afterOpen() {
  const rem = sessionStorage.getItem(PENDING_REMIND);
  if (rem) {
    sessionStorage.removeItem(PENDING_REMIND);
    setTab("notes");
    await syncReminder(rem, false);
  }
  const tile = sessionStorage.getItem(PENDING_TILE);
  if (tile) {
    sessionStorage.removeItem(PENDING_TILE);
    if (V().notes().some((n) => n.id === tile)) { setTab("notes"); openNoteEditor(tile); }
    else toast("Cette tuile n'est pas dans la base ouverte");
  }
}

/** Lien « …/coffre/#tuile=… » reçu dans un rappel. */
function takeTileLink(): boolean {
  if (!location.hash.startsWith("#tuile=")) return false;
  sessionStorage.setItem(PENDING_TILE, decodeURIComponent(location.hash.slice(7)));
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}
window.addEventListener("hashchange", () => { if (takeTileLink() && state.vault) void afterOpen(); });
