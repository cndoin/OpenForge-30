import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Aggregated stats for one site over the last N days.
 *
 * All aggregation happens in SQL. Doing it in JavaScript would mean pulling
 * every pageview into memory, which works for a demo and falls over on a site
 * with real traffic -- and the failure is gradual rather than obvious, which is
 * the worst kind.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const siteId = Number(id);
    if (!Number.isInteger(siteId)) return badRequest("bad site id");

    const url = new URL(req.url);
    const days = Math.min(Math.max(Number(url.searchParams.get("days") ?? 30), 1), 365);

    const d = db();
    const site = d.prepare("SELECT * FROM sites WHERE id = ?").get(siteId);
    if (!site) return notFound("site not found");

    const since = `-${days} days`;

    // Three figures, three queries, and one subtraction.
    //
    // The naive version of this was worse than wrong twice over. It aliased a
    // column `returning`, which is reserved in SQLite, so the query threw, the
    // route caught it and returned 500, and the dashboard rendered empty boxes
    // instead of an error. Then, once it ran, it counted PAGEVIEWS by returning
    // visitors and called them visitors.
    //
    // The subtle part is that `is_new` cannot be trusted for this. It is set at
    // write time, so a visitor seen today and again tomorrow owns rows with
    // is_new=1 and rows with is_new=0. Counting distinct visitors per flag then
    // puts the same person in both buckets -- which is how new + returning came
    // to be 100 against 50 actual visitors.
    //
    // `new` is therefore derived from each visitor's first-ever sighting, and
    // `returning` is defined as visitors minus new rather than counted
    // independently. That makes new + returning == visitors true by construction
    // instead of by hope, and the invariant test enforces it.
    const base = d
      .prepare(
        `SELECT COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors
         FROM pageviews
         WHERE site_id = ? AND created_at >= datetime('now', ?)`
      )
      .get(siteId, since) as { pageviews: number; visitors: number };

    // A visitor is "new" if the earliest pageview we have ever recorded for them
    // falls inside the window.
    const newRow = d
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT visitor_id, MIN(created_at) AS first_at
           FROM pageviews
           WHERE site_id = ? AND visitor_id != ''
           GROUP BY visitor_id
         ) WHERE first_at >= datetime('now', ?)`
      )
      .get(siteId, since) as { n: number };

    const newVisitors = Math.min(newRow.n, base.visitors);
    const totals = {
      pageviews: base.pageviews ?? 0,
      visitors: base.visitors ?? 0,
      newVisitors,
      // subtraction, not a second count: this is what keeps the three numbers
      // adding up on screen
      returning: Math.max(0, base.visitors - newVisitors),
    };

    // Daily series. Generated against a fixed list of days so a day with zero
    // traffic still appears -- a chart with gaps is a chart that lies about the
    // shape of the trend.
    const seriesRows = d
      .prepare(
        `SELECT date(created_at) AS day, COUNT(*) AS views,
                COUNT(DISTINCT visitor_id) AS visitors
         FROM pageviews
         WHERE site_id = ? AND created_at >= datetime('now', ?)
         GROUP BY date(created_at)
         ORDER BY day ASC`
      )
      .all(siteId, since) as { day: string; views: number; visitors: number }[];

    const byDay = new Map(seriesRows.map((r) => [r.day, r]));
    const series: { day: string; views: number; visitors: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date();
      dt.setUTCDate(dt.getUTCDate() - i);
      const key = dt.toISOString().slice(0, 10);
      const row = byDay.get(key);
      series.push({
        day: key,
        views: row?.views ?? 0,
        visitors: row?.visitors ?? 0,
      });
    }

    const topPages = d
      .prepare(
        `SELECT path, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
         FROM pageviews
         WHERE site_id = ? AND created_at >= datetime('now', ?)
         GROUP BY path ORDER BY views DESC LIMIT 10`
      )
      .all(siteId, since);

    const referrers = d
      .prepare(
        `SELECT referrer, COUNT(*) AS views
         FROM pageviews
         WHERE site_id = ? AND created_at >= datetime('now', ?) AND referrer != ''
         GROUP BY referrer ORDER BY views DESC LIMIT 10`
      )
      .all(siteId, since);

    const devices = d
      .prepare(
        `SELECT device, COUNT(*) AS views
         FROM pageviews WHERE site_id = ? AND created_at >= datetime('now', ?)
         GROUP BY device ORDER BY views DESC`
      )
      .all(siteId, since);

    const countries = d
      .prepare(
        `SELECT country, COUNT(*) AS views
         FROM pageviews WHERE site_id = ? AND created_at >= datetime('now', ?)
           AND country != ''
         GROUP BY country ORDER BY views DESC LIMIT 10`
      )
      .all(siteId, since);

    const browsers = d
      .prepare(
        `SELECT browser, COUNT(*) AS views
         FROM pageviews WHERE site_id = ? AND created_at >= datetime('now', ?)
           AND browser != ''
         GROUP BY browser ORDER BY views DESC LIMIT 10`
      )
      .all(siteId, since);

    return NextResponse.json({
      site,
      days,
      totals,
      series,
      topPages,
      referrers,
      devices,
      countries,
      browsers,
    });
  } catch (err) {
    return handle(err);
  }
}
