/**
 * cache.ts — copie locale CHIFFRÉE de la base, pour le hors ligne.
 *
 * On ne garde que le fichier .kdbx tel quel (illisible sans le mot de passe
 * maître), comme le fait Keepass2Android. Jamais de mot de passe ni de jeton.
 */
export interface CachedBase {
  fileId: string;
  name: string;
  bytes: ArrayBuffer;   // dernière version connue (fusionnée), chiffrée
  baseMd5: string;      // empreinte de la version Drive sur laquelle on est basé
  pending: boolean;     // vrai = des modifications locales attendent d'être envoyées
  updatedAt: number;
}

const DB = "coffre", STORE = "bases";
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "fileId" });
      if (!db.objectStoreNames.contains("quick")) db.createObjectStore("quick", { keyPath: "key" }); // v2 : empreinte digitale
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
export function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export async function getCached(fileId: string): Promise<CachedBase | undefined> {
  try { return await tx("readonly", (s) => s.get(fileId) as IDBRequest<CachedBase | undefined>); }
  catch { return undefined; } // stockage indisponible (navigation privée…) : on fait sans
}
export async function putCached(c: CachedBase): Promise<void> {
  try { await tx("readwrite", (s) => s.put({ ...c, updatedAt: Date.now() })); } catch { /* idem */ }
}
export async function dropCached(fileId: string): Promise<void> {
  try { await tx("readwrite", (s) => s.delete(fileId)); } catch { /* idem */ }
}

// ---------- Bases récentes (juste l'id et le nom : rien de sensible) ----------
export interface Recent { fileId: string; name: string }
const RECENT_KEY = "coffre.recent";
export function recents(): Recent[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { return []; }
}
export function remember(r: Recent) {
  const list = [r, ...recents().filter((x) => x.fileId !== r.fileId)].slice(0, 5);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* idem */ }
}
export function forget(fileId: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recents().filter((x) => x.fileId !== fileId))); } catch { /* idem */ }
}
