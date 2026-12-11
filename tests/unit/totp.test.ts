import { describe, expect, it } from "vitest";
import {
  base32Decode, base32Encode, formatManualKey, generateRecoveryCodes, generateTotp, generateTotpSecret,
  hashRecoveryCode, hotp, looksLikeRecoveryCode, otpauthUri, totpStep, verifyTotp,
} from "@/lib/totp";

// RFC 6238 Appendix B, SHA-1 column (8 digits, T0 = 0, X = 30 s).
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const RFC_VECTORS: Array<[number, string]> = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP (RFC 6238)", () => {
  it.each(RFC_VECTORS)("matches the SHA-1 test vector at T=%i", (seconds, expected) => {
    expect(hotp(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(expected);
  });

  it("produces the 6-digit truncation of the same vectors from a base32 secret", () => {
    const secret = base32Encode(RFC_SECRET);
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    for (const [seconds, expected] of RFC_VECTORS) expect(generateTotp(secret, seconds * 1000)).toBe(expected.slice(2));
  });

  it("round-trips RFC 4648 base32 and generates 160-bit secrets", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("mzxw 6ytb-oi").toString()).toBe("foobar");
    expect(() => base32Decode("not-base32!")).toThrow();
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(secret);
  });

  it("accepts one step of drift, rejects older codes and refuses replays", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    expect(verifyTotp(secret, generateTotp(secret, now), { nowMs: now })).toBe(step);
    expect(verifyTotp(secret, generateTotp(secret, now - 30_000), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(secret, generateTotp(secret, now + 30_000), { nowMs: now })).toBe(step + 1);
    expect(verifyTotp(secret, generateTotp(secret, now - 90_000), { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, generateTotp(secret, now), { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, generateTotp(secret, now), { nowMs: now, lastUsedStep: step - 1 })).toBe(step);
    const code = generateTotp(secret, now);
    expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, { nowMs: now })).toBe(step);
    expect(verifyTotp(secret, "12345", { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, "abcdef", { nowMs: now })).toBeNull();
  });

  it("builds an otpauth URI and a grouped manual key", () => {
    const uri = new URL(otpauthUri({ secret: "JBSWY3DPEHPK3PXP", account: "gabe@example.test", issuer: "Pronto staging" }));
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.host).toBe("totp");
    expect(decodeURIComponent(uri.pathname)).toBe("/Pronto staging:gabe@example.test");
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      secret: "JBSWY3DPEHPK3PXP", issuer: "Pronto staging", algorithm: "SHA1", digits: "6", period: "30",
    });
    expect(formatManualKey("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
  });
});

describe("recovery codes", () => {
  it("generates ten distinct one-time codes in a readable format", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
      expect(looksLikeRecoveryCode(code)).toBe(true);
    }
    expect(looksLikeRecoveryCode("123456")).toBe(false);
  });

  it("hashes per user and ignores case, spaces and dashes", () => {
    const [code] = generateRecoveryCodes(1);
    const hash = hashRecoveryCode("user-1", code);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(code.replace("-", ""));
    expect(hashRecoveryCode("user-1", ` ${code.toUpperCase().replace("-", " ")} `)).toBe(hash);
    expect(hashRecoveryCode("user-2", code)).not.toBe(hash);
  });
});
