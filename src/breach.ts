/**
 * breach.ts — vérification des fuites avec Have I Been Pwned (Pwned Passwords).
 *
 * Ton mot de passe ne quitte JAMAIS l'appareil :
 *  1. on calcule son empreinte SHA-1 ici (ex. 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8) ;
 *  2. on n'envoie que les 5 premiers caractères (5BAA6) ;
 *  3. le service renvoie TOUTES les empreintes connues qui commencent par ces 5 caractères
 *     (des centaines), complétées par de fausses entrées pour brouiller la taille de la réponse ;
 *  4. on cherche nous-mêmes, ici, si la suite de l'empreinte est dans la liste.
 * Le service ne peut donc pas savoir quel mot de passe a été vérifié.
 *
 * Vérification lancée uniquement à la demande (bouton), jamais automatiquement.
 */
const API = "https://api.pwnedpasswords.com/range/";
const PARALLEL = 4;

export class BreachOffline extends Error { constructor() { super("Pas de connexion Internet"); } }
export class BreachError extends Error {}

export async function sha1Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Lit la réponse « SUFFIXE:NOMBRE » ligne par ligne ; les lignes de remplissage valent 0. */
export function countInRange(body: string, suffix: string): number {
  for (const line of body.split(/\r?\n/)) {
    const [s, n] = line.trim().split(":");
    if (s?.toUpperCase() === suffix) return Number(n) || 0;
  }
  return 0;
}

export interface BreachInput { id: string; password: string }
export interface BreachResult {
  hits: Map<string, number>; // id de l'entrée → nombre d'apparitions dans les fuites
  checked: number;           // entrées vérifiées (avec un mot de passe)
}

/**
 * Vérifie une liste de mots de passe. Les doublons ne sont vérifiés qu'une fois,
 * et les empreintes qui partagent le même préfixe ne coûtent qu'une requête.
 */
export async function checkPasswords(
  items: BreachInput[],
  onProgress: (done: number, total: number) => void = () => {},
  fetchImpl: typeof fetch = fetch,
): Promise<BreachResult> {
  const withPwd = items.filter((i) => i.password);
  // empreinte → ids des entrées qui ont ce mot de passe
  const byHash = new Map<string, string[]>();
  for (const it of withPwd) {
    const h = await sha1Hex(it.password);
    byHash.set(h, [...(byHash.get(h) ?? []), it.id]);
  }
  // préfixe → suffixes à chercher
  const byPrefix = new Map<string, string[]>();
  for (const h of byHash.keys()) {
    const p = h.slice(0, 5);
    byPrefix.set(p, [...(byPrefix.get(p) ?? []), h.slice(5)]);
  }

  const hits = new Map<string, number>();
  const prefixes = [...byPrefix.keys()];
  let done = 0;
  onProgress(0, prefixes.length);

  const worker = async () => {
    for (let p = prefixes.shift(); p; p = prefixes.shift()) {
      let res: Response;
      try {
        res = await fetchImpl(API + p, { headers: { "Add-Padding": "true" }, cache: "no-store", referrerPolicy: "no-referrer" });
      } catch {
        throw new BreachOffline();
      }
      if (!res.ok) throw new BreachError(`Le service de vérification a répondu ${res.status}. Réessaie plus tard.`);
      const body = await res.text();
      for (const suffix of byPrefix.get(p)!) {
        const n = countInRange(body, suffix);
        if (n > 0) for (const id of byHash.get(p + suffix)!) hits.set(id, n);
      }
      onProgress(++done, done + prefixes.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, prefixes.length) }, worker));
  return { hits, checked: withPwd.length };
}
