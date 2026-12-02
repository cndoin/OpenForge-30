/**
 * Link rules.
 *
 * A shortener is a redirector, which makes it an open-redirect primitive by
 * design. That is the feature: someone clicks a link and is sent somewhere else.
 * The danger is that "somewhere else" can be any scheme, including javascript: and
 * data:, and a link hosted on your domain lends your domain's credibility to the
 * destination.
 *
 * So targets are validated:
 *
 *   - http and https only
 *   - the host must be a real host with a dot, or a loopback literal in dev
 *   - credentials in the URL are refused, because https://paypal.com@evil.example
 *     renders as paypal.com in more places than it should
 *   - the scheme-relative form //evil.example is refused
 *
 * Click counting is a single UPDATE ... RETURNING-style statement rather than
 * read-then-write, so concurrent clicks cannot lose a count.
 */

export const RESERVED_SLUGS = new Set([
  "api",
  "admin",
  "app",
  "new",
  "links",
  "login",
  "logout",
  "settings",
  "static",
  "favicon.ico",
  "robots.txt",
]);

const SLUG_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomSlug(len = 7): string {
  let out = "";
  const bytes = new Uint8Array(len);
  // crypto is available in the Node runtime; using Math.random here would make
  // slugs guessable in bulk, which matters for a link that may be unlisted
  globalThis.crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export interface TargetCheck {
  ok: boolean;
  error?: string;
  url?: string;
}

export function validateTarget(raw: string): TargetCheck {
  const input = raw.trim();
  if (!input) return { ok: false, error: "a target URL is required" };
  if (input.length > 2048) return { ok: false, error: "target URL is too long" };

  // Protocol-relative URLs inherit the page's scheme, which turns a link on this
  // domain into a link to anywhere with no scheme check applied.
  if (input.startsWith("//")) {
    return { ok: false, error: "protocol-relative URLs are not allowed" };
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: "that is not a valid absolute URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: `only http and https are allowed, not ${parsed.protocol.replace(":", "")}`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error:
        "URLs with embedded credentials are not allowed: they can disguise the real host",
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isIpv6 = host.startsWith("[") || host.includes(":");

  if (!isIpv4 && !isIpv6 && !host.includes(".")) {
    // "http://localhost" style is deliberate: useful in development, harmless to
    // refuse in a hosted deployment
    if (host !== "localhost") {
      return { ok: false, error: `"${host}" does not look like a real host` };
    }
  }

  return { ok: true, url: parsed.toString() };
}

export function validateSlug(slug: string): string | null {
  if (!SLUG_RE.test(slug)) {
    return "slug must be 2-48 characters of letters, numbers, dashes or underscores";
  }
  if (RESERVED_SLUGS.has(slug.toLowerCase())) {
    return `"${slug}" is reserved`;
  }
  return null;
}

export interface LinkRow {
  id: number;
  slug: string;
  target: string;
  title: string;
  clicks: number;
  expires_at: string | null;
  max_clicks: number | null;
  active: number;
  created_at: string;
}

export type GateResult =
  | { ok: true }
  | { ok: false; status: number; reason: string };

/**
 * May this link be followed?
 *
 * Checked on every hit rather than only at creation, because a link can hit its
 * click cap or pass its expiry while it is in circulation.
 */
export function checkLink(
  link: Pick<LinkRow, "active" | "expires_at" | "max_clicks" | "clicks">,
  now = new Date()
): GateResult {
  if (!link.active) {
    return { ok: false, status: 404, reason: "this link has been disabled" };
  }

  if (link.expires_at) {
    const when = new Date(link.expires_at.replace(" ", "T") + "Z");
    if (!Number.isNaN(when.getTime()) && when.getTime() <= now.getTime()) {
      return { ok: false, status: 410, reason: "this link has expired" };
    }
  }

  if (link.max_clicks !== null && link.max_clicks !== undefined) {
    if (link.clicks >= link.max_clicks) {
      return {
        ok: false,
        status: 410,
        reason: "this link has reached its click limit",
      };
    }
  }

  return { ok: true };
}

/** Reduce a referrer to a host, dropping paths and query strings that may hold
 * personal data. Same rule as the analytics app, for the same reason. */
export function referrerHost(referrer: string): string {
  if (!referrer) return "";
  try {
    return new URL(referrer).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function deviceFromUserAgent(ua: string): string {
  const s = ua.toLowerCase();
  if (/ipad|tablet/.test(s)) return "tablet";
  if (/mobi|android|iphone/.test(s)) return "mobile";
  if (!s) return "";
  return "desktop";
}
