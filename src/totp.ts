/**
 * Codes de double authentification (TOTP, RFC 6238).
 *
 * Stockage compatible KeePassXC : champ protégé « otp » contenant un lien
 * otpauth://totp/…?secret=…  KeePassXC et KeePassDX lisent donc les mêmes codes.
 * Le calcul se fait localement avec WebCrypto (HMAC), sans réseau.
 */

export type OtpAlgo = "SHA-1" | "SHA-256" | "SHA-512";
export interface Totp {
  secret: Uint8Array;
  digits: number;
  period: number;
  algorithm: OtpAlgo;
  issuer: string;
  account: string;
}

export class OtpError extends Error {}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input: string): Uint8Array {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!s) throw new OtpError("Clé secrète vide");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new OtpError("Clé secrète invalide : lettres A à Z et chiffres 2 à 7 uniquement");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  if (out.length < 10) throw new OtpError("Clé secrète trop courte");
  return new Uint8Array(out);
}

const ALGOS: Record<string, OtpAlgo> = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

/** Accepte un lien otpauth://totp/… ou une clé secrète seule (base32). */
export function parseOtp(input: string): Totp {
  const raw = input.trim();
  if (!/^otpauth:/i.test(raw)) {
    return { secret: base32Decode(raw), digits: 6, period: 30, algorithm: "SHA-1", issuer: "", account: "" };
  }
  let url: URL;
  try { url = new URL(raw); } catch { throw new OtpError("Lien otpauth illisible"); }
  const type = url.host.toLowerCase() || url.pathname.replace(/^\/+/, "").split("/")[0].toLowerCase();
  if (type === "hotp") throw new OtpError("Les codes à compteur (HOTP) ne sont pas pris en charge, seulement les codes qui changent avec le temps");
  if (type !== "totp") throw new OtpError("Ce QR code n'est pas un code de double authentification");
  const p = url.searchParams;
  const secret = p.get("secret");
  if (!secret) throw new OtpError("Le lien ne contient pas de clé secrète");
  const digits = Number(p.get("digits") ?? 6);
  const period = Number(p.get("period") ?? 30);
  const algorithm = ALGOS[(p.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "")];
  if (![6, 7, 8].includes(digits)) throw new OtpError("Nombre de chiffres non pris en charge");
  if (!Number.isInteger(period) || period < 1 || period > 300) throw new OtpError("Durée de validité invalide");
  if (!algorithm) throw new OtpError("Algorithme non pris en charge");
  const label = decodeURIComponent(url.pathname.replace(/^\/+/, "").replace(/^totp\//i, ""));
  const [labelIssuer, ...rest] = label.includes(":") ? label.split(":") : ["", label];
  return {
    secret: base32Decode(secret), digits, period, algorithm,
    issuer: p.get("issuer") ?? labelIssuer.trim(),
    account: rest.join(":").trim(),
  };
}

/**
 * Valeur à enregistrer dans le champ « otp » : le lien tel quel s'il est valide,
 * sinon un lien construit à partir de la clé seule. Lève OtpError si invalide.
 */
export function normalizeOtp(input: string, label: string): string {
  const raw = input.trim();
  if (!raw) return "";
  parseOtp(raw); // validation
  if (/^otpauth:/i.test(raw)) return raw;
  const key = raw.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  return `otpauth://totp/${encodeURIComponent(label.trim() || "Coffre")}?secret=${key}&period=30&digits=6`;
}

export async function totpCode(t: Totp, now = Date.now()): Promise<{ code: string; remaining: number }> {
  const step = Math.floor(now / 1000 / t.period);
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(step / 2 ** 32));
  view.setUint32(4, step >>> 0);
  const key = await crypto.subtle.importKey("raw", t.secret as BufferSource, { name: "HMAC", hash: t.algorithm }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  const code = String(bin % 10 ** t.digits).padStart(t.digits, "0");
  const remaining = t.period - (Math.floor(now / 1000) % t.period);
  return { code, remaining };
}

/** « 123456 » → « 123 456 » pour la lecture. */
export const formatCode = (c: string) => (c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c);
