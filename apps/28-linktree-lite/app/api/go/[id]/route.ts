import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { normaliseReferrer, safeRedirectTarget } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * The click endpoint. Nothing else lives here.
 *
 * Counting and redirecting happen in ONE request, so the number of clicks and the number
 * of navigations cannot disagree. A counter incremented in the browser is a number
 * somebody can set to anything, and it misses every visitor without JavaScript.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: rawId } = await params;
    const id = Number(rawId);
    if (!Number.isInteger(id)) return badRequest("bad link id");

    const d = db();
    const link = d
      .prepare("SELECT id, url FROM links WHERE id = ?")
      .get(id) as { id: number; url: string } | undefined;
    if (!link) return notFound("link not found");

    // Revalidate at click time, not only when it was saved. A row edited directly in the
    // database is caught here, which is the last point before it becomes an href in
    // somebody else's browser.
    const target = safeRedirectTarget(link.url);
    if (!target) return badRequest("that link is not safe to follow");

    const referrer = normaliseReferrer(req.headers.get("referer") ?? "");

    const record = d.transaction(() => {
      d.prepare("UPDATE links SET clicks = clicks + 1 WHERE id = ?").run(id);
      d.prepare("INSERT INTO clicks (link_id, referrer) VALUES (?, ?)").run(id, referrer);
    });
    record();

    // 302 rather than 301: a permanent redirect is cached by the browser, so a changed
    // target would keep sending visitors to the old URL and stop being counted.
    return NextResponse.redirect(target, 302);
  } catch (err) {
    return handle(err);
  }
}
