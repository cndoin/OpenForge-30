/**
 * Paste access rules.
 *
 * A pastebin is a small set of rules that are easy to state and easy to get wrong:
 *
 *   public      anyone with the slug can read it
 *   unlisted    anyone with the slug can read it, but it is not in the list
 *   private     requires the password set at creation time
 *
 * plus two independent expiry mechanisms:
 *
 *   expires_at   a timestamp after which the paste is gone
 *   burn_after   deleted the first time it is successfully read
 *
 * The burn-after-read rule is the one that needs care: "read once" has to mean
 * once, including when two people open it at the same moment. A read-then-delete
 * implemented as two statements can serve the content twice. The delete runs
 * first as a conditional UPDATE and only the request that actually removed the row
 * gets the content back.
 */

import { createHash, timingSafeEqual, randomBytes } from "node:crypto";

export const VISIBILITIES = ["public", "unlisted", "private"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const SYNTAXES = [
  "text",
  "javascript",
  "typescript",
  "python",
  "rust",
  "go",
  "sql",
  "json",
  "bash",
  "html",
  "css",
  "markdown",
] as const;
export type Syntax = (typeof SYNTAXES)[number];

const MAX_CONTENT_BYTES = 512 * 1024;

/** URL-safe slug. 8 characters is enough that guessing is not a strategy. */
export function newSlug(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function hashPassword(password: string, salt = "pastefy"): string {
  return createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

export function checkPassword(stored: string, candidate: string): boolean {
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(hashPassword(candidate), "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface PasteRow {
  id: number;
  slug: string;
  title: string;
  content: string;
  syntax: string;
  visibility: string;
  password_hash: string;
  burn_after: number;
  expires_at: string | null;
  views: number;
  created_at: string;
}

export type AccessResult =
  | { ok: true; kind: "ok" }
  | { ok: false; status: number; reason: string };

/**
 * Is this paste still alive at `now`?
 *
 * Expiry is evaluated on read rather than by a background sweep. That means an
 * expired paste is never returned even if nothing has cleaned it up yet, which is
 * the property that actually matters: a cleanup job that has not run must not
 * resurrect somebody's secret.
 */
export function checkExpiry(
  paste: Pick<PasteRow, "expires_at">,
  now = new Date()
): AccessResult {
  if (!paste.expires_at) return { ok: true, kind: "ok" };

  const when = new Date(paste.expires_at.replace(" ", "T") + "Z");
  if (Number.isNaN(when.getTime())) return { ok: true, kind: "ok" };

  if (when.getTime() <= now.getTime()) {
    return { ok: false, status: 410, reason: "this paste has expired" };
  }
  return { ok: true, kind: "ok" };
}

export function checkPasswordGate(
  paste: Pick<PasteRow, "password_hash">,
  supplied: string | null
): AccessResult {
  if (!paste.password_hash) return { ok: true, kind: "ok" };
  if (!supplied) {
    return { ok: false, status: 401, reason: "this paste needs a password" };
  }
  if (!checkPassword(paste.password_hash, supplied)) {
    return { ok: false, status: 401, reason: "wrong password" };
  }
  return { ok: true, kind: "ok" };
}

export function validateContent(content: string): string | null {
  if (content.length === 0) return "a paste needs some content";
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
    return `content is limited to ${Math.round(MAX_CONTENT_BYTES / 1024)} KB`;
  }
  return null;
}

export function normaliseSyntax(value: unknown): Syntax {
  return (SYNTAXES as readonly string[]).includes(String(value))
    ? (String(value) as Syntax)
    : "text";
}

export function normaliseVisibility(value: unknown): Visibility {
  return (VISIBILITIES as readonly string[]).includes(String(value))
    ? (String(value) as Visibility)
    : "public";
}
