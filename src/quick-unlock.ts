/**
 * quick-unlock.ts — déverrouillage par empreinte digitale (ou visage, ou code du téléphone).
 *
 * Fonctionnement :
 *  - À l'activation, on crée une passkey propre à Coffre sur l'appareil.
 *    L'extension WebAuthn « PRF » permet d'en tirer un secret de 32 octets,
 *    toujours le même pour cette passkey, mais disponible SEULEMENT après
 *    vérification biométrique par le système.
 *  - Ce secret, passé dans HKDF, donne une clé AES-GCM qui chiffre l'empreinte
 *    SHA-256 du mot de passe maître. Seul ce chiffré est gardé sur l'appareil.
 *  - Au déverrouillage : doigt → secret PRF → clé → empreinte → ouverture de la base.
 *
 * Ce qui n'est JAMAIS stocké : le mot de passe maître, le secret PRF, la clé AES.
 * Garde-fou : le mot de passe complet est redemandé tous les QUICK_MAX_DAYS jours.
 */
import { tx } from "./cache";

export const QUICK_MAX_DAYS = 14;
const INFO = new TextEncoder().encode("coffre/quick-unlock/v1");

interface QuickRecord {
  key: string;          // identifie la base (id Drive, ou « local:nom »)
  credId: ArrayBuffer;  // identifiant de la passkey
  salt: ArrayBuffer;    // entrée PRF (aléatoire, propre à cette base)
  iv: ArrayBuffer;
  data: ArrayBuffer;    // empreinte du mot de passe, chiffrée (AES-GCM)
  lastFull: number;     // dernière ouverture avec le mot de passe complet
  created: number;
}

export type QuickState = "unsupported" | "off" | "ready" | "expired";

export class QuickUnlockError extends Error {}

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

const getRec = (key: string) =>
  tx("readonly", (s) => s.get(key) as IDBRequest<QuickRecord | undefined>, "quick").catch(() => undefined);
const putRec = (r: QuickRecord) => tx("readwrite", (s) => s.put(r), "quick");
export const disable = (key: string) => tx("readwrite", (s) => s.delete(key), "quick").catch(() => undefined);

/** L'appareil a-t-il un capteur (empreinte, visage, code) utilisable par le navigateur ? */
export async function deviceSupported(): Promise<boolean> {
  if (!window.PublicKeyCredential || !isSecureContext) return false;
  try {
    if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
    // Chrome récent sait dire à l'avance si PRF est géré
    const caps = await (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
      .getClientCapabilities?.();
    if (caps && caps["extension:prf"] === false) return false;
    return true;
  } catch {
    return false;
  }
}

export async function state(key: string): Promise<QuickState> {
  if (!(await deviceSupported())) return "unsupported";
  const r = await getRec(key);
  if (!r) return "off";
  return Date.now() - r.lastFull > QUICK_MAX_DAYS * 86_400_000 ? "expired" : "ready";
}

/** Clé AES dérivée du secret PRF (HKDF-SHA256). */
async function aesKey(prf: ArrayBuffer, salt: ArrayBuffer): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: INFO },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

/** Demande le doigt et renvoie le secret PRF de la passkey. */
async function prfSecret(credId: ArrayBuffer, salt: ArrayBuffer): Promise<ArrayBuffer> {
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: rand(32), // pas de serveur : le défi ne sert qu'à satisfaire l'API
        rpId: location.hostname,
        allowCredentials: [{ type: "public-key", id: credId }],
        userVerification: "required",
        timeout: 60_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    const name = (e as DOMException).name;
    throw new QuickUnlockError(name === "NotAllowedError" ? "Empreinte annulée." : `Empreinte indisponible : ${(e as Error).message}`);
  }
  const out = (cred?.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf?.results?.first;
  if (!out) throw new QuickUnlockError("Ce gestionnaire de passkeys ne permet pas le déverrouillage par empreinte (PRF non pris en charge).");
  return out instanceof ArrayBuffer ? out : (out as ArrayBufferView).buffer.slice(0) as ArrayBuffer;
}

/**
 * Active l'empreinte pour une base : crée la passkey, puis chiffre l'empreinte du mot de passe.
 * `label` apparaît dans le gestionnaire de passkeys du téléphone (ex. « Coffre – Mes mots de passe »).
 */
export async function enable(key: string, label: string, hash: Uint8Array): Promise<void> {
  const salt = rand(32);
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: "Coffre", id: location.hostname },
        user: { id: rand(16), name: label, displayName: label },
        challenge: rand(32),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
        timeout: 60_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    const name = (e as DOMException).name;
    throw new QuickUnlockError(name === "NotAllowedError" ? "Activation annulée." : `Activation impossible : ${(e as Error).message}`);
  }
  if (!cred) throw new QuickUnlockError("Activation annulée.");
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };
  if (ext.prf?.enabled === false || !ext.prf) {
    throw new QuickUnlockError(
      "Ton gestionnaire de passkeys ne gère pas cette fonction. Sur Android, choisis « Gestionnaire de mots de passe Google » " +
      "(Paramètres → Mots de passe et comptes) ; sur Windows, mets Windows à jour.");
  }
  // Certains appareils donnent le secret dès la création ; sinon on le demande (2e contact du doigt).
  const first = ext.prf.results?.first;
  const prf = first
    ? (first instanceof ArrayBuffer ? first : (first as ArrayBufferView).buffer.slice(0) as ArrayBuffer)
    : await prfSecret(cred.rawId, salt.buffer);

  const iv = rand(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(prf, salt.buffer), new Uint8Array(hash));
  await putRec({ key, credId: cred.rawId, salt: salt.buffer, iv: iv.buffer, data, lastFull: Date.now(), created: Date.now() });
}

/** Doigt → empreinte du mot de passe maître (à passer à Vault.openWithHash puis effacer). */
export async function unlock(key: string): Promise<Uint8Array> {
  const r = await getRec(key);
  if (!r) throw new QuickUnlockError("Empreinte non activée pour cette base.");
  const prf = await prfSecret(r.credId, r.salt);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: r.iv }, await aesKey(prf, r.salt), r.data));
  } catch {
    await disable(key);
    throw new QuickUnlockError("Déverrouillage par empreinte invalide : il a été désactivé. Utilise ton mot de passe maître.");
  }
}

/** À appeler après chaque ouverture avec le mot de passe complet (relance le délai de 14 jours). */
export async function touchFullUnlock(key: string): Promise<void> {
  const r = await getRec(key);
  if (r) await putRec({ ...r, lastFull: Date.now() });
}
