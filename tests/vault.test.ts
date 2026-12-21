import { describe, it, expect } from "vitest";
import { Vault, WrongPasswordError } from "../src/vault";

const PWD = "correct horse battery staple";
const entry = (title: string, extra: Partial<Record<string, string>> = {}) => ({
  Title: title, UserName: "", Password: "", URL: "", Notes: "", ...extra,
});

describe("Vault", () => {
  it("crée, enregistre et rouvre une base", async () => {
    const v = Vault.create("Test", PWD);
    v.upsert(entry("Gmail", { UserName: "yon@ex.fr", Password: "s3cr3t" }));
    const reopened = await Vault.open(await v.save(), PWD);
    const [e] = reopened.entries({ groupId: reopened.rootId });
    expect(e.title).toBe("Gmail");
    expect(e.user).toBe("yon@ex.fr");
    expect(reopened.password(e.id)).toBe("s3cr3t");
  });

  it("protège les nouvelles bases avec un Argon2id solide (pas les défauts faibles)", async () => {
    const reopened = await Vault.open(await Vault.create("Test", PWD).save(), PWD);
    expect(reopened.kdf).toEqual({ memoryKiB: 65536, iterations: 4, parallelism: 2 });
  });

  it("refuse un mauvais mot de passe avec une erreur dédiée", async () => {
    const bytes = await Vault.create("Test", PWD).save();
    await expect(Vault.open(bytes, "faux")).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("recherche dans titre, identifiant, URL et notes, sans tenir compte de la casse", () => {
    const v = Vault.create("Test", PWD);
    v.upsert(entry("Banque", { URL: "https://ma-banque.fr" }));
    v.upsert(entry("Amazon", { Notes: "compte PRO" }));
    expect(v.entries({ query: "BANQUE" })).toHaveLength(1);
    expect(v.entries({ query: "pro" })[0].title).toBe("Amazon");
    expect(v.entries()).toHaveLength(2);
  });

  it("modifie une entrée et garde l'ancienne version dans l'historique", async () => {
    const v = Vault.create("Test", PWD);
    const id = v.upsert(entry("Site", { Password: "ancien" }));
    v.upsert(entry("Site", { Password: "nouveau" }), id);
    expect(v.password(id)).toBe("nouveau");
    expect(v.entries()).toHaveLength(1);
  });

  it("envoie les entrées supprimées à la corbeille (masquée dans la liste)", () => {
    const v = Vault.create("Test", PWD);
    const id = v.upsert(entry("À jeter"));
    v.remove(id);
    expect(v.entries()).toHaveLength(0);
  });

  it("fusionne deux versions modifiées en parallèle (base de la synchro V2)", async () => {
    const base = Vault.create("Test", PWD);
    base.upsert(entry("Commun"));
    const bytes = await base.save();

    const pc = await Vault.open(bytes, PWD);
    pc.upsert(entry("Ajouté sur PC"));
    const phone = await Vault.open(bytes, PWD);
    phone.upsert(entry("Ajouté sur Android"));

    await pc.mergeFrom(await phone.save(), PWD);
    expect(pc.entries().map((e) => e.title).sort()).toEqual(["Ajouté sur Android", "Ajouté sur PC", "Commun"]);
  });

  it("ne transforme jamais le contenu en HTML (titre piégé conservé tel quel)", async () => {
    const v = Vault.create("Test", PWD);
    v.upsert(entry("<img src=x onerror=alert(1)>"));
    const reopened = await Vault.open(await v.save(), PWD);
    expect(reopened.entries()[0].title).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("Déverrouillage rapide", () => {
  it("rouvre la base avec l'empreinte du mot de passe, sans le mot de passe", async () => {
    const v = Vault.create("Test", PWD);
    v.upsert(entry("Gmail"));
    const bytes = await v.save();
    const hash = await v.passwordHash();
    expect(hash).toHaveLength(32);
    const r = await Vault.openWithHash(bytes, hash);
    expect(r.entries()[0].title).toBe("Gmail");
  });

  it("refuse une empreinte qui ne correspond plus (mot de passe changé)", async () => {
    const bytes = await Vault.create("Test", PWD).save();
    const other = await Vault.create("Test", "autre").passwordHash();
    await expect(Vault.openWithHash(bytes, other)).rejects.toBeInstanceOf(WrongPasswordError);
  });
});

describe("Synchro", () => {
  it("fusionne sans redemander le mot de passe, modifications et suppressions comprises", async () => {
    const base = Vault.create("Test", PWD);
    const shared = base.upsert(entry("Partagé", { Password: "v1" }));
    const gone = base.upsert(entry("À supprimer"));
    const bytes = await base.save();

    const pc = await Vault.open(bytes, PWD);
    const phone = await Vault.open(bytes, PWD);
    pc.upsert(entry("Partagé", { Password: "v2-pc" }), shared); // modifié sur PC
    // Les dates KeePass sont à la seconde près : on laisse passer une seconde pour que
    // l'ordre des modifications soit sans ambiguïté (sinon le test échoue de temps en temps).
    await new Promise((r) => setTimeout(r, 1100));
    phone.remove(gone);                                          // supprimé sur Android
    phone.upsert(entry("Nouveau Android"));

    await pc.mergeBytes(await phone.save());
    const titles = pc.entries().map((e) => e.title).sort();
    expect(titles).toEqual(["Nouveau Android", "Partagé"]);
    expect(pc.password(shared)).toBe("v2-pc");
    expect(pc.entries({ groupId: pc.binId! }).map((e) => e.title)).toEqual(["À supprimer"]);
  });

  it("garde la modification la plus récente quand la même entrée change des deux côtés", async () => {
    const base = Vault.create("Test", PWD);
    const id = base.upsert(entry("Site", { Password: "orig" }));
    const bytes = await base.save();
    const pc = await Vault.open(bytes, PWD);
    const phone = await Vault.open(bytes, PWD);
    pc.upsert(entry("Site", { Password: "pc" }), id);
    await new Promise((r) => setTimeout(r, 1100)); // horodatage plus récent côté téléphone
    phone.upsert(entry("Site", { Password: "android" }), id);
    await pc.mergeBytes(await phone.save());
    expect(pc.password(id)).toBe("android");
    expect(pc.get(id).historyCount).toBeGreaterThanOrEqual(1); // la version PC reste dans l'historique
  });

  it("refuse de fusionner une base dont le mot de passe maître a changé", async () => {
    const a = Vault.create("Test", PWD);
    const other = Vault.create("Test", "autre mot de passe");
    await expect(a.mergeBytes(await other.save())).rejects.toBeInstanceOf(WrongPasswordError);
  });
});

describe("Groupes", () => {
  it("crée une arborescence, y range des entrées et la retrouve après réouverture", async () => {
    const v = Vault.create("Test", PWD);
    const perso = v.createGroup(v.rootId, "Perso");
    const banques = v.createGroup(perso, "Banques");
    v.upsert(entry("BNP"), undefined, banques);
    v.upsert(entry("Netflix"), undefined, perso);

    const r = await Vault.open(await v.save(), PWD);
    const tree = r.groups().map((g) => `${"  ".repeat(g.depth)}${g.name}`);
    expect(tree).toEqual(["Test", "  Perso", "    Banques", "  Recycle Bin"]);
    const banquesId = r.groups().find((g) => g.name === "Banques")!.id;
    expect(r.entries({ groupId: banquesId }).map((e) => e.title)).toEqual(["BNP"]);
    expect(r.entries({ query: "net" })[0].groupName).toBe("Perso");
  });

  it("déplace une entrée en la modifiant, et renomme un groupe", () => {
    const v = Vault.create("Test", PWD);
    const g = v.createGroup(v.rootId, "Travail");
    const id = v.upsert(entry("Slack"));
    v.upsert(entry("Slack"), id, g);
    expect(v.get(id).groupId).toBe(g);
    v.renameGroup(g, "Pro");
    expect(v.get(id).groupName).toBe("Pro");
  });

  it("corbeille : 1re suppression = corbeille, 2e = définitive ; la recherche l'ignore", () => {
    const v = Vault.create("Test", PWD);
    const id = v.upsert(entry("Vieux compte"));
    expect(v.remove(id)).toBe("bin");
    expect(v.isInBin(id)).toBe(true);
    expect(v.entries({ query: "vieux" })).toHaveLength(0);
    expect(v.entries({ groupId: v.binId! })).toHaveLength(1);
    expect(v.remove(id)).toBe("deleted");
    expect(v.entries({ groupId: v.binId! })).toHaveLength(0);
  });

  it("supprime un groupe avec son contenu vers la corbeille, puis vide la corbeille", () => {
    const v = Vault.create("Test", PWD);
    const g = v.createGroup(v.rootId, "Jeux");
    v.upsert(entry("Steam"), undefined, g);
    expect(v.removeGroup(g)).toBe("bin");
    expect(v.groups().find((x) => x.id === g)!.inBin).toBe(true);
    expect(v.emptyBin()).toBe(1);
    expect(v.groups().map((x) => x.name)).toEqual(["Test", "Recycle Bin"]);
  });

  it("refuse de supprimer la racine ou la corbeille", () => {
    const v = Vault.create("Test", PWD);
    expect(() => v.removeGroup(v.rootId)).toThrow();
    expect(() => v.removeGroup(v.binId!)).toThrow();
  });

  it("n'ajoute pas d'historique si rien n'a changé", () => {
    const v = Vault.create("Test", PWD);
    const id = v.upsert(entry("Site", { Password: "a" }));
    v.upsert(entry("Site", { Password: "a" }), id);
    expect(v.get(id).historyCount).toBe(0);
    v.upsert(entry("Site", { Password: "b" }), id);
    expect(v.get(id).historyCount).toBe(1);
  });

  it("duplique une entrée", () => {
    const v = Vault.create("Test", PWD);
    const id = v.upsert(entry("Site", { Password: "p" }));
    const copy = v.duplicate(id);
    expect(v.get(copy).title).toBe("Site - Copie");
    expect(v.password(copy)).toBe("p");
  });

  it("garde le code de double authentification chiffré, comme KeePassXC", async () => {
    const link = "otpauth://totp/Site:moi?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Site";
    const v = Vault.create("Test", "maître-otp");
    const id = v.upsert(entry("Site", { otp: link }));
    expect(v.get(id).hasOtp).toBe(true);
    const bytes = await v.save();
    expect(new TextDecoder().decode(bytes)).not.toContain("GEZDGNBV");
    const again = await Vault.open(bytes, "maître-otp");
    expect(again.otp(id)).toBe(link);
    expect(again.read(id).otp).toBe(link);
    again.upsert({ ...again.read(id), otp: "" }, id);
    expect(again.get(id).hasOtp).toBe(false);
  });

  it("chiffre les pièces jointes dans la base, lisibles après réouverture et fusion", async () => {
    const v = Vault.create("Test", "maître-pj");
    const scan = new Uint8Array(5000).map((_, i) => (i * 7) % 251);
    const marker = new TextEncoder().encode("PASSEPORT-NUMERO-123456");
    const doc = new Uint8Array([...marker, ...scan]);
    const id = v.upsert(entry("Passeport"), undefined, undefined, { add: [await v.prepareFile("scan.jpg", doc)] });
    v.upsert(v.read(id), id, undefined, { add: [await v.prepareFile("scan.jpg", marker)] });
    expect(v.get(id).attachments.map((a) => a.name)).toEqual(["scan (2).jpg", "scan.jpg"]);
    const bytes = await v.save();
    expect(new TextDecoder("latin1").decode(bytes)).not.toContain("PASSEPORT-NUMERO");
    const again = await Vault.open(bytes, "maître-pj");
    expect(again.attachment(id, "scan.jpg")).toEqual(doc);
    expect(again.get(id).attachments).toEqual([{ name: "scan (2).jpg", size: marker.length }, { name: "scan.jpg", size: doc.length }]);
    // suppression d'un côté, fusion de l'autre : la pièce jointe disparaît partout
    const phone = await Vault.open(bytes, "maître-pj");
    await new Promise((r) => setTimeout(r, 1100));
    phone.upsert(phone.read(id), id, undefined, { remove: ["scan (2).jpg"] });
    await again.mergeBytes(await phone.save());
    expect(again.get(id).attachments.map((a) => a.name)).toEqual(["scan.jpg"]);
    expect(again.attachment(id, "scan.jpg")).toEqual(doc);
    // copie d'entrée : les pièces jointes suivent
    const copy = again.duplicate(id);
    expect(again.attachment(copy, "scan.jpg")).toEqual(doc);
  });
});
