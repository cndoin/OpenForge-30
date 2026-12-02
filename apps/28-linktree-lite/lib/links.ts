/**
 * Bio-link page rules.
 *
 * A link-in-bio page is a list of URLs that OTHER PEOPLE will click. That makes it
 * different from a bookmark manager in one important way: a bad URL here is not a
 * nuisance to its owner, it is an attack on every visitor. Three things follow.
 *
 *   1. THE URL SCHEME IS THE ATTACK SURFACE. `javascript:alert(document.cookie)` in an
 *      href runs in the visitor's browser on this page's origin. `data:text/html,...` is
 *      a fresh document that can phish. Both are refused, and the check is on the PARSED
 *      protocol, not on a string prefix -- ` java\nscript:` and `JaVaScRiPt:` both get
 *      parsed by the browser and both must be refused.
 *
 *   2. target="_blank" LEAKS THE OPENER. Without rel="noopener" the opened page can read
 *      window.opener and navigate this page somewhere else. The UI always sets it, and
 *      there is a test that asserts the attribute is present on every outbound link.
 *
 *   3. CLICKS ARE COUNTED ON THE SERVER. A counter incremented in the browser is a number
 *      somebody can set to anything; it also misses every visitor with JS disabled. The
 *      redirect endpoint records the click and then issues the redirect, so the count and
 *      the navigation cannot disagree.
 */

export const THEMES = ["midnight", "paper", "sunset", "forest"] as const;
export type Theme = (typeof THEMES)[number];

export const ICONS = [
  "link",
  "github",
  "twitter",
  "youtube",
  "linkedin",
  "mail",
  "shop",
  "book",
  "music",
  "podcast",
  "code",
  "rss",
] as const;

export const NETWORKS = [
  "github",
  "twitter",
  "youtube",
  "linkedin",
  "mastodon",
  "bluesky",
  "instagram",
  "tiktok",
] as const;

export function validateTheme(raw: unknown): Theme {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((THEMES as readonly string[]).includes(value)) return value as Theme;
  return "midnight";
}

export function validateIcon(raw: unknown): string {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((ICONS as readonly string[]).includes(value)) return value;
  return "link";
}

export function validateNetwork(raw: unknown): string {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((NETWORKS as readonly string[]).includes(value)) return value;
  return "";
}

