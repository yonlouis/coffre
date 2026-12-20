/** generator.ts — génération de mots de passe et estimation de leur force. */

export interface GenOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  noAmbiguous: boolean; // retire O 0 I l 1 |
}

export const DEFAULT_GEN: GenOptions = {
  length: 20, upper: true, lower: true, digits: true, symbols: true, noAmbiguous: false,
};

const SETS = {
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lower: "abcdefghijklmnopqrstuvwxyz",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.?/~",
};

/**
 * Entier aléatoire uniforme dans [0, max).
 * `getRandomValues() % max` serait biaisé (certains caractères sortiraient
 * plus souvent) : on rejette les tirages au-dessus du dernier multiple de max.
 */
export function randInt(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

export function generate(o: GenOptions): string {
  const strip = (s: string) => (o.noAmbiguous ? s.replace(/[O0Il1|]/g, "") : s);
  const sets = (Object.keys(SETS) as (keyof typeof SETS)[])
    .filter((k) => o[k])
    .map((k) => strip(SETS[k]));
  if (!sets.length) return "";
  const length = Math.max(o.length, sets.length);
  const all = sets.join("");
  let out: string;
  do {
    out = Array.from({ length }, () => all[randInt(all.length)]).join("");
  } while (!sets.every((s) => [...s].some((c) => out.includes(c)))); // au moins un de chaque famille
  return out;
}

export type Level = "vide" | "faible" | "correct" | "solide";

/** Estimation simple : longueur × log2(taille de l'alphabet utilisé). */
export function strength(p: string): { bits: number; level: Level } {
  if (!p) return { bits: 0, level: "vide" };
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/[0-9]/.test(p)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(p)) pool += 33;
  let bits = p.length * Math.log2(Math.max(pool, 2));
  if (/^(.)\1+$/.test(p)) bits = Math.min(bits, 10); // "aaaaaaa…"
  const level: Level = bits < 40 ? "faible" : bits < 70 ? "correct" : "solide";
  return { bits, level };
}
