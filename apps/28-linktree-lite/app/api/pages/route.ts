import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  slugify,
  uniqueSlug,
  validateIcon,
  validateNetwork,
  validateOutbound,
  validateTheme,
} from "@/lib/links";

export const dynamic = "force-dynamic";

/** Everything the builder needs for one page. */
function loadPage(pageId: number) {
  const d = db();
  const page = d.prepare("SELECT * FROM pages WHERE id = ?").get(pageId) as
    | {
        id: number;
        slug: string;
        title: string;
        bio: string;
        theme: string;
        avatar_url: string;
        published: number;
      }
    | undefined;
  if (!page) return null;

  const links = d
    .prepare("SELECT * FROM links WHERE page_id = ? ORDER BY position ASC, id ASC")
    .all(pageId) as {
    id: number;
    label: string;
    url: string;
    icon: string;
    position: number;
    clicks: number;
  }[];

  const socials = d
    .prepare("SELECT * FROM socials WHERE page_id = ? ORDER BY position ASC, id ASC")
    .all(pageId);

  const clicksByLink = d
    .prepare(
      `SELECT c.link_id, COUNT(*) AS n FROM clicks c
       JOIN links l ON l.id = c.link_id WHERE l.page_id = ?
       GROUP BY c.link_id`
    )
    .all(pageId) as { link_id: number; n: number }[];

  const byLink = new Map(clicksByLink.map((r) => [r.link_id, r.n]));

  const referrers = d
    .prepare(
      `SELECT c.referrer, COUNT(*) AS n FROM clicks c
       JOIN links l ON l.id = c.link_id
       WHERE l.page_id = ? AND c.referrer != ''
       GROUP BY c.referrer ORDER BY n DESC LIMIT 8`
    )
    .all(pageId);

  const total = clicksByLink.reduce((sum, r) => sum + r.n, 0);

  return {
    page,
    links: links.map((link) => ({ ...link, click_count: byLink.get(link.id) ?? 0 })),
    socials,
    stats: { total_clicks: total, referrers },
  };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const payload = loadPage(id);
      if (!payload) return notFound("page not found");
      return NextResponse.json(payload);
    }

    const pages = d
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM links l WHERE l.page_id = p.id) AS link_count,
                (SELECT COALESCE(SUM(l.clicks), 0) FROM links l WHERE l.page_id = p.id) AS clicks
         FROM pages p ORDER BY p.id ASC`
      )
      .all();

    return NextResponse.json({ pages });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ action?: string } & Record<string, unknown>>(req);
    const action = String(body.action ?? "page");
    const d = db();

    if (action === "page") {
      const title = String(body.title ?? "").trim();
      if (!title) return badRequest("a title is required");
      if (title.length > 80) return badRequest("title too long");

      const requested = String(body.slug ?? "").trim() || title;
      const taken = new Set(
        (d.prepare("SELECT slug FROM pages").all() as { slug: string }[]).map(
          (r) => r.slug
        )
      );
      const slug = uniqueSlug(slugify(requested), taken);

      const info = d
        .prepare(
          "INSERT INTO pages (slug, title, bio, theme, avatar_url) VALUES (?, ?, ?, ?, ?)"
        )
        .run(
          slug,
          title.slice(0, 80),
          String(body.bio ?? "").slice(0, 300),
          validateTheme(body.theme),
          String(body.avatar_url ?? "").slice(0, 500)
        );

      return NextResponse.json(loadPage(Number(info.lastInsertRowid)), { status: 201 });
    }

    if (action === "link") {
      const pageId = Number(body.page_id);
      if (!Number.isInteger(pageId)) return badRequest("page_id is required");
      if (!d.prepare("SELECT id FROM pages WHERE id = ?").get(pageId)) {
        return notFound("page not found");
      }

      const label = String(body.label ?? "").trim();
      if (!label) return badRequest("a label is required");
      if (label.length > 80) return badRequest("label too long");

      const check = validateOutbound(String(body.url ?? ""));
      // A javascript: or data: URL here would run in every visitor's browser. Refusing at
      // write time means it can never reach an href.
      if (!check.ok) return badRequest(check.error!);

      const max = d
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM links WHERE page_id = ?")
        .get(pageId) as { m: number };

      const info = d
        .prepare(
          "INSERT INTO links (page_id, label, url, icon, position) VALUES (?, ?, ?, ?, ?)"
        )
        .run(pageId, label.slice(0, 80), check.url!, validateIcon(body.icon), max.m + 1);

      const link = d.prepare("SELECT * FROM links WHERE id = ?").get(
        info.lastInsertRowid
      );
      return NextResponse.json({ link }, { status: 201 });
    }

    if (action === "social") {
      const pageId = Number(body.page_id);
      if (!Number.isInteger(pageId)) return badRequest("page_id is required");
      if (!d.prepare("SELECT id FROM pages WHERE id = ?").get(pageId)) {
        return notFound("page not found");
      }

      const network = validateNetwork(body.network);
      if (!network) return badRequest("that network is not supported");

      const check = validateOutbound(String(body.url ?? ""));
      if (!check.ok) return badRequest(check.error!);

      const max = d
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM socials WHERE page_id = ?")
        .get(pageId) as { m: number };

      const info = d
        .prepare(
          "INSERT INTO socials (page_id, network, url, position) VALUES (?, ?, ?, ?)"
        )
        .run(pageId, network, check.url!, max.m + 1);

      const social = d.prepare("SELECT * FROM socials WHERE id = ?").get(
        info.lastInsertRowid
      );
      return NextResponse.json({ social }, { status: 201 });
    }

    return badRequest(`unknown action "${action}"`);
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{ action?: string } & Record<string, unknown>>(req);
    const action = String(body.action ?? "");
    const d = db();

    if (action === "reorder") {
      const pageId = Number(body.page_id);
      if (!Number.isInteger(pageId)) return badRequest("page_id is required");

      const order = Array.isArray(body.order) ? body.order.map(Number) : [];
      if (order.some((n) => !Number.isInteger(n))) {
        return badRequest("order must be link ids");
      }

      const update = d.transaction(() => {
        const statement = d.prepare(
          "UPDATE links SET position = ? WHERE id = ? AND page_id = ?"
        );
        order.forEach((linkId, index) => statement.run(index, linkId, pageId));
      });
      update();

      return NextResponse.json({ reordered: order.length });
    }

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("id is required");

    if (action === "page") {
      const page = d.prepare("SELECT * FROM pages WHERE id = ?").get(id);
      if (!page) return notFound("page not found");

      if (body.title !== undefined) {
        const title = String(body.title).trim();
        if (!title) return badRequest("title cannot be empty");
        d.prepare("UPDATE pages SET title = ? WHERE id = ?").run(title.slice(0, 80), id);
      }
      if (body.bio !== undefined) {
        d.prepare("UPDATE pages SET bio = ? WHERE id = ?").run(
          String(body.bio).slice(0, 300),
          id
        );
      }
      if (body.theme !== undefined) {
        d.prepare("UPDATE pages SET theme = ? WHERE id = ?").run(validateTheme(body.theme), id);
      }
      if (body.avatar_url !== undefined) {
        d.prepare("UPDATE pages SET avatar_url = ? WHERE id = ?").run(
          String(body.avatar_url).slice(0, 500),
          id
        );
      }
      if (body.published !== undefined) {
        d.prepare("UPDATE pages SET published = ? WHERE id = ?").run(
          body.published ? 1 : 0,
          id
        );
      }

      return NextResponse.json(loadPage(id));
    }

    if (action === "link") {
      if (!d.prepare("SELECT id FROM links WHERE id = ?").get(id)) {
        return notFound("link not found");
      }

      if (body.label !== undefined) {
        const label = String(body.label).trim();
        if (!label) return badRequest("label cannot be empty");
        d.prepare("UPDATE links SET label = ? WHERE id = ?").run(label.slice(0, 80), id);
      }
      if (body.url !== undefined) {
        const check = validateOutbound(String(body.url));
        if (!check.ok) return badRequest(check.error!);
        d.prepare("UPDATE links SET url = ? WHERE id = ?").run(check.url!, id);
      }
      if (body.icon !== undefined) {
        d.prepare("UPDATE links SET icon = ? WHERE id = ?").run(validateIcon(body.icon), id);
      }

      const updated = d.prepare("SELECT * FROM links WHERE id = ?").get(id);
      return NextResponse.json({ link: updated });
    }

    return badRequest(`unknown action "${action}"`);
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const kind = url.searchParams.get("kind") ?? "link";
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("id is required");

    const d = db();

    if (kind === "link") {
      if (!d.prepare("SELECT id FROM links WHERE id = ?").get(id)) {
        return notFound("link not found");
      }
      d.prepare("DELETE FROM clicks WHERE link_id = ?").run(id);
      d.prepare("DELETE FROM links WHERE id = ?").run(id);
      return NextResponse.json({ deleted: id });
    }

    if (kind === "social") {
      if (!d.prepare("SELECT id FROM socials WHERE id = ?").get(id)) {
        return notFound("social not found");
      }
      d.prepare("DELETE FROM socials WHERE id = ?").run(id);
      return NextResponse.json({ deleted: id });
    }

    if (kind === "page") {
      if (!d.prepare("SELECT id FROM pages WHERE id = ?").get(id)) {
        return notFound("page not found");
      }
      // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
      // PRAGMA foreign_keys on, which this connection does not set.
      d.prepare(
        "DELETE FROM clicks WHERE link_id IN (SELECT id FROM links WHERE page_id = ?)"
      ).run(id);
      d.prepare("DELETE FROM links WHERE page_id = ?").run(id);
      d.prepare("DELETE FROM socials WHERE page_id = ?").run(id);
      d.prepare("DELETE FROM pages WHERE id = ?").run(id);
      return NextResponse.json({ deleted: id });
    }

    return badRequest(`unknown kind "${kind}"`);
  } catch (err) {
    return handle(err);
  }
}
