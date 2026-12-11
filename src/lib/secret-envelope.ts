import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { validatedSecretMaterial } from "@/lib/secret-key";

/**
 * Versioned AES-256-GCM envelope for secrets stored in PostgreSQL.
 *
 * Stored ciphertext columns keep their existing shape (ciphertext, nonce, tag).
 * Version 2 prefixes the ciphertext with a header:
 *
 *   pcv2:<key id>:<b|u>:<base64 ciphertext>
 *
 * - key id: a non-secret fingerprint of the key that sealed the value, so a
 *   rotation can find the right key and can tell which rows still need
 *   re-encryption.
 * - b/u: whether the value is bound to a storage context (for example
 *   `channel:<uuid>`). The header and binding are additional authenticated data,
 *   so a ciphertext copied to another row, or edited to claim it is unbound,
 *   fails authentication.
 *
 * Values without the prefix are the original format (no key id, no AAD). They
 * remain readable with the current or previous key until re-encrypted.
 */

export type SealedSecret = { ciphertext: string; nonce: string; tag: string };

export type SealedSecretInfo =
  | { format: "legacy" }
  | { format: "v2"; keyId: string; bound: boolean };

type SecretKey = { id: string; key: Buffer };

const envelopePrefix = "pcv2";
const envelopePattern = /^pcv2:([0-9a-f]{16}):([bu]):([A-Za-z0-9+/=]*)$/;

export const SECRETS_KEY_ENV = "PRONTO_SECRETS_KEY";
export const PREVIOUS_SECRETS_KEY_ENV = "PRONTO_SECRETS_KEY_PREVIOUS";

function deriveKey(material: string): SecretKey {
  const key = createHash("sha256").update(material).digest();
  const id = createHash("sha256").update("pronto-secret-key-id\0").update(key).digest("hex").slice(0, 16);
  return { id, key };
}

export function currentSecretKeyId(): string {
  return currentKey().id;
}

function currentKey(): SecretKey {
  return deriveKey(validatedSecretMaterial(SECRETS_KEY_ENV));
}

function previousKey(): SecretKey | null {
  if (!process.env[PREVIOUS_SECRETS_KEY_ENV]) return null;
  return deriveKey(validatedSecretMaterial(PREVIOUS_SECRETS_KEY_ENV));
}

function decryptionKeys(): SecretKey[] {
  const keys = [currentKey()];
  const previous = previousKey();
  if (previous && previous.id !== keys[0].id) keys.push(previous);
  return keys;
}

function aad(keyId: string, binding: string | undefined): Buffer {
  return Buffer.from(`${envelopePrefix}\0${keyId}\0${binding === undefined ? "u" : `b\0${binding}`}`, "utf8");
}

function validateBinding(binding: string | undefined): void {
  if (binding !== undefined && (!binding || binding.length > 512)) {
    throw new Error("Secret binding context must be a non-empty string.");
  }
}

export function sealSecret(plaintext: string | Buffer, binding?: string): SealedSecret {
  validateBinding(binding);
  const { id, key } = currentKey();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(id, binding));
  const ciphertext = Buffer.concat([
    cipher.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext),
    cipher.final(),
  ]);
  return {
    ciphertext: `${envelopePrefix}:${id}:${binding === undefined ? "u" : "b"}:${ciphertext.toString("base64")}`,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

export function inspectSealedSecret(sealed: Pick<SealedSecret, "ciphertext">): SealedSecretInfo {
  if (!sealed.ciphertext.startsWith(`${envelopePrefix}:`)) return { format: "legacy" };
  const match = envelopePattern.exec(sealed.ciphertext);
  if (!match) throw new Error("Encrypted secret has an invalid envelope header.");
  return { format: "v2", keyId: match[1], bound: match[2] === "b" };
}

/**
 * Opens a sealed value. `binding` is the storage context the caller expects
 * (for example `channel:<uuid>`); it is only required when the value was bound.
 * Bound values never open under a different or missing binding.
 */
export function openSecret(sealed: SealedSecret, binding?: string): Buffer {
  validateBinding(binding);
  const nonce = Buffer.from(sealed.nonce, "base64");
  const tag = Buffer.from(sealed.tag, "base64");
  const info = inspectSealedSecret(sealed);
  if (info.format === "legacy") {
    const ciphertext = Buffer.from(sealed.ciphertext, "base64");
    let lastError: unknown;
    for (const { key } of decryptionKeys()) {
      try {
        return decrypt(key, nonce, tag, ciphertext);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Encrypted secret could not be decrypted.");
  }
  const match = envelopePattern.exec(sealed.ciphertext)!;
  const key = decryptionKeys().find((candidate) => candidate.id === info.keyId);
  if (!key) {
    throw new Error(
      `Encrypted secret uses key ${info.keyId}, which is neither ${SECRETS_KEY_ENV} nor ${PREVIOUS_SECRETS_KEY_ENV}.`,
    );
  }
  if (info.bound && binding === undefined) {
    throw new Error("Encrypted secret is bound to a storage context that was not supplied.");
  }
  return decrypt(key.key, nonce, tag, Buffer.from(match[3], "base64"), aad(info.keyId, info.bound ? binding : undefined));
}

function decrypt(key: Buffer, nonce: Buffer, tag: Buffer, ciphertext: Buffer, additionalData?: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  if (additionalData) decipher.setAAD(additionalData);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * True when a value is not yet in the current-key v2 envelope, or (when a
 * binding is expected) is not bound to that context.
 */
export function sealedSecretNeedsReseal(sealed: Pick<SealedSecret, "ciphertext">, expectBound: boolean): boolean {
  const info = inspectSealedSecret(sealed);
  return info.format !== "v2" || info.keyId !== currentSecretKeyId() || info.bound !== expectBound;
}
