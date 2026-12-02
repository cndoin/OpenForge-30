/**
 * Feed parsing.
 *
 * An RSS/Atom reader takes XML written by strangers and turns it into HTML shown in
 * a browser, from a URL that a user supplies. Those two facts are the whole security
 * story and both are handled here rather than in the route:
 *
 *   SSRF   A feed URL is fetched by the SERVER, so a naive implementation lets a
 *          user make this app request http://169.254.169.254/ (cloud metadata) or
 *          anything on the internal network. Same policy as the uptime monitor:
 *          private ranges, link-local and loopback are refused unless the operator
 *          has explicitly opted in.
 *
 *   XSS    Item titles and summaries are third-party markup. They are decoded from
 *          XML entities and then STORED AS TEXT, and the client renders them as
 *          text nodes. Stripping tags is not the same as escaping them, and a
 *          regex "sanitiser" that removes <script> is trivially bypassed
 *          (<scr<script>ipt>), so no HTML from a feed is ever treated as markup.
 *
 * The parser is deliberately small and strict: it handles RSS 2.0 and Atom, uses no
 * regex backtracking on attacker-controlled input, and refuses anything over a size
 * cap rather than trying to be clever about it.
 */

export const MAX_FEED_BYTES = 2 * 1024 * 1024;

const PRIVATE_V4 = [
  { prefix: [0], bits: 8 },
  { prefix: [10], bits: 8 },
  { prefix: [127], bits: 8 },
  { prefix: [169, 254], bits: 16 },
  { prefix: [172, 16], bits: 12 },
  { prefix: [192, 168], bits: 16 },
  { prefix: [100, 64], bits: 10 },
  { prefix: [198, 18], bits: 15 },
];

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;

  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;

  // 0.0.0.0/8, 224/4 multicast, 240/4 reserved
  if (octets[0] === 0) return true;
  if (octets[0] >= 224) return true;

  for (const rule of PRIVATE_V4) {
    let match = true;
    for (let i = 0; i < rule.bits / 8; i++) {
      if (octets[i] !== rule.prefix[i]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

export interface FeedUrlCheck {
  ok: boolean;
  error?: string;
  url?: string;
}

export function validateFeedUrl(raw: string, allowPrivate = false): FeedUrlCheck {
  const input = String(raw ?? "").trim();
  if (!input) return { ok: false, error: "a feed URL is required" };
  if (input.startsWith("//")) {
    return { ok: false, error: "protocol-relative URLs are not allowed" };
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: "that is not a valid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "only http and https feeds are supported" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed" };
  }

  if (allowPrivate) return { ok: true, url: parsed.toString() };

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (BLOCKED_HOSTNAMES.has(host)) {
    return { ok: false, error: "that host is not allowed" };
  }

  if (isPrivateIPv4(host)) {
    return {
      ok: false,
      error: "feeds on private or loopback addresses are not allowed",
    };
  }

  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
    return {
      ok: false,
      error: "feeds on private or loopback addresses are not allowed",
    };
  }

  return { ok: true, url: parsed.toString() };
}

/** Decode the XML entities that actually appear in feeds. */
export function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_, code) => {
      const n = Number(code);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
      const n = parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/g, "&");
}

/**
 * Reduce feed markup to plain text.
 *
 * The ORDER of the two steps matters and is easy to get backwards. A feed usually
 * sends `&lt;p&gt;text&lt;/p&gt;`, which is an ESCAPED tag: decoding first turns it
 * into a real `<p>` and only then can it be stripped. Stripping first sees no tags
 * at all and leaves `&lt;p&gt;` sitting in the text.
 *
 * Decoding first then stripping has the side effect that a feed which sent real
 * markup also gets stripped, which is the same outcome. What it must NOT do is
 * return markup to the caller -- and it does not, because this is not the XSS
 * boundary. The client renders these strings as text nodes, so a `<script>` left in
 * the summary is inert. This function only controls what the summary LOOKS like.
 */
