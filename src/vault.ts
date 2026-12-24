/**
 * vault.ts — tout ce qui touche à la base KeePass.
 *
 * Le format, la crypto (AES/ChaCha20, HMAC) et la fusion viennent de kdbxweb,
 * la bibliothèque de KeeWeb. On n'écrit AUCUNE crypto nous-mêmes.
 * Argon2 (la dérivation de la clé depuis le mot de passe maître) vient de
 * hash-wasm, en WebAssembly.
 */
import * as kdbxweb from "kdbxweb";
import { argon2d, argon2id } from "hash-wasm";

// ---------- Branchement d'Argon2 dans kdbxweb (une seule fois) ----------
kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const fn = type === kdbxweb.CryptoEngine.Argon2TypeArgon2id ? argon2id : argon2d;
    const out = await fn({
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      parallelism,
      iterations,
      memorySize: memory, // en Kio
      hashLength: length,
      outputType: "binary",
    });
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  },
);

/** Réglages Argon2id des nouvelles bases. */
export const ARGON2 = { memoryKiB: 64 * 1024, iterations: 4, parallelism: 2 };

/** « otp » : lien otpauth:// de double authentification, même champ que KeePassXC. */
export type Field = "Title" | "UserName" | "Password" | "URL" | "Notes" | "otp";
export const FIELDS: Field[] = ["Title", "UserName", "Password", "URL", "Notes", "otp"];
export type EntryInput = Record<Exclude<Field, "otp">, string> & { otp?: string };

/** Vue simple d'une entrée, pour l'interface. Le mot de passe n'y figure jamais. */
export interface EntryView {
  id: string;
  title: string;
  user: string;
  url: string;
  notes: string;
  groupId: string;
  groupName: string;
  hasPassword: boolean;
  hasOtp: boolean;
  attachments: AttachmentInfo[];
  created: Date | undefined;
  modified: Date | undefined;
  historyCount: number;
}

/** Pièce jointe : nom et taille (le contenu n'est lu qu'à la demande). */
export interface AttachmentInfo { name: string; size: number }

/** Modifications de pièces jointes appliquées avec l'entrée (préparées par prepareFile). */
export interface FileChanges { add?: { name: string; binary: kdbxweb.KdbxBinaryWithHash }[]; remove?: string[] }

type StoredBinary = kdbxweb.KdbxBinary | kdbxweb.KdbxBinaryWithHash;
const binValue = (b: StoredBinary): kdbxweb.KdbxBinary =>
  b instanceof kdbxweb.ProtectedValue || b instanceof ArrayBuffer ? b : b.value;
const binBytes = (b: StoredBinary): Uint8Array => {
  const v = binValue(b);
  return v instanceof kdbxweb.ProtectedValue ? v.getBinary() : new Uint8Array(v);
};
const binSize = (b: StoredBinary): number => binValue(b).byteLength;
const attachmentsOf = (e: kdbxweb.KdbxEntry): AttachmentInfo[] =>
  [...e.binaries].map(([name, b]) => ({ name, size: binSize(b) })).sort((a, b) => a.name.localeCompare(b.name, "fr"));

/** Abonnement, crédit ou autre dépense récurrente (onglet « Abonnements »). */
export type BudgetKind = "abonnement" | "credit" | "autre";
export type BudgetFreq = "mensuel" | "annuel";
export interface BudgetInput {
  name: string;
  kind: BudgetKind;
  amount: number;        // en euros, par échéance
  freq: BudgetFreq;
  next: string;          // prochain prélèvement AAAA-MM-JJ, ou ""
  end: string;           // dernière échéance d'un crédit AAAA-MM, ou ""
  notes: string;
}
export interface BudgetItem extends BudgetInput { id: string; modified: Date | undefined; attachments: AttachmentInfo[] }
const BUDGET_MARK = "coffre.budget";

/** Tuile de l'onglet « Notes » : note libre, définition ou tâche, avec rappel éventuel. */
export type NoteKind = "note" | "definition" | "tache";
export interface NoteInput { title: string; kind: NoteKind; text: string; done: boolean; remindAt: string }
export interface NoteItem extends NoteInput {
  id: string;
  /** Événement Google Agenda en place, et l'heure pour laquelle il a été créé. */
  eventId: string;
  eventAt: string;
  modified: Date | undefined;
  attachments: AttachmentInfo[];
}
const NOTES_MARK = "coffre.notes";
const CAL_KEY = "coffre.calendar";

