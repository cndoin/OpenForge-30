import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Demo-data generator. Deliberately NOT part of the ingest path.
 *
 * The first version of this app had the "generate traffic" button post to
 * /api/event with an extra _at field, expecting the ingest endpoint to honour it.
 * Ingest correctly ignores client-supplied timestamps -- otherwise anyone who can
 * reach a public beacon endpoint could fabricate months of history for a site they
 * do not own -- so every generated pageview landed at "now" and the chart showed
 * one bar at the right edge.
 *
 * The fix is to separate the two concerns rather than to weaken ingest:
 *
 *   /api/event  - untrusted, public, CORS-open, timestamps always server-side
 *   /api/seed   - local, no CORS headers, no auth, explicitly labelled demo data
 *
 * /api/seed is not meant to face the internet. It is bound to the assumption that
 * this app runs on localhost for one person, which is what the whole repository
 * promises. If that assumption is broken, this endpoint is one of the things that
 * has to be removed first, and saying so here is more useful than a warning in
 * the README that nobody reads.
 */

const PATHS = ["/", "/pricing", "/blog/why-we-built-this", "/docs", "/about", "/changelog"];
const REFERRERS = [
  "",
  "news.ycombinator.com",
  "google.com",
  "x.com",
  "reddit.com",
  "github.com",
];
const DEVICES = ["desktop", "desktop", "desktop", "mobile", "mobile", "tablet"];
const BROWSERS = ["Chrome", "Chrome", "Safari", "Firefox", "Edge"];
const COUNTRIES = ["US", "US", "DE", "JP", "GB", "FR", "CA", "NL"];

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ site_id?: number; days?: number; count?: number }>(
      req
    );

    const siteId = Number(body.site_id);
    if (!Number.isInteger(siteId)) return badRequest("site_id is required");

    const days = Math.min(Math.max(Number(body.days ?? 30), 1), 365);
    const count = Math.min(Math.max(Number(body.count ?? 400), 1), 20000);

    const d = db();
    const site = d.prepare("SELECT id, domain FROM sites WHERE id = ?").get(siteId) as
      | { id: number; domain: string }
      | undefined;
    if (!site) return notFound("site not found");

    // A pool of visitors who come back, which is what makes the returning-visitor
    // number meaningful. A pool of one-off ids would make every visit "new".
    const poolSize = Math.max(20, Math.floor(count / 6));
    const visitors: string[] = [];
    for (let i = 0; i < poolSize; i++) visitors.push("seed-" + i);

    const now = Date.now();
    const insert = d.prepare(
      `INSERT INTO pageviews (site_id, path, referrer, country, device, browser, is_new, visitor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // Seed a tail OLDER than the reporting window, and give a share of the
    // visitors their first visit in that tail.
    //
    // Without this, every visitor is first seen inside the window, so "new"
    // equals "visitors" and "returning" is 0 -- arithmetically correct and
    // useless as a demo, because the one number a reader looks at to judge
    // whether the tool works is the one that reads zero. A dashboard whose
    // screenshot shows "83 visitors / 83 new / 0 returning" looks broken even
    // when it is exactly right.
    const tailDays = Math.max(3, Math.round(days * 0.5));
    const insertTail = d.prepare(
      `INSERT INTO pageviews (site_id, path, referrer, country, device, browser, is_new, visitor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );

    const seedTx = d.transaction(() => {
      // visitors already given a visit in the pre-window tail, so their in-window
      // rows must not be marked new
      const seen = new Set<string>();

      // half the pool gets an earlier history, so they are returning visitors
      const half = Math.floor(visitors.length / 2);
      for (let i = 0; i < half; i++) {
        const prior = 1 + Math.floor(Math.random() * tailDays);
        const at = new Date(now - (days + prior) * 86400_000 - Math.random() * 86400_000);
        insertTail.run(
          site.id,
          pick(PATHS),
          pick(REFERRERS),
          pick(COUNTRIES),
          pick(DEVICES),
          pick(BROWSERS),
          visitors[i],
          at.toISOString().replace("T", " ").slice(0, 19)
        );
        seen.add(visitors[i]);
      }

      for (let i = 0; i < count; i++) {
        // sqrt skew: many recent days, fewer old ones, so the chart has a
        // believable shape rather than a uniform block
        const ageDays = Math.floor(Math.sqrt(Math.random()) * days);
        const at = new Date(
          now - ageDays * 86400_000 - Math.floor(Math.random() * 86400_000)
        );
        const visitor = pick(visitors);
        // only the first row for a visitor inside the window is "new"; everyone
        // who already has history above starts as returning
        const isNew = i < half || seen.has(visitor) ? 0 : 1;
        seen.add(visitor);

        insert.run(
          site.id,
          pick(PATHS),
          pick(REFERRERS),
          pick(COUNTRIES),
          pick(DEVICES),
          pick(BROWSERS),
          isNew,
          visitor,
          at.toISOString().replace("T", " ").slice(0, 19)
        );
      }
    });
    seedTx();

    const total = d
      .prepare("SELECT COUNT(*) AS n FROM pageviews WHERE site_id = ?")
      .get(site.id) as { n: number };

    return NextResponse.json({ ok: true, added: count, total: total.n });
  } catch (err) {
    return handle(err);
  }
}