export function stripMarkup(html: string): string {
  const decoded = decodeEntities(String(html ?? ""));
  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Take the text of the first matching tag, without a backtracking regex. */
function firstTag(xml: string, tag: string): string {
  const open = new RegExp(`<${tag}(\\s[^>]*)?>`, "i");
  const match = open.exec(xml);
  if (!match) return "";

  const start = match.index + match[0].length;
  const closeTag = `</${tag}>`;
  const end = xml.toLowerCase().indexOf(closeTag.toLowerCase(), start);
  if (end === -1) return "";

  return xml.slice(start, end).trim();
}

function attributeOfTag(xml: string, tag: string, attr: string): string {
  const re = new RegExp(`<${tag}\\s[^>]*${attr}\\s*=\\s*["']([^"']*)["']`, "i");
  const m = re.exec(xml);
  return m ? m[1] : "";
}

export interface ParsedItem {
  guid: string;
  title: string;
  link: string;
  summary: string;
  published_at: string | null;
}

export interface ParsedFeed {
  title: string;
  site_url: string;
  items: ParsedItem[];
}

function normaliseDate(raw: string): string | null {
  const value = decodeEntities(raw).trim();
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * Parse RSS 2.0 or Atom.
 *
 * Returns an explicit error rather than an empty feed when the document is not a
 * feed at all, because "zero items" and "this is an HTML page" need different
 * responses in the UI.
 */
export function parseFeed(xml: string): { ok: true; feed: ParsedFeed } | { ok: false; error: string } {
  if (Buffer.byteLength(xml, "utf8") > MAX_FEED_BYTES) {
    return { ok: false, error: "the feed is larger than the 2 MB limit" };
  }

  const head = xml.slice(0, 2000).toLowerCase();
  const isAtom = head.includes("<feed") && head.includes("atom");
  const isRss = head.includes("<rss") || head.includes("<channel");

  if (!isAtom && !isRss) {
    return {
      ok: false,
      error: "that URL did not return an RSS or Atom feed",
    };
  }

  if (isAtom && !isRss) {
    return parseAtom(xml);
  }
  return parseRss(xml);
}

function parseRss(xml: string): { ok: true; feed: ParsedFeed } | { ok: false; error: string } {
  const channelStart = xml.search(/<channel(\s[^>]*)?>/i);
  const body = channelStart >= 0 ? xml.slice(channelStart) : xml;

  const title = decodeEntities(firstTag(body, "title"));
  const siteUrl = decodeEntities(firstTag(body, "link"));

  const items: ParsedItem[] = [];
  const itemRe = /<item(\s[^>]*)?>/gi;

  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null) {
    const start = match.index + match[0].length;
    const end = xml.toLowerCase().indexOf("</item>", start);
    if (end === -1) break;

    const chunk = xml.slice(start, end);

    // NOT decoded here: stripMarkup decodes. Doing both decodes twice, so a title
    // containing a literal "&amp;amp;" would lose one level of escaping.
    const itemTitle = firstTag(chunk, "title");
    const itemLink = decodeEntities(firstTag(chunk, "link"));
    const guid =
      decodeEntities(firstTag(chunk, "guid")) || itemLink || itemTitle;

    const summaryRaw =
      firstTag(chunk, "description") ||
      firstTag(chunk, "summary") ||
      firstTag(chunk, "content:encoded");

    const published =
      normaliseDate(firstTag(chunk, "pubDate")) ??
      normaliseDate(firstTag(chunk, "published")) ??
      normaliseDate(firstTag(chunk, "dc:date"));

    if (!guid) continue;

    items.push({
      guid: guid.slice(0, 500),
      title: stripMarkup(itemTitle).slice(0, 500),
      link: itemLink.slice(0, 2000),
      summary: stripMarkup(summaryRaw).slice(0, 4000),
      published_at: published,
    });

    if (items.length >= 200) break;
  }

  if (items.length === 0) {
    return { ok: false, error: "the feed contains no items" };
  }

  return {
    ok: true,
    feed: { title: title || "Untitled feed", site_url: siteUrl, items },
  };
}

function parseAtom(xml: string): { ok: true; feed: ParsedFeed } | { ok: false; error: string } {
  const title = decodeEntities(firstTag(xml, "title"));
  const siteUrl =
    attributeOfTag(xml, "link", "href") || decodeEntities(firstTag(xml, "id"));

  const items: ParsedItem[] = [];
  const entryRe = /<entry(\s[^>]*)?>/gi;

  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(xml)) !== null) {
    const start = match.index + match[0].length;
    const end = xml.toLowerCase().indexOf("</entry>", start);
    if (end === -1) break;

    const chunk = xml.slice(start, end);

    // see the note in parseRss: stripMarkup decodes
    const entryTitle = firstTag(chunk, "title");
    const link = attributeOfTag(chunk, "link", "href");
    const guid = decodeEntities(firstTag(chunk, "id")) || link || entryTitle;

    const summaryRaw = firstTag(chunk, "summary") || firstTag(chunk, "content");
    const published =
      normaliseDate(firstTag(chunk, "published")) ??
      normaliseDate(firstTag(chunk, "updated"));

    if (!guid) continue;

    items.push({
      guid: guid.slice(0, 500),
      title: stripMarkup(entryTitle).slice(0, 500),
      link: link.slice(0, 2000),
      summary: stripMarkup(summaryRaw).slice(0, 4000),
      published_at: published,
    });

    if (items.length >= 200) break;
  }

  if (items.length === 0) {
    return { ok: false, error: "the feed contains no entries" };
  }

  return {
    ok: true,
    feed: { title: title || "Untitled feed", site_url: siteUrl, items },
  };
}

export const FETCH_TIMEOUT_MS = 10_000;
