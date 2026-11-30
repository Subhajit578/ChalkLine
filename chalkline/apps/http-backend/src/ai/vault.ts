import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const IS_DEV = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
const raw = process.env.AI_KEYS_SECRET ?? "";

if (!IS_DEV && !/^[0-9a-f]{64}$/i.test(raw)) {
  throw new Error(
    "AI_KEYS_SECRET must be 64 hex characters (try: openssl rand -hex 32). " +
      "It encrypts users' AI keys; refusing to start without it."
  );
}

const MASTER_KEY = raw ? Buffer.from(raw, "hex") : createHash("sha256").update("dev-only-ai-keys-secret").digest();
export const KEY_VERSION = 1;

type Bytes = Uint8Array<ArrayBuffer>;
export type Sealed = { ciphertext: Bytes; iv: Bytes; authTag: Bytes; keyVersion: number };

// The AAD ties a ciphertext to its owner and row, so it cannot be copied into another row.
const aad = (owner: { userId: string; keyId: string }) => Buffer.from(`${owner.userId}:${owner.keyId}`);

export function encryptKey(plain: string, owner: { userId: string; keyId: string }): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", MASTER_KEY, iv);
  cipher.setAAD(aad(owner));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const bytes = (b: Buffer): Bytes => new Uint8Array(b);
  return { ciphertext: bytes(ciphertext), iv: bytes(iv), authTag: bytes(cipher.getAuthTag()), keyVersion: KEY_VERSION };
}

export function decryptKey(sealed: Sealed, owner: { userId: string; keyId: string }): string {
  if (sealed.keyVersion !== KEY_VERSION) throw new Error(`Unknown key version ${sealed.keyVersion}`);
  const decipher = createDecipheriv("aes-256-gcm", MASTER_KEY, Buffer.from(sealed.iv));
  decipher.setAAD(aad(owner));
  decipher.setAuthTag(Buffer.from(sealed.authTag));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext)), decipher.final()]).toString("utf8");
}
