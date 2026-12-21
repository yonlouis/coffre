/** Calculs de l'onglet Abonnements : coût mensuel, prochaine échéance, reste à payer. */
import type { BudgetInput } from "./vault";

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };

/** Ajoute des mois en restant sur le même jour (31 → dernier jour du mois s'il est plus court). */
export function addMonths(d: Date, n: number, day = d.getDate()): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(day, last));
}

/** Coût ramené au mois. */
export const monthly = (b: Pick<BudgetInput, "amount" | "freq">) => (b.freq === "annuel" ? b.amount / 12 : b.amount);

/** Crédit terminé : sa dernière échéance (AAAA-MM) est passée. */
export const isOver = (b: Pick<BudgetInput, "kind" | "end">, today = new Date()) =>
  b.kind === "credit" && !!b.end && b.end < `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;

/** Prochain prélèvement à partir d'aujourd'hui, en avançant la date saisie si elle est passée. */
export function nextDue(b: Pick<BudgetInput, "next" | "freq" | "kind" | "end">, today = new Date()): Date | null {
  if (!b.next || isOver(b, today)) return null;
  const start = parseDay(b.next);
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const step = b.freq === "annuel" ? 12 : 1;
  let d = start, i = 0;
  while (d < t0) d = addMonths(start, ++i * step, start.getDate());
  if (b.kind === "credit" && b.end && isoDay(d).slice(0, 7) > b.end) return null;
  return d;
}

/** Reste à payer d'un crédit : échéances restantes (de la prochaine à la dernière) × montant. */
export function remaining(b: BudgetInput, today = new Date()): { count: number; total: number } | null {
  if (b.kind !== "credit" || !b.end) return null;
  const [ey, em] = b.end.split("-").map(Number);
  const from = nextDue(b, today) ?? new Date(today.getFullYear(), today.getMonth(), 1);
  if (isOver(b, today)) return { count: 0, total: 0 };
  const months = (ey - from.getFullYear()) * 12 + (em - 1 - from.getMonth()) + 1;
  const count = Math.max(0, b.freq === "annuel" ? Math.floor((months - 1) / 12) + 1 : months);
  return { count, total: count * b.amount };
}

/** Total par mois des dépenses encore en cours. */
export const totalMonthly = (items: BudgetInput[], today = new Date()) =>
  items.filter((b) => !isOver(b, today)).reduce((s, b) => s + monthly(b), 0);

const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
export const euros = (n: number) => EUR.format(n);