/** Vue d'un groupe, à plat dans l'ordre de l'arbre (depth = niveau d'indentation). */
export interface GroupView {
  id: string;
  name: string;
  depth: number;
  parentId: string | null;
  isRoot: boolean;
  isBin: boolean;
  inBin: boolean;      // le groupe est dans la corbeille (ou est la corbeille)
  entryCount: number;  // entrées directement dans ce groupe
  hasChildren: boolean;
}

export class WrongPasswordError extends Error {
  constructor() { super("Mot de passe incorrect"); }
}

const credentials = (password: string) =>
  new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(password));

const field = (entry: kdbxweb.KdbxEntry, key: string): string => {
  const v = entry.fields.get(key);
  return v == null ? "" : v instanceof kdbxweb.ProtectedValue ? v.getText() : String(v);
};
const text = (entry: kdbxweb.KdbxEntry, key: Field | "TOTP Seed"): string => {
  const v = entry.fields.get(key);
  if (v == null) return "";
  return v instanceof kdbxweb.ProtectedValue ? v.getText() : String(v);
};

/**
 * Une base ouverte. Le contenu déchiffré n'existe que dans cet objet :
 * pour verrouiller, on le rechiffre (save) et on oublie l'objet.
 */
export class Vault {
  private constructor(private db: kdbxweb.Kdbx) {}

  static create(name: string, password: string): Vault {
    const db = kdbxweb.Kdbx.create(credentials(password), name);
    db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
    // Les réglages par défaut de kdbxweb (1 Mio, 2 passes) sont trop faibles :
    // plus Argon2 coûte cher, plus deviner le mot de passe maître par force brute est lent.
    // ~0,3 s sur PC, ~1 s sur téléphone, proche de KeePassXC.
    const p = db.header.kdfParameters!;
    const T = kdbxweb.VarDictionary.ValueType;
    p.set("M", T.UInt64, kdbxweb.Int64.from(ARGON2.memoryKiB * 1024)); // en octets dans le fichier
    p.set("I", T.UInt64, kdbxweb.Int64.from(ARGON2.iterations));
    p.set("P", T.UInt32, ARGON2.parallelism);
    db.createRecycleBin();
    return new Vault(db);
  }

  static async open(bytes: ArrayBuffer, password: string): Promise<Vault> {
    try {
      return new Vault(await kdbxweb.Kdbx.load(bytes, credentials(password)));
    } catch (e) {
      if (e instanceof kdbxweb.KdbxError && e.code === kdbxweb.Consts.ErrorCodes.InvalidKey) {
        throw new WrongPasswordError();
      }
      throw e;
    }
  }

  /**
   * Ouvre une base avec l'empreinte (SHA-256) du mot de passe maître au lieu du mot de passe.
   * Utilisé par le déverrouillage par empreinte digitale : le mot de passe lui-même n'est jamais stocké.
   */
  static async openWithHash(bytes: ArrayBuffer, hash: Uint8Array): Promise<Vault> {
    const c = new kdbxweb.Credentials(null);
    await c.ready;
    c.passwordHash = kdbxweb.ProtectedValue.fromBinary(hash.slice().buffer);
    try {
      return new Vault(await kdbxweb.Kdbx.load(bytes, c));
    } catch (e) {
      if (e instanceof kdbxweb.KdbxError && e.code === kdbxweb.Consts.ErrorCodes.InvalidKey) throw new WrongPasswordError();
      throw e;
    }
  }

  /** Empreinte SHA-256 du mot de passe maître (copie : à effacer après usage). */
  async passwordHash(): Promise<Uint8Array> {
    await this.db.credentials.ready;
    const h = this.db.credentials.passwordHash;
    if (!h) throw new Error("Base sans mot de passe");
    return h.getBinary();
  }

  get name(): string { return this.db.meta.name || "Base"; }

  /** Réglages Argon2 lus dans le fichier. */
  get kdf(): { memoryKiB: number; iterations: number; parallelism: number } {
    const p = this.db.header.kdfParameters!;
    const n = (k: string) => Number((p.get(k) as kdbxweb.Int64 | number).valueOf());
    return { memoryKiB: n("M") / 1024, iterations: n("I"), parallelism: n("P") };
  }

