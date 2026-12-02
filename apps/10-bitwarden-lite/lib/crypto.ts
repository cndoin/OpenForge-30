import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} from "node:crypto";

/**
 * Vault cryptography.
 *
 * ============================ WHAT THIS IS ==================================
 *
 * Real encryption, with stated limits.
 *
 *   - Key derivation: scrypt with N=2^15, r=8, p=1 and a per-vault random salt.
 *     This is deliberately slow (~100ms) so guessing the master password is
 *     expensive.
 *   - Cipher: AES-256-GCM with a random 12-byte IV per encryption and the auth tag
 *     stored alongside. GCM is authenticated, so a modified ciphertext fails to
 *     decrypt rather than yielding garbage.
 *   - The verifier stored on the vault is scrypt(salt, master) hashed again with
 *     SHA-256. It is not the key itself, so reading the database does not hand
 *     over the vault key.
 *
 * ============================ WHAT THIS IS NOT ==============================
 *
 * This is not a substitute for a real password manager, and the README says so:
 *
 *   - There is no login. Anyone who can reach this app can attempt to open the
 *     vault. scrypt makes guessing slow; it does not stop someone who can read the
 *     database from attacking the verifier offline at their leisure.
 *   - The derived key lives in the server process memory for the duration of a
 *     request. There is no session, so a client must send the master password on
 *     every call. That is a real tradeoff: a session would be more convenient and
 *     would mean holding the key in memory between requests.
 *   - No secure erasure, no memory locking, no constant-time decryption padding.
 *   - No browser extension, no autofill, no sync.
 *
 * The point of this app is that the encryption is genuine rather than a base64
 * costume, and that the limitations are written down instead of implied by a
 * feature grid.
 */

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const IV_LEN = 12;

export interface DerivedKey {
  key: Buffer;
  verifier: string;
}

export function deriveKey(master: string, saltHex: string): DerivedKey {
  const salt = Buffer.from(saltHex, "hex");
  const key = scryptSync(master, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 128 * SCRYPT_N * SCRYPT_R * 2,
  });
  return { key, verifier: verifierFor(key) };
}

function verifierFor(key: Buffer): string {
  // Hash the key again so the stored value cannot be used as the key directly.
  return createHash("sha256").update(key).digest("hex");
}

export function newSalt(): string {
  return randomBytes(16).toString("hex");
}

export function checkVerifier(stored: string, derived: string): boolean {
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(derived, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Encrypt one payload. The IV is returned with the ciphertext because it is needed
 * to decrypt and is not secret -- but it must never be reused with the same key,
 * which is why it is generated fresh every time.
 */
export function encrypt(key: Buffer, plaintext: string): { iv: string; data: string } {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  // tag:iv:ciphertext, all hex. Storing them together keeps a row self-contained.
  return {
    iv: iv.toString("hex"),
    data: `${tag.toString("hex")}:${enc.toString("hex")}`,
  };
}

export function decrypt(key: Buffer, ivHex: string, payload: string): string {
  const [tagHex, dataHex] = payload.split(":");
  if (!tagHex || !dataHex) throw new Error("malformed ciphertext");

  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const data = Buffer.from(dataHex, "hex");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  // A wrong key or a tampered ciphertext throws here rather than returning junk,
  // which is the entire reason for choosing GCM over CTR.
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

/** Read the master password from a request header. */
export function masterFromRequest(req: Request): string | null {
  const h = req.headers.get("x-vault-master");
  return h && h.length > 0 ? h : null;
}

export function validateMaster(master: string): string | null {
  if (master.length < 8) return "master password must be at least 8 characters";
  if (master.length > 200) return "master password is too long";
  return null;
}
