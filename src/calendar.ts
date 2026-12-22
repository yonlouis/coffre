/**
 * Rappels via Google Agenda : Coffre crée son propre agenda « Coffre » et y pose un
 * événement par rappel, avec une notification à l'heure dite. Google Agenda, déjà sur le
 * téléphone, se charge d'envoyer la notification : pas besoin de serveur.
 *
 * Ce qui part chez Google : le titre de la tuile, l'heure, et un lien vers la tuile.
 * Jamais son contenu.
 */
import { accessToken } from "./google-auth";

const API = "https://www.googleapis.com/calendar/v3";

export class CalendarAuth extends Error {}
export class CalendarOffline extends Error {}
export class CalendarError extends Error {}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const t = accessToken();
  if (!t) throw new CalendarAuth("Connexion Google expirée");
  let res: Response;
  try {
    res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${t}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new CalendarOffline("Pas de connexion Internet");
  }
  if (res.status === 401) throw new CalendarAuth("Connexion Google expirée");
  if (res.status === 403) {
    const msg = await res.text();
    if (/accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(msg))
      throw new CalendarError("L'API Google Agenda n'est pas activée dans ton projet Google Cloud");
    if (/insufficient|scope/i.test(msg)) throw new CalendarAuth("Autorisation agenda manquante");
    throw new CalendarError("Google Agenda a refusé la demande");
  }
  return res;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";

/** Agenda « Coffre » : réutilisé s'il existe encore, sinon créé. */
export async function ensureCalendar(existing: string): Promise<string> {
  if (existing) {
    const r = await call("GET", `/calendars/${encodeURIComponent(existing)}`);
    if (r.ok) return existing;
    if (r.status !== 404) throw new CalendarError(`Google Agenda : erreur ${r.status}`);
  }
  const r = await call("POST", "/calendars", { summary: "Coffre", description: "Rappels créés par Coffre", timeZone: timeZone() });
  if (!r.ok) throw new CalendarError(`Création de l'agenda impossible (${r.status})`);
  return ((await r.json()) as { id: string }).id;
}

/** « 2026-12-23T09:00 » (heure locale) → date-heure avec fuseau pour Google. */
const pad = (n: number) => String(n).padStart(2, "0");
function rfc3339(local: Date): string {
  const off = -local.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export async function createReminder(calendarId: string, title: string, at: Date, link: string): Promise<string> {
  const end = new Date(at.getTime() + 15 * 60_000);
  const r = await call("POST", `/calendars/${encodeURIComponent(calendarId)}/events`, {
    summary: title,
    description: `Ouvrir dans Coffre : ${link}`,
    start: { dateTime: rfc3339(at), timeZone: timeZone() },
    end: { dateTime: rfc3339(end), timeZone: timeZone() },
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] },
    source: { title: "Ouvrir dans Coffre", url: link },
    transparency: "transparent", // n'apparaît pas comme « occupé »
  });
  if (!r.ok) throw new CalendarError(`Création du rappel impossible (${r.status})`);
  return ((await r.json()) as { id: string }).id;
}

/** Supprime un rappel ; déjà supprimé à la main dans l'agenda = pas une erreur. */
export async function deleteReminder(calendarId: string, eventId: string): Promise<void> {
  const r = await call("DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  if (!r.ok && r.status !== 404 && r.status !== 410) throw new CalendarError(`Suppression du rappel impossible (${r.status})`);
}

export { rfc3339 };