  /** Chiffre la base et renvoie le fichier .kdbx complet. */
  save(): Promise<ArrayBuffer> { return this.db.save(); }

  /**
   * Fusionne une autre version de la même base (ex. modifiée sur le téléphone).
   * Chaque entrée garde sa version la plus récente.
   */
  async mergeFrom(bytes: ArrayBuffer, password: string): Promise<void> {
    const remote = await Vault.open(bytes, password);
    this.db.merge(remote.db);
  }

  /**
   * Fusionne une autre version de la base avec les identifiants déjà en mémoire
   * (pas besoin de redemander le mot de passe pendant la synchro).
   * Échoue avec WrongPasswordError si le mot de passe maître a changé ailleurs.
   */
  async mergeBytes(bytes: ArrayBuffer): Promise<void> {
    let remote: kdbxweb.Kdbx;
    try {
      remote = await kdbxweb.Kdbx.load(bytes, this.db.credentials);
    } catch (e) {
      if (e instanceof kdbxweb.KdbxError && e.code === kdbxweb.Consts.ErrorCodes.InvalidKey) throw new WrongPasswordError();
      throw e;
    }
    this.db.merge(remote);
  }

  // ======================= Groupes =======================
  get rootId(): string { return this.db.getDefaultGroup().uuid.id; }
  get binId(): string | null {
    const id = this.db.meta.recycleBinUuid?.id;
    return id && this.db.getGroup(id) ? id : null;
  }

  private group(id: string): kdbxweb.KdbxGroup {
    const g = this.db.getGroup(id);
    if (!g) throw new Error("Groupe introuvable");
    return g;
  }

  /** Vrai si le groupe est la corbeille ou se trouve dedans. */
  private inBin(g: kdbxweb.KdbxGroup | undefined): boolean {
    const bin = this.binId;
    for (let cur = g; cur; cur = cur.parentGroup) if (bin && cur.uuid.id === bin) return true;
    return false;
  }

  // ======================= Abonnements =======================
  // Rangés dans un groupe « Abonnements » repéré par une donnée cachée (customData) :
  // chiffrés et synchronisés comme le reste, mais absents de la liste des mots de passe.
  // KeePassXC les montre comme des entrées ordinaires avec des champs supplémentaires.

  private isBudget(g: kdbxweb.KdbxGroup): boolean { return g.customData?.get(BUDGET_MARK)?.value === "1"; }
  private isNotes(g: kdbxweb.KdbxGroup): boolean { return g.customData?.get(NOTES_MARK)?.value === "1"; }
  /** Groupes réservés aux onglets Abonnements et Notes : absents de la liste des mots de passe. */
  private isHidden(g: kdbxweb.KdbxGroup): boolean { return this.isBudget(g) || this.isNotes(g); }
  private markedGroup(mark: string, name: string): kdbxweb.KdbxGroup {
    const found = this.db.getDefaultGroup().groups.find((g) => g.customData?.get(mark)?.value === "1");
    if (found) return found;
    const g = this.db.createGroup(this.db.getDefaultGroup(), name);
    g.customData = new Map([[mark, { value: "1", lastModified: new Date() }]]);
    return g;
  }

  // ======================= Notes =======================
  private notesGroups(): kdbxweb.KdbxGroup[] { return this.db.getDefaultGroup().groups.filter((g) => this.isNotes(g)); }

  notes(): NoteItem[] {
    return this.notesGroups().flatMap((g) => g.entries).map((e) => ({
      id: e.uuid.id,
      title: text(e, "Title"),
      kind: (["note", "definition", "tache"].includes(field(e, "Type")) ? field(e, "Type") : "note") as NoteKind,
      text: text(e, "Notes"),
      done: field(e, "Fait") === "1",
      remindAt: field(e, "Rappel"),
      eventId: field(e, "RappelEvenement"),
      eventAt: field(e, "RappelProgramme"),
      modified: e.times.lastModTime,
      attachments: attachmentsOf(e),
    })).sort((a, b) => (b.modified?.getTime() ?? 0) - (a.modified?.getTime() ?? 0));
  }

