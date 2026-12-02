import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Ingest endpoint, hit by the tracking script from a third-party origin.
 *
 * Three things matter here that are easy to get wrong:
 *
 * 1. CORS. The beacon comes from another site. Without
 *    Access-Control-Allow-Origin the browser drops the request and the analytics
 *    silently record nothing -- which looks like "no traffic" rather than "broken".
 *    A tracking endpoint is public by nature, so `*` is correct here; unlike the
 *    data endpoints, there is nothing behind an origin check to protect.
 *
 * 2. sendBeacon sends text/plain. A body parser that only accepts
 *    application/json would reject every real beacon. The payload is therefore
 *    read as text and parsed as JSON manually.
 *
 * 3. It must never 500. A visitor's browser cannot act on an analytics error,
 *    and an exception here would be noise in the site owner's console. Unknown
 *    sites and malformed bodies are accepted and ignored, with a 202.
 */

const ALLOWED_DEVICES = new Set(["desktop", "mobile", "tablet"]);

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

interface Payload {
  domain?: string;
  path?: string;
  referrer?: string;
  device?: string;
  browser?: string;
  country?: string;
  visitor_id?: string;
}

export async function POST(req: Request) {
  const headers = corsHeaders();
  try {
    const raw = await req.text();
    if (raw.length > 8192) {
      return NextResponse.json({ ok: false }, { status: 202, headers });
    }

    let payload: Payload;
    try {
      payload = JSON.parse(raw) as Payload;
    } catch {
      return NextResponse.json({ ok: false }, { status: 202, headers });
    }

    const domain = String(payload.domain ?? "")
      .trim()
      .toLowerCase()
      .replace(/^www\./, "");
    if (!domain) {
      return NextResponse.json({ ok: false }, { status: 202, headers });
    }

    const d = db();
    const site = d
      .prepare("SELECT id FROM sites WHERE domain = ?")
      .get(domain) as { id: number } | undefined;

    // An untracked domain is not an error: the script may be deployed before the
    // site is added, and returning 4xx would spam the visitor's console.
    if (!site) {
      return NextResponse.json({ ok: false }, { status: 202, headers });
    }

    const device = ALLOWED_DEVICES.has(String(payload.device))
      ? String(payload.device)
      : "desktop";

    // Referrer is reduced to a host. Storing full referring URLs would collect
    // query strings that often contain search terms or session tokens, which is
    // exactly the kind of over-collection a privacy-first analytics tool exists
    // to avoid.
    let referrer = "";
    const rawRef = String(payload.referrer ?? "");
    if (rawRef) {
      try {
        referrer = new URL(rawRef).hostname.replace(/^www\./, "");
      } catch {
        referrer = "";
      }
    }
    if (referrer === domain) referrer = "";

    const visitorId = String(payload.visitor_id ?? "").slice(0, 64);

    // "new visitor" is decided by whether this id has ever been seen for this
    // site, which is the same definition Plausible uses and is cheap here
    // because of the visitor index.
    const seen = visitorId
      ? d
          .prepare(
            "SELECT 1 FROM pageviews WHERE site_id = ? AND visitor_id = ? LIMIT 1"
          )
          .get(site.id, visitorId)
      : undefined;

    let path = String(payload.path ?? "/").slice(0, 512);
    if (!path.startsWith("/")) path = "/" + path;

    d.prepare(
      `INSERT INTO pageviews (site_id, path, referrer, country, device, browser, is_new, visitor_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      site.id,
      path,
      referrer,
      String(payload.country ?? "").slice(0, 2).toUpperCase(),
      device,
      String(payload.browser ?? "").slice(0, 40),
      seen ? 0 : 1,
      visitorId
    );

    return NextResponse.json({ ok: true }, { status: 202, headers });
  } catch (err) {
    // Even a database failure must not surface as a 500 to a visitor's browser.
    console.error("ingest failed", err);
    return NextResponse.json({ ok: false }, { status: 202, headers });
  }
}
