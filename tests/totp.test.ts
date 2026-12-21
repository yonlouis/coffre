import { describe, it, expect } from "vitest";
import { base32Decode, parseOtp, normalizeOtp, totpCode, OtpError } from "../src/totp";

// Clés de test de la RFC 6238 (annexe B), en base32
const S1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // "12345678901234567890"
const S256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
const S512 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";

describe("codes de double authentification (TOTP)", () => {
  it("décode le base32", () => {
    expect(new TextDecoder().decode(base32Decode(S1))).toBe("12345678901234567890");
    expect(new TextDecoder().decode(base32Decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq"))).toBe("12345678901234567890");
  });

  it("donne les codes officiels de la RFC 6238", async () => {
    const cases: [string, string, number, string][] = [
      [S1, "SHA1", 59, "94287082"], [S256, "SHA256", 59, "46119246"], [S512, "SHA512", 59, "90693936"],
      [S1, "SHA1", 1111111109, "07081804"], [S1, "SHA1", 1234567890, "89005924"], [S1, "SHA1", 20000000000, "65353130"],
      [S256, "SHA256", 2000000000, "90698825"], [S512, "SHA512", 1111111111, "99943326"],
    ];
    for (const [s, algo, t, want] of cases) {
      const otp = parseOtp(`otpauth://totp/x?secret=${s}&digits=8&algorithm=${algo}`);
      expect((await totpCode(otp, t * 1000)).code).toBe(want);
    }
  });

  it("calcule le temps restant", async () => {
    const otp = parseOtp(S1);
    expect((await totpCode(otp, 59_000)).remaining).toBe(1);
    expect((await totpCode(otp, 60_000)).remaining).toBe(30);
    expect((await totpCode(otp, 60_000)).code).toHaveLength(6);
  });

  it("lit l'émetteur et le compte d'un QR code", () => {
    const o = parseOtp(`otpauth://totp/Boursorama:yon%40exemple.fr?secret=${S1}&issuer=Boursorama`);
    expect(o.issuer).toBe("Boursorama");
    expect(o.account).toBe("yon@exemple.fr");
    expect(o.period).toBe(30);
  });

  it("garde le lien tel quel et construit un lien pour une clé seule", () => {
    const link = `otpauth://totp/Site:moi?secret=${S1}&issuer=Site`;
    expect(normalizeOtp(link, "Site")).toBe(link);
    expect(normalizeOtp(" gezd gnbv gy3t qojq gezd gnbv gy3t qojq ", "Ma banque"))
      .toBe(`otpauth://totp/Ma%20banque?secret=${S1}&period=30&digits=6`);
    expect(normalizeOtp("", "x")).toBe("");
  });

  it("refuse ce qui n'est pas un code TOTP", () => {
    expect(() => parseOtp("pas-une-cle!")).toThrow(OtpError);
    expect(() => parseOtp("ABC")).toThrow(/trop courte/);
    expect(() => parseOtp(`otpauth://hotp/x?secret=${S1}&counter=1`)).toThrow(/HOTP/);
    expect(() => parseOtp("https://exemple.fr")).toThrow(OtpError);
    expect(() => parseOtp("otpauth://totp/x?digits=6")).toThrow(/clé secrète/);
  });
});
