import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkLink, deviceFromUserAgent, referrerHost, type LinkRow } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * The redirect itself.
 *
 * This is the only route in the repository that sends a visitor to a URL someone
 * else supplied, so it is written to be boring and predictable:
 *
 *   1. look the slug up
 *   2. check it is still allowed to be followed (active, not expired, under cap)
 *   3. count the click in a single atomic UPDATE, then record the detail row
 *   4. redirect with 302 and Cache-Control: no-store
 *
 * Step 3 uses `UPDATE links SET clicks = clicks + 1`. Reading the count and writing
 * it back would lose increments under concurrent traffic, and a click counter that
 * silently under-reports is worse than no counter because people make decisions on
 * it.
 *
 * Step 4 must not be cacheable. A cached redirect would freeze the target at the
 * first response, so a later change or a deactivation would not take effect.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const link = d
      .prepare("SELECT * FROM links WHERE slug = ?")
      .get(slug) as LinkRow | undefined;

    if (!link) {
      return new NextResponse(notFoundPage("No link with that address."), {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    // Re-check against the CURRENT click count. A link with max_clicks of 10 that
    // has already been hit 10 times must stop working even though it was valid
    // when it was created.
    const fresh = d
      .prepare("SELECT * FROM links WHERE id = ?")
      .get(link.id) as LinkRow;

    const gate = checkLink(fresh);
    if (!gate.ok) {
      return new NextResponse(notFoundPage(gate.reason), {
        status: gate.status,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    // Atomic increment first, so the counter is authoritative even if the detail
    // insert fails afterwards.
    d.prepare("UPDATE links SET clicks = clicks + 1 WHERE id = ?").run(fresh.id);

    const ua = req.headers.get("user-agent") ?? "";
    const referrer = referrerHost(req.headers.get("referer") ?? "");

    try {
      d.prepare(
        `INSERT INTO clicks (link_id, referrer, device, user_agent)
         VALUES (?, ?, ?, ?)`
      ).run(fresh.id, referrer, deviceFromUserAgent(ua), ua.slice(0, 400));
    } catch {
      // Analytics detail is a convenience; the redirect must still happen.
    }

    return NextResponse.redirect(fresh.target, {
      status: 302,
      headers: {
        // A cached redirect pins the destination and would ignore later edits or a
        // deactivation.
        "cache-control": "no-store, no-cache, must-revalidate",
        "referrer-policy": "no-referrer-when-downgrade",
      },
    });
  } catch (err) {
    console.error("redirect failed", err);
    return new NextResponse(notFoundPage("Something went wrong."), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * A plain HTML page rather than a JSON error, because this route is reached by a
 * browser following a link, not by fetch(). Returning JSON here would show the
 * visitor a wall of braces.
 */
function notFoundPage(message: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Link unavailable</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #0b0e14;
        color: #cbd5e1;
        font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      }
      main { text-align: center; padding: 2rem; }
      h1 { font-size: 1.1rem; font-weight: 600; margin: 0 0 0.5rem; color: #f1f5f9; }
      p { margin: 0 0 1.25rem; font-size: 0.85rem; color: #94a3b8; }
      a { color: #60a5fa; font-size: 0.8rem; text-decoration: none; }
      a:hover { text-decoration: underline; }
    </style>
  </head>
  <body>
    <main>
      <h1>Link unavailable</h1>
      <p>${escapeHtml(message)}</p>
      <a href="/">Go to Dub Lite</a>
    </main>
  </body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