/** Slugs are user-visible identifiers, so they are restricted and cannot collide. */
export function slugify(raw: string): string {
  const slug = String(raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "page";
}

export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export interface UrlCheck {
  ok: boolean;
  error?: string;
  url?: string;
}

/**
 * Validate an outbound link.
 *
 * Deliberately strict: http, https and mailto only. Anything else -- javascript:, data:,
 * vbscript:, file:, blob: -- is refused, and the check is on the parsed protocol so
 * casing, leading whitespace and embedded newlines cannot smuggle a scheme through.
 */
export function validateOutbound(raw: string): UrlCheck {
  const input = String(raw ?? "").trim();

  if (!input) return { ok: false, error: "a URL is required" };
  if (input.length > 2000) return { ok: false, error: "that URL is too long" };

  // A leading "//" is protocol-relative: the browser supplies the scheme, which is
  // exactly the ambiguity we do not want.
  if (input.startsWith("//")) {
    return { ok: false, error: "protocol-relative URLs are not allowed" };
  }

  // Accept a bare domain the way a person types it, but only when there is no scheme at
  // all. "javascript:..." has a scheme and must not be rewritten into a valid URL.
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input);
  const candidate = hasScheme ? input : `https://${input}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "that is not a valid URL" };
  }

  const protocol = parsed.protocol.toLowerCase();

  if (protocol === "mailto:") {
    // mailto: with no address is a dead link
    const address = candidate.slice("mailto:".length).trim();
    if (!address) return { ok: false, error: "that mailto link has no address" };
    return { ok: true, url: candidate };
  }

  if (protocol !== "http:" && protocol !== "https:") {
    return {
      ok: false,
      error: `only http, https and mailto links are allowed (got "${protocol}")`,
    };
  }

  if (!parsed.hostname) return { ok: false, error: "that URL has no host" };

  return { ok: true, url: parsed.toString() };
}

/** The URL a visitor is sent to, or null when the stored value is not safe to use. */
export function safeRedirectTarget(raw: string): string | null {
  const check = validateOutbound(raw);
  return check.ok ? check.url! : null;
}

/** Truncate a referrer for storage without storing a full URL with query strings. */
export function normaliseReferrer(raw: string): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    // Storing only the host keeps third-party query strings (which can contain tokens)
    // out of the analytics table.
    return parsed.hostname.slice(0, 120);
  } catch {
    return "";
  }
}

export interface ThemeSpec {
  name: Theme;
  background: string;
  card: string;
  cardHover: string;
  text: string;
  muted: string;
  border: string;
  button: string;
  buttonText: string;
}

export const THEME_SPECS: Record<Theme, ThemeSpec> = {
  midnight: {
    name: "midnight",
    background: "#0b0e13",
    card: "#141a24",
    cardHover: "#1b2331",
    text: "#e6edf7",
    muted: "#8b9ab1",
    border: "#232c3b",
    button: "#16202e",
    buttonText: "#dbe6f5",
  },
  paper: {
    name: "paper",
    background: "#faf8f5",
    card: "#ffffff",
    cardHover: "#f3efe8",
    text: "#1f2430",
    muted: "#6b7280",
    border: "#e5e0d8",
    button: "#ffffff",
    buttonText: "#1f2430",
  },
  sunset: {
    name: "sunset",
    background: "#1a1020",
    card: "#2a1830",
    cardHover: "#361f3d",
    text: "#ffe8d6",
    muted: "#c9a0b5",
    border: "#442a4d",
    button: "#2a1830",
    buttonText: "#ffe8d6",
  },
  forest: {
    name: "forest",
    background: "#0c1410",
    card: "#14211a",
    cardHover: "#1b2c22",
    text: "#dfeee4",
    muted: "#8aa89a",
    border: "#22362b",
    button: "#14211a",
    buttonText: "#dfeee4",
  },
};

/** Escape text for interpolation into an attribute or text node. */
export function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build the public page as a standalone HTML document.
 *
 * WHY SERVER-RENDERED HTML rather than the Next page component: a link-in-bio page is
 * what search engines and social unfurlers read, and it is the one page here that a
 * stranger's crawler must be able to parse without running JavaScript. Rendering it as a
 * string also makes the escaping explicit at every interpolation.
 */
export function renderPublicPage(input: {
  title: string;
  bio: string;
  theme: Theme;
  avatarUrl: string;
  links: { label: string; url: string; icon: string; id: number }[];
  socials: { network: string; url: string }[];
}): string {
  const spec = THEME_SPECS[input.theme] ?? THEME_SPECS.midnight;

  const links = input.links
    .map((link) => {
      const target = safeRedirectTarget(link.url);
      if (!target) return "";
      // The click goes through this app so the count is recorded, and the count cannot
      // disagree with the navigation because one request does both.
      return `<a class="link" href="/api/go/${link.id}" rel="noopener noreferrer nofollow" target="_blank">
        <span class="icon">${escapeHtml(link.icon.slice(0, 1).toUpperCase())}</span>
        <span class="label">${escapeHtml(link.label)}</span>
      </a>`;
    })
    .filter(Boolean)
    .join("\n");

  const socials = input.socials
    .map((social) => {
      const target = safeRedirectTarget(social.url);
      if (!target) return "";
      return `<a class="social" href="${escapeHtml(target)}" rel="noopener noreferrer nofollow" target="_blank" title="${escapeHtml(social.network)}">${escapeHtml(social.network.slice(0, 2).toUpperCase())}</a>`;
    })
    .filter(Boolean)
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.title)}</title>
<meta name="description" content="${escapeHtml(input.bio.slice(0, 160))}" />
<meta property="og:title" content="${escapeHtml(input.title)}" />
<meta property="og:description" content="${escapeHtml(input.bio.slice(0, 160))}" />
<style>
  :root { color-scheme: ${input.theme === "paper" ? "light" : "dark"}; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background: ${spec.background};
    color: ${spec.text};
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    display: flex;
    justify-content: center;
    padding: 32px 16px 64px;
  }
  main { width: 100%; max-width: 380px; }
  .avatar {
    width: 76px; height: 76px; border-radius: 50%;
    margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;
    background: ${spec.card}; border: 1px solid ${spec.border};
    font-size: 28px; font-weight: 600; color: ${spec.muted};
    overflow: hidden;
  }
  .avatar img { width: 100%; height: 100%; object-fit: cover; }
  h1 { margin: 0 0 6px; font-size: 19px; font-weight: 650; text-align: center; }
  .bio { margin: 0 auto 22px; font-size: 13px; line-height: 20px; color: ${spec.muted}; text-align: center; max-width: 300px; }
  .links { display: flex; flex-direction: column; gap: 10px; }
  .link {
    display: flex; align-items: center; gap: 10px;
    padding: 13px 16px; border-radius: 10px;
    background: ${spec.button}; border: 1px solid ${spec.border};
    color: ${spec.buttonText}; text-decoration: none;
    font-size: 14px; font-weight: 550;
    transition: background 120ms ease, transform 120ms ease;
  }
  .link:hover { background: ${spec.cardHover}; transform: translateY(-1px); }
  .icon {
    width: 20px; height: 20px; border-radius: 5px; flex: 0 0 auto;
    display: flex; align-items: center; justify-content: center;
    background: ${spec.card}; color: ${spec.muted};
    font-size: 10px; font-weight: 700;
  }
  .label { flex: 1; text-align: center; }
  .socials { display: flex; justify-content: center; gap: 10px; margin-top: 26px; }
  .social {
    width: 32px; height: 32px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    background: ${spec.card}; color: ${spec.muted};
    text-decoration: none; font-size: 10px; font-weight: 700;
    border: 1px solid ${spec.border};
  }
  .social:hover { color: ${spec.text}; }
  .footer { margin-top: 30px; text-align: center; font-size: 10px; color: ${spec.muted}; opacity: .6; }
  .empty { text-align: center; font-size: 13px; color: ${spec.muted}; padding: 24px 0; }
</style>
</head>
<body>
<main>
  <div class="avatar">${
    input.avatarUrl
      ? `<img src="${escapeHtml(input.avatarUrl)}" alt="" />`
      : escapeHtml((input.title || "?").slice(0, 1).toUpperCase())
  }</div>
  <h1>${escapeHtml(input.title)}</h1>
  ${input.bio ? `<p class="bio">${escapeHtml(input.bio)}</p>` : ""}
  <div class="links">
    ${links || `<p class="empty">No links yet.</p>`}
  </div>
  ${socials ? `<div class="socials">${socials}</div>` : ""}
  <p class="footer">Self-hosted with OpenForge-30</p>
</main>
</body>
</html>`;
}
