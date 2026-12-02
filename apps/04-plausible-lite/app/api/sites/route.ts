import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sites = db()
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM pageviews p WHERE p.site_id = s.id) AS views
         FROM sites s ORDER BY s.id ASC`
      )
      .all();
    return NextResponse.json({ sites });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ domain?: string; timezone?: string }>(req);
    let domain = (body.domain ?? "").trim().toLowerCase();
    if (!domain) return badRequest("domain is required");
    if (domain.length > 253) return badRequest("domain too long");

    // Accept a full URL and reduce it to a host, because people paste URLs.
    // Use the URL parser rather than a regex: it handles ports, credentials and
    // IPv6 literals that a hand-rolled pattern gets wrong.
    if (/^[a-z]+:\/\//i.test(domain)) {
      try {
        domain = new URL(domain).hostname;
      } catch {
        return badRequest("could not read a host from that URL");
      }
    }
    domain = domain.replace(/^www\./, "");

    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
      return badRequest("that does not look like a domain");
    }

    const d = db();
    const existing = d
      .prepare("SELECT id FROM sites WHERE domain = ?")
      .get(domain);
    if (existing) return badRequest("that site is already tracked");

    const info = d
      .prepare("INSERT INTO sites (domain, timezone) VALUES (?, ?)")
      .run(domain, String(body.timezone ?? "UTC"));

    const site = d.prepare("SELECT * FROM sites WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ site }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