  saveNote(d: NoteInput, id?: string, files: FileChanges = {}): string {
    const values: [string, string][] = [
      ["Title", d.title.trim() || "Sans titre"], ["Type", d.kind], ["Notes", d.text],
      ["Fait", d.kind === "tache" && d.done ? "1" : ""], ["Rappel", d.remindAt],
    ];
    let e: kdbxweb.KdbxEntry;
    if (id) {
      e = this.find(id);
      if (values.some(([k, v]) => field(e, k) !== v) || files.add?.length || files.remove?.length) e.pushHistory();
    } else e = this.db.createEntry(this.markedGroup(NOTES_MARK, "Notes"));
    for (const [k, v] of values) e.fields.set(k, v);
    this.applyFiles(e, files);
    e.times.update();
    return e.uuid.id;
  }

  setNoteDone(id: string, done: boolean): void {
    const e = this.find(id);
    e.fields.set("Fait", done ? "1" : "");
    e.times.update();
  }

  /** Note l'événement d'agenda en place (ou son absence) pour cette tuile. */
  setNoteEvent(id: string, eventId: string, eventAt: string): void {
    const e = this.find(id);
    e.fields.set("RappelEvenement", eventId);
    e.fields.set("RappelProgramme", eventAt);
    e.times.update();
  }

  removeNote(id: string): void { this.db.remove(this.find(id)); }

  /** Identifiant de l'agenda « Coffre », partagé entre appareils par la base. */
  get calendarId(): string { return this.notesGroups()[0]?.customData?.get(CAL_KEY)?.value ?? ""; }
  set calendarId(v: string) {
    const g = this.markedGroup(NOTES_MARK, "Notes");
    g.customData ??= new Map();
    g.customData.set(CAL_KEY, { value: v, lastModified: new Date() });
    g.times.update();
  }
  private budgetGroups(): kdbxweb.KdbxGroup[] {
    return this.db.getDefaultGroup().groups.filter((g) => this.isBudget(g));
  }
  private budgetGroup(): kdbxweb.KdbxGroup {
    const found = this.budgetGroups()[0];
    if (found) return found;
    const g = this.db.createGroup(this.db.getDefaultGroup(), "Abonnements");
    g.customData = new Map([[BUDGET_MARK, { value: "1", lastModified: new Date() }]]);
    return g;
  }

  budgetItems(): BudgetItem[] {
    // plusieurs groupes possibles si deux appareils l'ont créé avant de se synchroniser
    return this.budgetGroups().flatMap((g) => g.entries).map((e) => ({
      id: e.uuid.id,
      name: text(e, "Title"),
      kind: (["abonnement", "credit", "autre"].includes(field(e, "Type")) ? field(e, "Type") : "abonnement") as BudgetKind,
      amount: Number(field(e, "Montant").replace(",", ".")) || 0,
      freq: field(e, "Fréquence") === "annuel" ? "annuel" : "mensuel",
      next: /^\d{4}-\d{2}-\d{2}$/.test(field(e, "Échéance")) ? field(e, "Échéance") : "",
      end: /^\d{4}-\d{2}$/.test(field(e, "Fin")) ? field(e, "Fin") : "",
      notes: text(e, "Notes"),
      modified: e.times.lastModTime,
      attachments: attachmentsOf(e),
    }));
  }

  saveBudgetItem(d: BudgetInput, id?: string, files: FileChanges = {}): string {
    const values: [string, string][] = [
      ["Title", d.name.trim() || "Sans nom"], ["Type", d.kind], ["Montant", (Math.round(d.amount * 100) / 100).toFixed(2)],
      ["Fréquence", d.freq], ["Échéance", d.next], ["Fin", d.kind === "credit" ? d.end : ""], ["Notes", d.notes],
    ];
    let e: kdbxweb.KdbxEntry;
    if (id) {
      e = this.find(id);
      if (values.some(([k, v]) => field(e, k) !== v) || files.add?.length || files.remove?.length) e.pushHistory();
    } else {
      e = this.db.createEntry(this.budgetGroup());
    }
    for (const [k, v] of values) e.fields.set(k, v);
    this.applyFiles(e, files);
    e.times.update();
    return e.uuid.id;
  }

  removeBudgetItem(id: string): void { this.db.remove(this.find(id)); }

