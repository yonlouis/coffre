/**
 * quick-unlock.ts — déverrouillage par empreinte digitale (ou visage, ou code du téléphone).
 *
 * Deux modes :
 *  - « device » : le capteur de l'appareil lui-même (téléphone, ou Windows Hello sur PC) ;
 *  - « phone »  : sur PC, l'empreinte se pose sur le TÉLÉPHONE. Chrome affiche un QR code
 *    (la 1re fois) ou une notification sur le téléphone, qui communique avec le PC
 *    par Bluetooth + Internet (transport WebAuthn « hybride »). On réutilise la passkey
 *    créée sur le téléphone quand l'empreinte y a été activée.
 *
 * Fonctionnement commun :
 *  - L'extension WebAuthn « PRF » tire de la passkey un secret de 32 octets, toujours le même
 *    pour une passkey et un « sel » donnés, mais disponible SEULEMENT après vérification
 *    biométrique par le système.
 *  - Ce secret, passé dans HKDF, donne une clé AES-GCM qui chiffre l'empreinte SHA-256
 *    du mot de passe maître. Seul ce chiffré est gardé, sur l'appareil qui l'a créé.
 *  - Au déverrouillage : doigt → secret PRF → clé → empreinte → ouverture de la base.
 *
 * Ce qui n'est JAMAIS stocké : le mot de passe maître, le secret PRF, la clé AES.
 * Garde-fou : le mot de passe complet est redemandé tous les QUICK_MAX_DAYS jours.
 */
import { tx } from "./cache";

export const QUICK_MAX_DAYS = 14;
const INFO = new TextEncoder().encode("coffre/quick-unlock/v1");

export type QuickMode = "device" | "phone";

interface QuickRecord {
  key: string;          // identifie la base (id Drive, ou « local:nom »)
  mode?: QuickMode;     // absent = « device » (enregistrements de la v3.0)
  credId: ArrayBuffer;  // identifiant de la passkey
  salt: ArrayBuffer;    // entrée PRF (aléatoire, propre à cette base et cet appareil)
  iv: ArrayBuffer;
  data: ArrayBuffer;    // empreinte du mot de passe, chiffrée (AES-GCM)
  lastFull: number;     // dernière ouverture avec le mot de passe complet
  created: number;
}

export type QuickState = "unsupported" | "off" | "ready" | "expired";
export interface QuickInfo { state: QuickState; mode: QuickMode }

export class QuickUnlockError extends Error {}

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const toBuf = (b: BufferSource): ArrayBuffer =>
  b instanceof ArrayBuffer ? b : ((b as ArrayBufferView).buffer.slice(0) as ArrayBuffer);

const getRec = (key: string) =>
  tx("readonly", (s) => s.get(key) as IDBRequest<QuickRecord | undefined>, "quick").catch(() => undefined);
const putRec = (r: QuickRecord) => tx("readwrite", (s) => s.put(r), "quick");
export const disable = (key: string) => tx("readwrite", (s) => s.delete(key), "quick").catch(() => undefined);

type Caps = Record<string, boolean>;
async function clientCaps(): Promise<Caps | undefined> {
  try {
    return await (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Caps> }).getClientCapabilities?.();
  } catch { return undefined; }
}

/** Ordinateur (et non téléphone/tablette) : seul cas où le mode « téléphone » a du sens. */
export const isDesktop = () =>
  !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && matchMedia("(pointer:fine)").matches;

/** Ce que cet appareil sait faire. */
export async function support(): Promise<{ device: boolean; phone: boolean }> {
  if (!window.PublicKeyCredential || !isSecureContext) return { device: false, phone: false };
  const caps = await clientCaps();
  if (caps && caps["extension:prf"] === false) return { device: false, phone: false };
  let device = false;
  try { device = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { /* non */ }
  // hybridTransport faux = pas de Bluetooth utilisable sur ce PC (ou navigateur sans ce mode)
  const phone = isDesktop() && caps?.hybridTransport !== false;
  return { device, phone };
}

export async function info(key: string): Promise<QuickInfo> {
  const r = await getRec(key);
  const mode: QuickMode = r?.mode ?? "device";
  const sup = await support();
  if (!sup.device && !sup.phone) return { state: "unsupported", mode };
  if (!r) return { state: "off", mode };
  if (!sup[mode]) return { state: "unsupported", mode };
  return { state: Date.now() - r.lastFull > QUICK_MAX_DAYS * 86_400_000 ? "expired" : "ready", mode };
}

/** Clé AES dérivée du secret PRF (HKDF-SHA256). */
async function aesKey(prf: ArrayBuffer, salt: ArrayBuffer): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: INFO },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

