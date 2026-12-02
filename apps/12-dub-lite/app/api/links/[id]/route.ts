import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { checkLink, type LinkRow } from "@/lib/links";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const linkId = Number(id);
    if (!Number.isInteger(linkId)) return badRequest("bad link id");

    const d = db();
    if (!d.prepare("SELECT id FROM links WHERE id = ?").get(linkId)) {
      return notFound("link not found");
    }

    d.prepare("DELETE FROM clicks WHERE link_id = ?").run(linkId);
    d.prepare("DELETE FROM links WHERE id = ?").run(linkId);
    return NextResponse.json({ deleted: linkId });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Click history and a small breakdown for one link.
 *
 * The breakdown is computed in SQL rather than by pulling every click into
 * JavaScript, because a link that works will eventually have a lot of them.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const linkId = Number(id);
    if (!Number.isInteger(linkId)) return badRequest("bad link id");

    const d = db();
    const link = d.prepare("SELECT * FROM links WHERE id = ?").get(linkId) as
      | LinkRow
      | undefined;
    if (!link) return notFound("link not found");

    const gate = checkLink(link);

    const recent = d
      .prepare(
        "SELECT * FROM clicks WHERE link_id = ? ORDER BY id DESC LIMIT 50"
      )
      .all(linkId);

    const byReferrer = d
      .prepare(
        `SELECT referrer, COUNT(*) AS n FROM clicks
         WHERE link_id = ? AND referrer != ''
         GROUP BY referrer ORDER BY n DESC LIMIT 10`
      )
      .all(linkId);

    const byDevice = d
      .prepare(
        `SELECT device, COUNT(*) AS n FROM clicks
         WHERE link_id = ? AND device != ''
         GROUP BY device ORDER BY n DESC`
      )
      .all(linkId);

    const byDay = d
      .prepare(
        `SELECT date(clicked_at) AS day, COUNT(*) AS n FROM clicks
         WHERE link_id = ? GROUP BY date(clicked_at) ORDER BY day ASC`
      )
      .all(linkId);

    return NextResponse.json({
      link,
      available: gate.ok,
      unavailableReason: gate.ok ? null : gate.reason,
      recent,
      byReferrer,
      byDevice,
      byDay,
    });
  } catch (err) {
    return handle(err);
  }
}

/** Enable or disable a link without deleting its history. */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const linkId = Number(id);
    if (!Number.isInteger(linkId)) return badRequest("bad link id");

    const body = (await req.json()) as { active?: boolean };

    const d = db();
    if (!d.prepare("SELECT id FROM links WHERE id = ?").get(linkId)) {
      return notFound("link not found");
    }

    if (body.active !== undefined) {
      d.prepare("UPDATE links SET active = ? WHERE id = ?").run(
        body.active ? 1 : 0,
        linkId
      );
    }

    const link = d.prepare("SELECT * FROM links WHERE id = ?").get(linkId);
    return NextResponse.json({ link });
  } catch (err) {
    return handle(err);
  }
}
