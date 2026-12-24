import { describe, it, expect } from "vitest";
import { monthly, nextDue, remaining, totalMonthly, isOver, isoDay, addMonths } from "../src/budget";
import { Vault, type BudgetInput } from "../src/vault";

const today = new Date(2026, 11, 21); // 21 décembre 2026
const item = (x: Partial<BudgetInput>): BudgetInput => ({
  name: "x", kind: "abonnement", amount: 10, freq: "mensuel", next: "", end: "", notes: "", ...x,
});

describe("calculs des abonnements", () => {
  it("ramène tout au mois", () => {
    expect(monthly(item({ amount: 13.99 }))).toBe(13.99);
    expect(monthly(item({ amount: 120, freq: "annuel" }))).toBe(10);
    expect(totalMonthly([item({ amount: 13.99 }), item({ amount: 120, freq: "annuel" })], today)).toBeCloseTo(23.99);
  });

  it("avance la date de prélèvement jusqu'à la prochaine échéance", () => {
    expect(isoDay(nextDue(item({ next: "2026-03-05" }), today)!)).toBe("2027-01-05");
    expect(isoDay(nextDue(item({ next: "2026-12-21" }), today)!)).toBe("2026-12-21");
    expect(isoDay(nextDue(item({ next: "2025-06-30", freq: "annuel" }), today)!)).toBe("2027-06-30");
    expect(nextDue(item({}), today)).toBeNull();
  });

  it("garde le 31 en fin de mois sans dériver", () => {
    expect(isoDay(addMonths(new Date(2027, 0, 31), 1, 31))).toBe("2027-02-28");
    expect(isoDay(nextDue(item({ next: "2026-01-31" }), new Date(2027, 1, 1))!)).toBe("2027-02-28");
    expect(isoDay(nextDue(item({ next: "2026-01-31" }), new Date(2027, 2, 1))!)).toBe("2027-03-31");
  });

  it("calcule le reste à payer d'un crédit et l'exclut une fois fini", () => {
    const pret = item({ kind: "credit", amount: 250, next: "2026-01-05", end: "2027-03" });
    expect(remaining(pret, today)).toEqual({ count: 3, total: 750 }); // janv., févr., mars 2027
    expect(isOver(pret, new Date(2027, 3, 1))).toBe(true);
    expect(totalMonthly([pret], new Date(2027, 3, 1))).toBe(0);
    expect(nextDue(pret, new Date(2027, 2, 10))).toBeNull(); // la dernière (5 mars) est passée
  });
});

describe("abonnements dans la base", () => {
  it("les range à part, chiffrés et synchronisables", async () => {
    const v = Vault.create("Test", "maître-budget");
    const id = v.saveBudgetItem(item({ name: "YouTube Premium", amount: 12.99, next: "2027-01-05" }));
    v.saveBudgetItem(item({ name: "Prêt auto", kind: "credit", amount: 250, end: "2028-06" }));
    expect(v.groups().map((g) => g.name)).not.toContain("Abonnements");
    expect(v.entries().map((e) => e.title)).not.toContain("YouTube Premium");
    const bytes = await v.save();
    const pc = await Vault.open(bytes, "maître-budget");
    const phone = await Vault.open(bytes, "maître-budget");
    expect(pc.budgetItems().map((b) => b.name).sort()).toEqual(["Prêt auto", "YouTube Premium"]);
    await new Promise((r) => setTimeout(r, 1100));
    phone.saveBudgetItem({ ...phone.budgetItems().find((b) => b.id === id)!, amount: 13.99 }, id);
    pc.saveBudgetItem(item({ name: "Spotify", amount: 11.12 }));
    await pc.mergeBytes(await phone.save());
    const got = Object.fromEntries(pc.budgetItems().map((b) => [b.name, b.amount]));
    expect(got).toEqual({ "YouTube Premium": 13.99, "Prêt auto": 250, Spotify: 11.12 });
    expect(pc.budgetItems().find((b) => b.name === "Prêt auto")!.end).toBe("2028-06");
  });
});

describe("tuiles de l'onglet Notes", () => {
  it("les range à part, garde le rappel et l'agenda, et se synchronisent", async () => {
    const v = Vault.create("Test", "maître-notes");
    const id = v.saveNote({ title: "Sérendipité", kind: "definition", text: "Découverte heureuse", done: false, remindAt: "" });
    const t = v.saveNote({ title: "Garage", kind: "tache", text: "", done: false, remindAt: "2027-01-05T09:00" });
    v.calendarId = "cal1@group.calendar.google.com";
    v.setNoteEvent(t, "ev1", "2027-01-05T09:00");
    expect(v.groups().map((g) => g.name)).not.toContain("Notes");
    expect(v.entries()).toHaveLength(0);
    const bytes = await v.save();
    const pc = await Vault.open(bytes, "maître-notes");
    const phone = await Vault.open(bytes, "maître-notes");
    expect(phone.calendarId).toBe("cal1@group.calendar.google.com");
    expect(phone.notes().find((n) => n.id === t)).toMatchObject({ kind: "tache", eventId: "ev1", eventAt: "2027-01-05T09:00", remindAt: "2027-01-05T09:00" });
    await new Promise((r) => setTimeout(r, 1100));
    phone.setNoteDone(t, true);
    pc.saveNote({ title: "Idée", kind: "note", text: "x", done: false, remindAt: "" });
    await pc.mergeBytes(await phone.save());
    expect(pc.notes().map((n) => n.title).sort()).toEqual(["Garage", "Idée", "Sérendipité"]);
    expect(pc.notes().find((n) => n.id === t)!.done).toBe(true);
    pc.removeNote(id);
    expect(pc.notes().map((n) => n.title)).not.toContain("Sérendipité");
    // une note marquée « faite » n'a de sens que pour une tâche
    const n = pc.saveNote({ title: "N", kind: "note", text: "", done: true, remindAt: "" });
    expect(pc.notes().find((x) => x.id === n)!.done).toBe(false);
  });
});

describe("documents dans les abonnements et les tuiles", () => {
  it("se chiffrent, se relisent et se retirent", async () => {
    const v = Vault.create("Test", "maître-docs");
    const pdf = new TextEncoder().encode("%PDF-CONTRAT-PRET-AUTO");
    const b = v.saveBudgetItem({ name: "Prêt auto", kind: "credit", amount: 250, freq: "mensuel", next: "", end: "2028-06", notes: "" },
      undefined, { add: [await v.prepareFile("contrat.pdf", pdf)] });
    const n = v.saveNote({ title: "Garage", kind: "tache", text: "", done: false, remindAt: "" },
      undefined, { add: [await v.prepareFile("devis.jpg", new Uint8Array([255, 216, 255, 1]))] });
    const bytes = await v.save();
    expect(new TextDecoder("latin1").decode(bytes)).not.toContain("CONTRAT-PRET");
    const again = await Vault.open(bytes, "maître-docs");
    expect(again.budgetItems()[0].attachments).toEqual([{ name: "contrat.pdf", size: pdf.length }]);
    expect(again.attachment(b, "contrat.pdf")).toEqual(pdf);
    expect(again.notes()[0].attachments.map((a) => a.name)).toEqual(["devis.jpg"]);
    const note = again.notes()[0];
    again.saveNote(note, n, { remove: ["devis.jpg"] });
    expect(again.notes()[0].attachments).toEqual([]);
  });
});