const cancelled = (e: unknown, what: string) => {
  const name = (e as DOMException).name;
  return new QuickUnlockError(
    name === "NotAllowedError" ? `${what} annulée (ou délai dépassé).`
    : name === "InvalidStateError" ? "Cette passkey existe déjà sur cet appareil."
    : `${what} impossible : ${(e as Error).message}`);
};

/**
 * Demande le doigt et renvoie la passkey utilisée + son secret PRF.
 * `credId` absent = n'importe quelle passkey Coffre (choix sur le téléphone).
 */
async function assert(salt: ArrayBuffer, mode: QuickMode, credId?: ArrayBuffer): Promise<{ id: ArrayBuffer; prf: ArrayBuffer }> {
  const transports: AuthenticatorTransport[] = mode === "phone" ? ["hybrid", "internal"] : ["internal", "hybrid"];
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: rand(32), // pas de serveur : le défi ne sert qu'à satisfaire l'API
        rpId: location.hostname,
        allowCredentials: credId ? [{ type: "public-key", id: credId, transports }] : [],
        userVerification: "required",
        timeout: mode === "phone" ? 120_000 : 60_000,
        // Indice (WebAuthn niveau 3) : proposer directement le téléphone plutôt que Windows Hello
        ...(mode === "phone" ? { hints: ["hybrid"] } : {}),
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      } as PublicKeyCredentialRequestOptions,
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw cancelled(e, "Empreinte");
  }
  if (!cred) throw new QuickUnlockError("Empreinte annulée.");
  const out = (cred.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf?.results?.first;
  if (!out) {
    throw new QuickUnlockError(mode === "phone"
      ? "Le téléphone n'a pas fourni le secret nécessaire. Vérifie que l'empreinte a été activée dans Coffre sur le téléphone, avec le Gestionnaire de mots de passe Google."
      : "Ce gestionnaire de passkeys ne permet pas le déverrouillage par empreinte (PRF non pris en charge).");
  }
  return { id: cred.rawId, prf: toBuf(out) };
}

async function store(key: string, mode: QuickMode, credId: ArrayBuffer, salt: Uint8Array, prf: ArrayBuffer, hash: Uint8Array) {
  const iv = rand(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(prf, salt.buffer as ArrayBuffer), new Uint8Array(hash));
  await putRec({ key, mode, credId, salt: salt.buffer as ArrayBuffer, iv: iv.buffer as ArrayBuffer, data, lastFull: Date.now(), created: Date.now() });
}

/**
 * Mode « device » : crée une passkey sur cet appareil, puis chiffre l'empreinte du mot de passe.
 * `label` apparaît dans le gestionnaire de passkeys (ex. « Coffre – Mes mots de passe »).
 */
export async function enableDevice(key: string, label: string, hash: Uint8Array): Promise<void> {
  const salt = rand(32);
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: "Coffre", id: location.hostname },
        user: { id: rand(16), name: label, displayName: label },
        challenge: rand(32),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        // Passkey « découvrable » : le PC pourra la retrouver sur le téléphone sans connaître son identifiant
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
        timeout: 60_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw cancelled(e, "Activation");
  }
  if (!cred) throw new QuickUnlockError("Activation annulée.");
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };
  if (!ext.prf || ext.prf.enabled === false) {
    throw new QuickUnlockError(
      "Ton gestionnaire de passkeys ne gère pas cette fonction. Sur Android, choisis « Gestionnaire de mots de passe Google » " +
      "(Paramètres → Mots de passe et comptes) ; sur Windows, mets Windows à jour.");
  }
  // Certains appareils donnent le secret dès la création ; sinon on le demande (2e contact du doigt).
  const prf = ext.prf.results?.first ? toBuf(ext.prf.results.first) : (await assert(salt.buffer as ArrayBuffer, "device", cred.rawId)).prf;
  await store(key, "device", cred.rawId, salt, prf, hash);
}

/**
 * Mode « phone » (sur PC) : réutilise la passkey Coffre du téléphone.
 * Chrome affiche un QR code à scanner avec le téléphone (ou envoie une notification
 * s'ils sont déjà associés) ; l'empreinte se pose sur le téléphone.
 */
export async function enablePhone(key: string, hash: Uint8Array): Promise<void> {
  const salt = rand(32);
  const { id, prf } = await assert(salt.buffer as ArrayBuffer, "phone");
  await store(key, "phone", id, salt, prf, hash);
}

/** Doigt → empreinte du mot de passe maître (à passer à Vault.openWithHash puis effacer). */
export async function unlock(key: string): Promise<Uint8Array> {
  const r = await getRec(key);
  if (!r) throw new QuickUnlockError("Empreinte non activée pour cette base.");
  const { prf } = await assert(r.salt, r.mode ?? "device", r.credId);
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
