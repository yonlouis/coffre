/**
 * sync.ts — synchronisation d'une base avec Google Drive.
 *
 * Principe (le même que Keepass2Android) :
 *   1. on regarde l'empreinte (md5) du fichier dans Drive ;
 *   2. si elle a changé depuis notre dernière synchro, on télécharge et on FUSIONNE
 *      (chaque entrée garde sa version la plus récente, l'autre part dans l'historique) ;
 *   3. si on a des modifications locales, on envoie le résultat.
 * Sans réseau, la base chiffrée est gardée sur l'appareil avec un drapeau « en attente »,
 * et la synchro reprend toute seule au retour de la connexion.
 *
 * Limite connue : si deux appareils envoient dans la même seconde, le dernier gagne
 * (l'autre version reste récupérable dans l'historique des versions de Google Drive).
 */
import * as drive from "./drive";
import { AuthRequired, Offline, DriveError } from "./drive";
import { getCached, putCached, remember, type CachedBase } from "./cache";
import { WrongPasswordError, type Vault } from "./vault";

export type SyncState = "synced" | "syncing" | "pending" | "offline" | "auth" | "error";
export interface SyncStatus { state: SyncState; message: string; at?: Date }

const fmt = (d: Date) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

/** Récupère les octets à déchiffrer pour ouvrir une base Drive (réseau ou copie locale). */
export async function loadForOpen(fileId: string): Promise<{ bytes: ArrayBuffer; cache: CachedBase; status: SyncStatus }> {
  const cached = await getCached(fileId);
  // Des modifs locales pas encore envoyées : on part d'elles, la synchro fusionnera ensuite.
  if (cached?.pending) {
    return { bytes: cached.bytes, cache: cached, status: { state: "pending", message: "Modifications locales en attente d'envoi" } };
  }
  try {
    const m = await drive.meta(fileId);
    let bytes: ArrayBuffer;
    if (cached && cached.baseMd5 === m.md5Checksum) {
      bytes = cached.bytes; // rien n'a changé dans Drive : pas besoin de retélécharger
    } else {
      bytes = await drive.download(fileId);
    }
    const cache: CachedBase = { fileId, name: m.name, bytes, baseMd5: m.md5Checksum, pending: false, updatedAt: Date.now() };
    await putCached(cache);
    remember({ fileId, name: m.name });
    return { bytes, cache, status: { state: "synced", message: `Synchronisé à ${fmt(new Date())}`, at: new Date() } };
  } catch (e) {
    if (cached && (e instanceof Offline || e instanceof AuthRequired)) {
      const when = new Date(cached.updatedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
      return {
        bytes: cached.bytes, cache: cached,
        status: e instanceof Offline
          ? { state: "offline", message: `Hors ligne — copie locale du ${when}` }
          : { state: "auth", message: `Reconnexion Google nécessaire — copie locale du ${when}` },
      };
    }
    throw e;
  }
}

export class DriveSync {
  private running: Promise<boolean> | null = null;
  private again = false;

  constructor(
    private cache: CachedBase,
    private onStatus: (s: SyncStatus) => void,
  ) {}

  get fileId() { return this.cache.fileId; }
  get name() { return this.cache.name; }
  get pending() { return this.cache.pending; }

  /** Garde la base (chiffrée) sur l'appareil, marquée « à envoyer ». Utilisé hors ligne et au verrouillage. */
  async stash(vault: Vault): Promise<void> {
    this.cache = { ...this.cache, bytes: await vault.save(), pending: true };
    await putCached(this.cache);
  }
  async stashBytes(bytes: ArrayBuffer): Promise<void> {
    this.cache = { ...this.cache, bytes, pending: true };
    await putCached(this.cache);
  }

  /**
   * Synchronise. `localChanges` = il y a des modifs pas encore envoyées.
   * Renvoie vrai si des changements venus d'ailleurs ont été fusionnés (l'interface doit se redessiner).
   * Les appels simultanés sont regroupés : une seule synchro à la fois.
   */
  sync(vault: Vault, localChanges: boolean): Promise<boolean> {
    if (this.running) {
      this.again ||= localChanges;
      return this.running;
    }
    this.running = this.run(vault, localChanges).finally(() => {
      this.running = null;
      if (this.again) { this.again = false; void this.sync(vault, true); }
    });
    return this.running;
  }

  private async run(vault: Vault, localChanges: boolean): Promise<boolean> {
    const push = localChanges || this.cache.pending;
    this.onStatus({ state: "syncing", message: "Synchronisation…" });
    let merged = false;
    try {
      const m = await drive.meta(this.fileId);
      if (m.md5Checksum !== this.cache.baseMd5) {
        const remote = await drive.download(this.fileId);
        await vault.mergeBytes(remote);
        merged = true;
        if (!push) {
          // Rien à envoyer : on adopte simplement la version de Drive.
          this.cache = { ...this.cache, name: m.name, bytes: remote, baseMd5: m.md5Checksum, pending: false };
          await putCached(this.cache);
        }
      }
      if (push) {
        const bytes = await vault.save();
        const res = await drive.upload(this.fileId, bytes);
        this.cache = { ...this.cache, bytes, baseMd5: res.md5Checksum, pending: false };
        await putCached(this.cache);
      }
      const now = new Date();
      this.onStatus({ state: "synced", message: `Synchronisé à ${fmt(now)}`, at: now });
    } catch (e) {
      if (push || merged) await this.stash(vault); // rien n'est perdu : la copie locale attend
      if (e instanceof Offline) this.onStatus({ state: "offline", message: push ? "Hors ligne — modifications en attente" : "Hors ligne" });
      else if (e instanceof AuthRequired) this.onStatus({ state: "auth", message: "Reconnexion Google nécessaire" });
      else if (e instanceof WrongPasswordError) {
        this.onStatus({ state: "error", message: "Le mot de passe maître a été changé sur un autre appareil : ferme et rouvre la base." });
      } else this.onStatus({ state: "error", message: e instanceof DriveError ? e.message : `Erreur de synchro : ${(e as Error).message}` });
    }
    return merged;
  }
}

/** Crée une nouvelle base directement dans Drive. */
export async function createInDrive(name: string, bytes: ArrayBuffer): Promise<CachedBase> {
  const f = await drive.create(name, bytes);
  const cache: CachedBase = { fileId: f.id, name: f.name, bytes, baseMd5: f.md5Checksum, pending: false, updatedAt: Date.now() };
  await putCached(cache);
  remember({ fileId: f.id, name: f.name });
  return cache;
}
