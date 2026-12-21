import { describe, it, expect } from "vitest";
import { sha1Hex, countInRange, checkPasswords } from "../src/breach";

// Empreinte SHA-1 connue de "password" : 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
const PASSWORD_SUFFIX = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";

/** Faux service : « password » a fuité 9 999 fois, plus une ligne de remplissage à 0. */
function fakeApi() {
  const asked: string[] = [];
  const headers: string[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const prefix = String(url).split("/range/")[1];
    asked.push(prefix);
    headers.push(String((init?.headers as Record<string, string>)?.["Add-Padding"]));
    const lines = ["0018A45C4D1DEF81644B54AB7F969B88D65:0"]; // remplissage
    if (prefix === "5BAA6") lines.push(`${PASSWORD_SUFFIX}:9999`);
    return new Response(lines.join("\r\n"), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, asked, headers };
}

describe("vérification des fuites", () => {
  it("calcule la bonne empreinte SHA-1", async () => {
    expect(await sha1Hex("password")).toBe("5BAA6" + PASSWORD_SUFFIX);
  });

  it("lit le nombre d'apparitions et ignore le remplissage", () => {
    const body = `${PASSWORD_SUFFIX}:42\r\nABCDEF0123456789ABCDEF0123456789ABC:0`;
    expect(countInRange(body, PASSWORD_SUFFIX)).toBe(42);
    expect(countInRange(body, "ABCDEF0123456789ABCDEF0123456789ABC")).toBe(0);
    expect(countInRange(body, "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF")).toBe(0);
  });

  it("n'envoie que 5 caractères, avec le remplissage, et trouve les entrées touchées", async () => {
    const api = fakeApi();
    const r = await checkPasswords([
      { id: "a", password: "password" },
      { id: "b", password: "k7#Vq9!mZr2@Lx4pT8wE" },
      { id: "c", password: "password" },        // même mot de passe : une seule requête
      { id: "d", password: "" },                // pas de mot de passe : ignorée
    ], undefined, api.impl);
    expect(r.checked).toBe(3);
    expect([...r.hits.entries()].sort()).toEqual([["a", 9999], ["c", 9999]]);
    expect(api.asked.every((p) => p.length === 5)).toBe(true);
    expect(api.asked.filter((p) => p === "5BAA6")).toHaveLength(1);
    expect(api.headers.every((h) => h === "true")).toBe(true);
  });

  it("signale l'absence de réseau", async () => {
    const offline = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await expect(checkPasswords([{ id: "a", password: "x" }], undefined, offline)).rejects.toThrow("Pas de connexion");
  });
});
