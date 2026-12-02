/**
 * Changelog rules.
 *
 * A changelog widget is embedded as a script tag on somebody else's site, which means
 * three things that a normal app does not have to think about:
 *
 *   1. DRAFTS MUST NEVER LEAK. The public endpoint serves whatever is not yet released if
 *      the filter is written as "status != 'archived'" instead of "status = 'published'".
 *      One mistake here publishes an unfinished announcement to a customer's homepage.
 *      The filter is a positive allow-list, and there is a test that creates a draft and
 *      asserts the public feed does not contain it.
 *
 *   2. THE EMBED IS A SCRIPT ON A THIRD-PARTY PAGE. The payload is JSON fetched from this
 *      app and rendered into the host page's DOM. Every string in it is attacker-adjacent
 *      text, so the widget build escapes it. The embed itself carries a pinned origin so a
 *      host page cannot be tricked into loading a different one.
 *
 *   3. CORS IS PART OF THE PRODUCT. A widget that cannot be fetched cross-origin does not
 *      work at all, so the public read endpoint answers CORS -- and only the public read
 *      endpoint. Writes stay same-origin.
 */

export const ENTRY_KINDS = ["major", "minor", "patch", "fix"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_STATUSES = ["draft", "published"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export function validateKind(raw: unknown): EntryKind {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((ENTRY_KINDS as readonly string[]).includes(value)) return value as EntryKind;
  return "minor";
}

export function validateStatus(raw: unknown): EntryStatus {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((ENTRY_STATUSES as readonly string[]).includes(value)) return value as EntryStatus;
  return "draft";
}

/** A slug for a feed, unique per installation. */
export function slugify(name: string): string {
  const slug = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return slug || "changelog";
}

export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/**
 * Parse the body into blocks.
 *
 * A changelog is written in short paragraphs and bullet lists, nothing more. Rendering is
 * done from these blocks as TEXT, so no markup from an author ever reaches the DOM as
 * markup -- which is what makes a widget safe to embed on somebody else's site.
 */
export interface Block {
  type: "heading" | "bullet" | "paragraph";
  text: string;
}

export function parseBody(body: string): Block[] {
  const blocks: Block[] = [];
  const lines = String(body ?? "").split("\n");

  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length) {
      blocks.push({ type: "paragraph", text: paragraph.join(" ").trim() });
      paragraph = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flush();
      continue;
    }

    if (/^#{1,6}\s+/.test(line)) {
      flush();
      blocks.push({ type: "heading", text: line.replace(/^#{1,6}\s+/, "").trim() });
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      flush();
      blocks.push({ type: "bullet", text: line.replace(/^[-*+]\s+/, "").trim() });
      continue;
    }

    paragraph.push(line);
  }

  flush();
  return blocks.filter((b) => b.text.length > 0);
}

/** Escape a string for safe interpolation into an HTML attribute or text node. */
export function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface PublicEntry {
  id: number;
  title: string;
  body: string;
  kind: string;
  published_at: string | null;
  blocks: Block[];
  reactions: { emoji: string; count: number }[];
}

export interface FeedMeta {
  name: string;
  slug: string;
  description: string;
  accent: string;
}

/**
 * Build the embeddable script.
 *
 * This is a real, self-contained widget: it fetches the public JSON from `origin` and
 * renders it into a container it creates. Every value is escaped, and the origin is baked
 * in rather than read from the page, so a host page cannot redirect the widget at a
 * different API.
 */
export function buildEmbedScript(origin: string, meta: FeedMeta): string {
  const safeOrigin = JSON.stringify(String(origin).replace(/\/+$/, ""));
  const safeSlug = JSON.stringify(meta.slug);

  return `(function () {
  var ORIGIN = ${safeOrigin};
  var SLUG = ${safeSlug};

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function badge(kind) {
    var colours = {
      major: "#7c3aed",
      minor: "#2563eb",
      patch: "#059669",
      fix: "#d97706"
    };
    var colour = colours[kind] || colours.minor;
    return '<span style="display:inline-block;padding:1px 6px;border-radius:4px;' +
      'font-size:10px;letter-spacing:.04em;text-transform:uppercase;' +
      'background:' + colour + '22;color:' + colour + '">' +
      escapeHtml(kind) + '</span>';
  }

  function renderBlock(block) {
    if (block.type === "heading") {
      return '<h4 style="margin:12px 0 4px;font-size:13px;font-weight:600">' +
        escapeHtml(block.text) + '</h4>';
    }
    if (block.type === "bullet") {
      return '<li style="margin:2px 0 2px 16px;font-size:13px;line-height:19px">' +
        escapeHtml(block.text) + '</li>';
    }
    return '<p style="margin:6px 0;font-size:13px;line-height:19px">' +
      escapeHtml(block.text) + '</p>';
  }

  function entryHtml(entry) {
    var date = entry.published_at
      ? new Date(entry.published_at).toISOString().slice(0, 10)
      : "";
    var blocks = (entry.blocks || []).map(renderBlock).join("");
    return '<article style="padding:14px 0;border-bottom:1px solid #e5e7eb">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">' +
        badge(entry.kind) +
        '<span style="font-size:11px;color:#6b7280">' + escapeHtml(date) + '</span>' +
      '</div>' +
      '<h3 style="margin:0 0 4px;font-size:15px;font-weight:600">' +
        escapeHtml(entry.title) + '</h3>' +
      blocks +
      '</article>';
  }

  function mount(payload) {
    var target = document.getElementById("openforge-changelog-" + SLUG);
    if (!target) return;

    var entries = (payload.entries || []).map(entryHtml).join("");
    var empty = '<p style="font-size:13px;color:#6b7280">No releases yet.</p>';

    target.innerHTML =
      '<div style="font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;color:#111827">' +
        '<h2 style="margin:0 0 2px;font-size:17px;font-weight:700">' +
          escapeHtml(payload.feed.name) + '</h2>' +
        (payload.feed.description
          ? '<p style="margin:0 0 8px;font-size:12px;color:#6b7280">' +
            escapeHtml(payload.feed.description) + '</p>'
          : '') +
        (entries || empty) +
      '</div>';
  }

  var url = ORIGIN + "/api/public/" + encodeURIComponent(SLUG);

  fetch(url, { credentials: "omit" })
    .then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    })
    .then(mount)
    .catch(function (error) {
      var target = document.getElementById("openforge-changelog-" + SLUG);
      if (target) {
        target.innerHTML =
          '<p style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:13px;color:#b91c1c">' +
          "Could not load the changelog.</p>";
      }
      if (window.console) console.error("[openforge-changelog]", error);
    });
})();`;
}

/** The one-line snippet a customer pastes into their site. */
export function buildEmbedSnippet(origin: string, meta: FeedMeta): string {
  const base = String(origin).replace(/\/+$/, "");
  return [
    `<div id="openforge-changelog-${meta.slug}"></div>`,
    `<script src="${base}/api/embed/${meta.slug}" async></script>`,
  ].join("\n");
}

/** A published entry's date, defaulting to now. */
export function normalisePublishedAt(raw: unknown, status: EntryStatus): string | null {
  if (status !== "published") return null;

  const text = String(raw ?? "").trim();
  if (!text) return new Date().toISOString();

  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return new Date().toISOString();
  return new Date(ms).toISOString();
}