  /** Arbre des groupes, aplati dans l'ordre d'affichage. La corbeille est toujours en dernier. */
  groups(): GroupView[] {
    const out: GroupView[] = [];
    const bin = this.binId;
    const visit = (g: kdbxweb.KdbxGroup, depth: number, parentId: string | null, inBin: boolean) => {
      if (this.isHidden(g)) return; // les onglets Abonnements et Notes ont leur propre affichage
      const isBin = g.uuid.id === bin;
      out.push({
        id: g.uuid.id, name: g.name ?? "", depth, parentId,
        isRoot: depth === 0, isBin, inBin: inBin || isBin,
        entryCount: g.entries.length, hasChildren: g.groups.length > 0,
      });
      const kids = [...g.groups].sort((a, b) =>
        a.uuid.id === bin ? 1 : b.uuid.id === bin ? -1 : 0); // corbeille en bas
      for (const sg of kids) visit(sg, depth + 1, g.uuid.id, inBin || isBin);
    };
    visit(this.db.getDefaultGroup(), 0, null, false);
    return out;
  }

  createGroup(parentId: string, name: string): string {
    const g = this.db.createGroup(this.group(parentId), name.trim() || "Nouveau groupe");
    return g.uuid.id;
  }

  renameGroup(id: string, name: string): void {
    const g = this.group(id);
    g.name = name.trim() || g.name;
    g.times.update();
  }

  /**
   * Supprime un groupe : il part à la corbeille avec son contenu,
   * ou disparaît pour de bon s'il y est déjà. Renvoie "bin" ou "deleted".
   */
  removeGroup(id: string): "bin" | "deleted" {
    if (id === this.rootId || id === this.binId) throw new Error("Ce groupe ne peut pas être supprimé");
    const g = this.group(id);
    if (this.inBin(g)) { this.db.move(g, null); return "deleted"; }
    this.db.remove(g);
    return "bin";
  }

  /** Vide la corbeille définitivement. */
  emptyBin(): number {
    const bin = this.binId ? this.group(this.binId) : null;
    if (!bin) return 0;
    let n = 0;
    for (const e of [...bin.entries]) { this.db.move(e, null); n++; }
    for (const g of [...bin.groups]) { this.db.move(g, null); n++; }
    return n;
  }

  // ======================= Entrées =======================
  private *walk(from: kdbxweb.KdbxGroup, includeBin: boolean): Generator<kdbxweb.KdbxEntry> {
    if (!includeBin && (from.uuid.id === this.binId || this.isHidden(from))) return;
    yield* from.entries;
    for (const sg of from.groups) yield* this.walk(sg, includeBin);
  }

  private find(id: string): kdbxweb.KdbxEntry {
    for (const e of this.walk(this.db.getDefaultGroup(), true)) if (e.uuid.id === id) return e;
    throw new Error("Entrée introuvable");
  }

  private view(e: kdbxweb.KdbxEntry): EntryView {
    const g = e.parentGroup!;
    return {
      id: e.uuid.id,
      title: text(e, "Title"),
      user: text(e, "UserName"),
      url: text(e, "URL"),
      notes: text(e, "Notes"),
      groupId: g.uuid.id,
      groupName: g.name ?? "",
      hasPassword: text(e, "Password") !== "",
      hasOtp: this.otpOf(e) !== "",
      attachments: attachmentsOf(e),
      created: e.times.creationTime,
      modified: e.times.lastModTime,
      historyCount: e.history.length,
    };
  }

  /**
   * Entrées à afficher.
   * - avec une recherche : toute la base sauf la corbeille (comme KeePassXC) ;
   * - sinon : les entrées directement dans le groupe choisi.
   */
  entries(opts: { groupId?: string; query?: string } = {}): EntryView[] {
    const q = (opts.query ?? "").trim().toLowerCase();
    let list: kdbxweb.KdbxEntry[];
    if (q) {
      list = [...this.walk(this.db.getDefaultGroup(), false)].filter((e) =>
        (["Title", "UserName", "URL", "Notes"] as Field[]).some((f) => text(e, f).toLowerCase().includes(q)));
    } else if (opts.groupId) {
      list = [...this.group(opts.groupId).entries];
    } else {
      list = [...this.walk(this.db.getDefaultGroup(), false)];
    }
    return list.map((e) => this.view(e));
  }

  get(id: string): EntryView { return this.view(this.find(id)); }

  /** Le mot de passe n'est déchiffré qu'à la demande. */
  password(id: string): string { return text(this.find(id), "Password"); }

  /** Lien de double authentification, déchiffré à la demande. */
  otp(id: string): string { return this.otpOf(this.find(id)); }

