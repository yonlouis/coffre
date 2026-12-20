import { describe, it, expect } from "vitest";
import { generate, strength, randInt, DEFAULT_GEN } from "../src/generator";

describe("générateur", () => {
  it("respecte la longueur et contient chaque famille demandée", () => {
    for (let i = 0; i < 200; i++) {
      const p = generate(DEFAULT_GEN);
      expect(p).toHaveLength(20);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).toMatch(/[^A-Za-z0-9]/);
    }
  });

  it("exclut les caractères ambigus si demandé", () => {
    const p = generate({ ...DEFAULT_GEN, length: 64, noAmbiguous: true });
    expect(p).not.toMatch(/[O0Il1|]/);
  });

  it("chiffres seuls", () => {
    expect(generate({ ...DEFAULT_GEN, upper: false, lower: false, symbols: false, length: 12 })).toMatch(/^\d{12}$/);
  });

  it("renvoie une chaîne vide si aucune famille n'est cochée", () => {
    expect(generate({ ...DEFAULT_GEN, upper: false, lower: false, digits: false, symbols: false })).toBe("");
  });

  it("tire uniformément (pas de biais du modulo)", () => {
    const counts = new Array(7).fill(0);
    const N = 70_000;
    for (let i = 0; i < N; i++) counts[randInt(7)]++;
    for (const c of counts) expect(Math.abs(c - N / 7)).toBeLessThan(N / 7 * 0.05);
  });
});

describe("force", () => {
  it("classe les mots de passe", () => {
    expect(strength("").level).toBe("vide");
    expect(strength("azerty").level).toBe("faible");
    expect(strength("Azerty123!").level).toBe("correct");
    expect(strength(generate(DEFAULT_GEN)).level).toBe("solide");
    expect(strength("aaaaaaaaaaaaaaaaaaaaaaaa").level).toBe("faible");
  });
});
