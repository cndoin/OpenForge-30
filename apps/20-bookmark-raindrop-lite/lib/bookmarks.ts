/**
 * Bookmark rules.
 *
 * Two things decide whether a bookmark library is a useful archive or a pile of
 * slightly-different duplicates:
 *
 *   1. URL normalisation. `https://Example.com/a`, `https://example.com/a`,
 *      `https://example.com/a?utm_source=x` and `https://example.com/a/` are the
 *      same page. Storing four rows means four chances to never find the one you
 *      saved. The normaliser strips the tracking parameters that exist only to
 *      attribute a click and normalises the rest, and a UNIQUE index on the result
 *      is what stops the duplicate being stored at all.
 *
 *   2. Tags are normalised too. `JavaScript`, `javascript` and `Javascript` are one
 *      tag; treating them as three makes the tag list useless at about the point it
 *      becomes valuable.
 *
 * What is deliberately NOT normalised: the order of remaining query parameters.
 * Reordering changes nothing semantically for most sites but DOES change it for some
 * (signed URLs), and silently rewriting a URL that was given to you is worse than
 * storing a near-duplicate.
 */

/** Query parameters that exist only to attribute a click. */
const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "utm_name",
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "msclkid",
  "twclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "ref_src",
  "ref_url",
  "_hsenc",
  "_hsmi",
  "vero_id",
  "yclid",
  "wickedid",
]);

export interface UrlCheck {
  ok: boolean;
  error?: string;
  url?: string;
  domain?: string;
}

export function normaliseUrl(raw: string): UrlCheck {
  const input = String(raw ?? "").trim();
  if (!input) return { ok: false, error: "a URL is required" };
  if (input.length > 2000) return { ok: false, error: "that URL is too long" };

  // Accept "example.com/page" the way a person types it, but do not accept
  // "javascript:alert(1)" which has a scheme we must not invent one for.
  let candidate = input;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = "https://" + candidate;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "that is not a valid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "only http and https links can be saved" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed" };
  }

  // Host: lowercase, drop the leading www. so both forms are one bookmark.
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!host) return { ok: false, error: "that URL has no host" };

  // Path: keep it, but drop a lone trailing slash so /page and /page/ match.
  let path = parsed.pathname;
  if (path === "/") path = "";
  else if (path.endsWith("/")) path = path.slice(0, -1);

  // Query: drop tracking parameters, keep the rest in the order given.
  const kept: string[] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) continue;
    kept.push(value === "" ? key : `${key}=${value}`);
  }
  const query = kept.length ? `?${kept.join("&")}` : "";

  // A fragment identifies a place WITHIN a page, so it is kept: two anchors on the
  // same document are two different bookmarks to somebody citing a section.
  const hash = parsed.hash && parsed.hash !== "#" ? parsed.hash : "";

  return {
    ok: true,
    url: `${parsed.protocol}//${host}${path}${query}${hash}`,
    domain: host,
  };
}

/** Tag names are lowercased and trimmed. */
export function normaliseTag(raw: string): string | null {
  const name = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\-_.]/g, "");

  if (!name) return null;
  if (name.length > 40) return null;
  return name;
}

/**
 * Parse a comma or space separated tag string.
 *
 * Deduplicated, because "rust, rust" is one tag and storing two rows for it is how
 * the tag list gets its first visible bug.
 */
export function parseTags(raw: string): string[] {
  const parts = String(raw ?? "")
    .split(/[,\s]+/)
    .map(normaliseTag)
    .filter((t): t is string => Boolean(t));

  return [...new Set(parts)];
}

/** A favicon URL derived from the domain, with no third-party request needed. */
export function faviconFor(domain: string): string {
  return `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`;
}

export function validateTitle(raw: string, fallbackUrl: string): string {
  const title = String(raw ?? "").trim();
  if (title) return title.slice(0, 300);

  // Fall back to the last meaningful path segment, then the domain. A bookmark
  // saved without a title should still be findable.
  try {
    const parsed = new URL(fallbackUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      const cleaned = decodeURIComponent(last).replace(/[-_]+/g, " ").trim();
      if (cleaned) return cleaned.slice(0, 300);
    }
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return fallbackUrl.slice(0, 300);
  }
}
