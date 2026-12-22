/**
 * google-auth.ts — connexion Google par redirection (OAuth 2.0, flux « token »).
 *
 * Pourquoi une redirection plutôt que la bibliothèque Google (GIS) ?
 * Pour ne charger AUCUN script tiers dans une page qui contient des mots de
 * passe déchiffrés. On envoie simplement la page vers Google, qui la renvoie
 * ici avec un jeton d'accès valable 1 h dans l'adresse (#access_token=…).
 *
 * Le jeton reste en mémoire uniquement : jamais dans le stockage du navigateur.
 */
import { GOOGLE_CLIENT_ID, DRIVE_SCOPE, CALENDAR_SCOPE } from "./config";

const STATE_KEY = "coffre.oauth.state";

/** Ce que l'appli doit faire au retour de Google. */
export type AuthIntent =
  | { do: "open"; fileId: string }
  | { do: "pick" }
  | { do: "create" }
  | { do: "import" }
  | { do: "resume"; fileId: string };

interface Token { value: string; expiresAt: number; scopes: string[] }
let token: Token | null = null;

export const googleConfigured = () => GOOGLE_CLIENT_ID.length > 0;

/** Jeton valide (avec 2 min de marge), ou null. */
export function accessToken(): string | null {
  return token && Date.now() < token.expiresAt - 120_000 ? token.value : null;
}
export function forgetToken() { token = null; }

// ---------- Rappels (Google Agenda) ----------
// Une fois l'agenda autorisé, chaque connexion le redemande en silence (Google ne repose pas la question).
const CAL_KEY = "coffre.calendar.granted";
export function calendarGranted(): boolean {
  try { return localStorage.getItem(CAL_KEY) === "1"; } catch { return false; }
}
/** Le jeton actuel permet-il de gérer l'agenda « Coffre » ? */
export const tokenHasCalendar = () => !!accessToken() && !!token?.scopes.includes(CALENDAR_SCOPE);

/** Adresse de retour : la page de l'appli elle-même (ex. https://yonlouis.github.io/coffre/). */
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");

// ---------- Compte Google mémorisé (juste l'adresse, pour éviter le choix du compte) ----------
const HINT_KEY = "coffre.google.account";
export function rememberedAccount(): string | null {
  try { return localStorage.getItem(HINT_KEY); } catch { return null; }
}
export function rememberAccount(email: string | null) {
  try { if (email) localStorage.setItem(HINT_KEY, email); else localStorage.removeItem(HINT_KEY); } catch { /* sans stockage : tant pis */ }
}

/** Part vers Google. La page est quittée : rien de déchiffré ne doit rester ouvert. */
export function signIn(intent: AuthIntent, loginHint = rememberedAccount() ?? undefined, withCalendar = calendarGranted()): void {
  const nonce = crypto.getRandomValues(new Uint8Array(16)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
  // Le « state » protège contre une réponse forgée : on ne l'accepte au retour que s'il correspond.
  sessionStorage.setItem(STATE_KEY, JSON.stringify({ nonce, intent }));
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: "token",
    scope: withCalendar ? `${DRIVE_SCOPE} ${CALENDAR_SCOPE}` : DRIVE_SCOPE,
    include_granted_scopes: withCalendar ? "true" : "false",
    state: nonce,
  });
  if (loginHint) params.set("login_hint", loginHint);
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

/**
 * À appeler au démarrage : récupère le jeton si on revient de Google.
 * Nettoie l'adresse pour que le jeton ne reste pas dans l'historique.
 */
export function consumeRedirect(): { intent: AuthIntent } | { error: string } | null {
  if (!location.hash.includes("access_token=") && !location.hash.includes("error=")) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
  const saved = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  if (!saved) return { error: "Réponse de Google inattendue (session expirée). Réessaie." };
  const { nonce, intent } = JSON.parse(saved) as { nonce: string; intent: AuthIntent };
  if (p.get("state") !== nonce) return { error: "Réponse de Google refusée (contrôle de sécurité)." };
  if (p.get("error")) {
    return { error: p.get("error") === "access_denied" ? "Connexion Google annulée." : `Erreur Google : ${p.get("error")}` };
  }
  const scopes = (p.get("scope") ?? "").split(" ");
  if (!scopes.includes(DRIVE_SCOPE)) return { error: "L'accès à Google Drive n'a pas été accordé." };
  token = { value: p.get("access_token")!, expiresAt: Date.now() + Number(p.get("expires_in") ?? 3600) * 1000, scopes };
  try {
    if (scopes.includes(CALENDAR_SCOPE)) localStorage.setItem(CAL_KEY, "1");
  } catch { /* sans stockage : l'autorisation sera redemandée */ }
  return { intent };
}