  /** Champ « otp », ou ancien format KeePassXC (« TOTP Seed », clé seule). */
  private otpOf(e: kdbxweb.KdbxEntry): string { return text(e, "otp") || text(e, "TOTP Seed"); }

  read(id: string): EntryInput {
    const e = this.find(id);
    const data = Object.fromEntries(FIELDS.map((f) => [f, text(e, f)])) as EntryInput;
    data.otp = this.otpOf(e);
    return data;
  }

  isInBin(id: string): boolean { return this.inBin(this.find(id).parentGroup); }

  /** Crée (id absent) ou modifie une entrée, éventuellement en la déplaçant. Renvoie son id. */
  upsert(data: EntryInput, id?: string, groupId?: string, files: FileChanges = {}): string {
    const add = files.add ?? [], remove = files.remove ?? [];
    let e: kdbxweb.KdbxEntry;
    if (id) {
      e = this.find(id);
      const changed = FIELDS.some((f) => (f === "otp" ? this.otpOf(e) : text(e, f)) !== (f === "Title" || f === "URL" || f === "otp" ? (data[f] ?? "").trim() : data[f]));
      if (changed || add.length || remove.length) e.pushHistory(); // l'ancienne version reste dans l'historique, comme dans KeePass
    } else {
      e = this.db.createEntry(this.group(groupId ?? this.rootId));
    }
    e.fields.set("Title", data.Title.trim());
    e.fields.set("UserName", data.UserName);
    e.fields.set("Password", kdbxweb.ProtectedValue.fromString(data.Password)); // protégé en mémoire
    e.fields.set("URL", data.URL.trim());
    e.fields.set("Notes", data.Notes);
    const otp = (data.otp ?? "").trim();
    if (otp && otp !== this.otpOf(e)) e.fields.set("otp", kdbxweb.ProtectedValue.fromString(otp));
    else if (!otp) { e.fields.delete("otp"); e.fields.delete("TOTP Seed"); e.fields.delete("TOTP Settings"); }
    this.applyFiles(e, files);
    e.times.update();
    if (id && groupId && e.parentGroup?.uuid.id !== groupId) this.db.move(e, this.group(groupId));
    return e.uuid.id;
  }

  /** Copie d'une entrée dans le même groupe, titre suffixé « - Copie ». */
  duplicate(id: string): string {
    const src = this.read(id);
    const copy = this.upsert({ ...src, Title: `${src.Title} - Copie` }, undefined, this.find(id).parentGroup!.uuid.id);
    const from = this.find(id), to = this.find(copy);
    for (const [name, b] of from.binaries) to.binaries.set(name, b); // même contenu, partagé dans le fichier
    return copy;
  }

  /** Chiffre un fichier dans la base ; à passer ensuite à upsert (files.add). */
  async prepareFile(name: string, bytes: Uint8Array): Promise<{ name: string; binary: kdbxweb.KdbxBinaryWithHash }> {
    const binary = await this.db.createBinary(kdbxweb.ProtectedValue.fromBinary(bytes.slice().buffer));
    return { name: name.trim() || "fichier", binary };
  }

  /** Contenu d'une pièce jointe, déchiffré à la demande. */
  attachment(id: string, name: string): Uint8Array {
    const b = this.find(id).binaries.get(name);
    if (!b) throw new Error("Pièce jointe introuvable");
    return binBytes(b);
  }

  private applyFiles(e: kdbxweb.KdbxEntry, files: FileChanges): void {
    for (const name of files.remove ?? []) e.binaries.delete(name);
    for (const f of files.add ?? []) e.binaries.set(this.freeName(e, f.name), f.binary);
  }

  /** « scan.jpg » déjà pris → « scan (2).jpg ». */
  private freeName(e: kdbxweb.KdbxEntry, name: string): string {
    if (!e.binaries.has(name)) return name;
    const dot = name.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let i = 2; ; i++) if (!e.binaries.has(`${base} (${i})${ext}`)) return `${base} (${i})${ext}`;
  }

  move(id: string, groupId: string): void { this.db.move(this.find(id), this.group(groupId)); }

  /** Corbeille, ou suppression définitive si l'entrée y est déjà. */
  remove(id: string): "bin" | "deleted" {
    const e = this.find(id);
    if (this.inBin(e.parentGroup)) { this.db.move(e, null); return "deleted"; }
    this.db.remove(e);
    return "bin";
  }
}
