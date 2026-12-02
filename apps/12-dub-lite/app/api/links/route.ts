import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { randomSlug, validateSlug, validateTarget } from "@/lib/links";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const links = db()
      .prepare(
        `SELECT l.*,
                (SELECT COUNT(*) FROM clicks c WHERE c.link_id = l.id) AS click_count,
                (SELECT clicked_at FROM clicks c WHERE c.link_id = l.id ORDER BY c.id DESC LIMIT 1) AS last_click
         FROM links l ORDER BY l.id DESC`
      )
      .all();
    return NextResponse.json({ links });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      target?: string;
      slug?: string;
      title?: string;
      expires_in_hours?: number | null;
      max_clicks?: number | null;
    }>(req);

    const check = validateTarget(String(body.target ?? ""));
    if (!check.ok) return badRequest(check.error!);

    let slug = String(body.slug ?? "").trim();
    if (slug) {
      const problem = validateSlug(slug);
      if (problem) return badRequest(problem);
    }

    const title = String(body.title ?? "").trim().slice(0, 200);

    let expiresAt: string | null = null;
    if (body.expires_in_hours !== undefined && body.expires_in_hours !== null) {
      const hours = Number(body.expires_in_hours);
      if (!Number.isFinite(hours) || hours <= 0) {
        return badRequest("expires_in_hours must be positive");
      }
      if (hours > 24 * 365 * 5) return badRequest("expiry is too far in the future");
      expiresAt = new Date(Date.now() + hours * 3600_000)
        .toISOString()
        .replace("T", " ")
        .slice(0, 19);
    }

    let maxClicks: number | null = null;
    if (body.max_clicks !== undefined && body.max_clicks !== null) {
      const n = Number(body.max_clicks);
      if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
        return badRequest("max_clicks must be a whole number of at least 1");
      }
      maxClicks = n;
    }

    const d = db();

    if (slug) {
      if (d.prepare("SELECT id FROM links WHERE slug = ?").get(slug)) {
        return badRequest(`"${slug}" is already taken`);
      }
    } else {
      // Retry on collision. With 7 characters from 57 symbols a clash is rare, but
      // a UNIQUE constraint means "rare" is not "impossible" and a 500 would be a
      // bad way to find out.
      for (let i = 0; i < 8; i++) {
        const candidate = randomSlug(7);
        if (!d.prepare("SELECT id FROM links WHERE slug = ?").get(candidate)) {
          slug = candidate;
          break;
        }
      }
      if (!slug) return badRequest("could not allocate a slug, please retry");
    }

    const info = d
      .prepare(
        `INSERT INTO links (slug, target, title, expires_at, max_clicks)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(slug, check.url!, title, expiresAt, maxClicks);

    const link = d
      .prepare("SELECT * FROM links WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ link }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
