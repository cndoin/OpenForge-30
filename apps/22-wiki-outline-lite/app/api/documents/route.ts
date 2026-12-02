import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  buildTree,
  excerpt,
  extractWikiLinks,
  slugify,
  uniqueSlug,
  wouldCycle,
} from "@/lib/wiki";

export const dynamic = "force-dynamic";

/** Rewrite the link edges for one document from its body. */
function syncLinks(documentId: number, body: string, collectionId: number | null) {
  const d = db();
  d.prepare("DELETE FROM links WHERE source_id = ?").run(documentId);

  const targets = extractWikiLinks(body);
  for (const target of targets) {
    // Resolve a [[Title]] either by exact title or by slug, inside the same
    // collection. A link to a document that does not exist yet is kept out of the
    // edge table: an unresolved link should show as "create this page", not as an
    // edge to nothing.
    const row = d
      .prepare(
        `SELECT id FROM documents
         WHERE (title = ? OR slug = ?) AND collection_id IS ?
         ORDER BY id ASC LIMIT 1`
      )
      .get(target, slugify(target), collectionId) as { id: number } | undefined;

    if (row && row.id !== documentId) {
      d.prepare(
        "INSERT OR IGNORE INTO links (source_id, target_id) VALUES (?, ?)"
      ).run(documentId, row.id);
    }
  }
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const d = db();

    const rawCollection = url.searchParams.get("collection_id");
    const collectionId =
      rawCollection === null || rawCollection.trim() === ""
        ? NaN
        : Number(rawCollection);

    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);

    const search = (url.searchParams.get("q") ?? "").trim();

    if (Number.isInteger(id)) {
      const document = d.prepare("SELECT * FROM documents WHERE id = ?").get(id) as
        | { id: number; body: string; collection_id: number | null; title: string }
        | undefined;
      if (!document) return notFound("document not found");

      const backlinks = d
        .prepare(
          `SELECT d.id, d.title, d.slug FROM links l
           JOIN documents d ON d.id = l.source_id
           WHERE l.target_id = ? ORDER BY d.title ASC`
        )
        .all(id);

      const outbound = d
        .prepare(
          `SELECT d.id, d.title, d.slug FROM links l
           JOIN documents d ON d.id = l.target_id
           WHERE l.source_id = ? ORDER BY d.title ASC`
        )
        .all(id);

      const revisions = d
        .prepare(
          `SELECT id, title, created_at, LENGTH(body) AS size
           FROM revisions WHERE document_id = ? ORDER BY id DESC LIMIT 20`
        )
        .all(id);

      return NextResponse.json({ document, backlinks, outbound, revisions });
    }

    if (search) {
      const matches = d
        .prepare(
          `SELECT * FROM documents
           WHERE (title LIKE ? OR body LIKE ?)
           ORDER BY updated_at DESC LIMIT 50`
        )
        .all(`%${search}%`, `%${search}%`) as {
        id: number;
        title: string;
        body: string;
        collection_id: number | null;
      }[];

      return NextResponse.json({
        results: matches.map((m) => ({
          id: m.id,
          title: m.title,
          collection_id: m.collection_id,
          excerpt: excerpt(m.body),
        })),
      });
    }

    const where = Number.isInteger(collectionId) ? "WHERE collection_id = ?" : "";
    const params = Number.isInteger(collectionId) ? [collectionId] : [];

    const documents = d
      .prepare(
        `SELECT id, collection_id, parent_id, title, slug, position, published, updated_at,
                LENGTH(body) AS size
         FROM documents ${where} ORDER BY position ASC, id ASC`
      )
      .all(...params) as {
      id: number;
      collection_id: number | null;
      parent_id: number | null;
      title: string;
      slug: string;
      position: number;
      published: number;
      updated_at: string;
      size: number;
    }[];

    const collections = d
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM documents doc WHERE doc.collection_id = c.id) AS count
         FROM collections c ORDER BY c.name ASC`
      )
      .all();

    return NextResponse.json({
      tree: buildTree(documents),
      documents,
      collections,
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      title?: string;
      collection_id?: number | null;
      parent_id?: number | null;
      body?: string;
    }>(req);

    const title = String(body.title ?? "").trim() || "Untitled";
    if (title.length > 200) return badRequest("title too long");

    const d = db();

    let collectionId: number | null = null;
    if (body.collection_id !== undefined && body.collection_id !== null) {
      const n = Number(body.collection_id);
      if (!Number.isInteger(n)) return badRequest("bad collection_id");
      if (!d.prepare("SELECT id FROM collections WHERE id = ?").get(n)) {
        return badRequest("that collection does not exist");
      }
      collectionId = n;
    }

    let parentId: number | null = null;
    if (body.parent_id !== undefined && body.parent_id !== null) {
      const n = Number(body.parent_id);
      if (!Number.isInteger(n)) return badRequest("bad parent_id");
      if (!d.prepare("SELECT id FROM documents WHERE id = ?").get(n)) {
        return badRequest("that parent document does not exist");
      }
      parentId = n;
    }

    const taken = new Set(
      (
        d
          .prepare("SELECT slug FROM documents WHERE collection_id IS ?")
          .all(collectionId) as { slug: string }[]
      ).map((r) => r.slug)
    );
    const slug = uniqueSlug(slugify(title), taken);

    const max = d
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS m FROM documents WHERE collection_id IS ? AND parent_id IS ?"
      )
      .get(collectionId, parentId) as { m: number };

    const create = d.transaction(() => {
      const info = d
        .prepare(
          `INSERT INTO documents (collection_id, parent_id, title, slug, body, position)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          collectionId,
          parentId,
          title,
          slug,
          String(body.body ?? ""),
          max.m + 1
        );

      const newId = Number(info.lastInsertRowid);
      d.prepare(
        "INSERT INTO revisions (document_id, title, body) VALUES (?, ?, ?)"
      ).run(newId, title, String(body.body ?? ""));

      syncLinks(newId, String(body.body ?? ""), collectionId);

      return newId;
    });

    const id = create();
    const document = d.prepare("SELECT * FROM documents WHERE id = ?").get(id);
    return NextResponse.json({ document }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      title?: string;
      body?: string;
      parent_id?: number | null;
      published?: boolean;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("document id is required");

    const d = db();
    const existing = d.prepare("SELECT * FROM documents WHERE id = ?").get(id) as
      | {
          id: number;
          title: string;
          body: string;
          collection_id: number | null;
          parent_id: number | null;
        }
      | undefined;
    if (!existing) return notFound("document not found");

    if (body.parent_id !== undefined) {
      if (body.parent_id === null) {
        d.prepare("UPDATE documents SET parent_id = NULL WHERE id = ?").run(id);
      } else {
        const n = Number(body.parent_id);
        if (!Number.isInteger(n)) return badRequest("bad parent_id");
        if (!d.prepare("SELECT id FROM documents WHERE id = ?").get(n)) {
          return badRequest("that parent document does not exist");
        }

        // A cycle makes the tree renderer recurse until the stack dies, which reads as
        // "the page hangs". Refuse it at write time.
        const all = d
          .prepare("SELECT id, parent_id FROM documents")
          .all() as { id: number; parent_id: number | null }[];
        const parents = new Map<number, number | null>(
          all.map((r) => [r.id, r.parent_id])
        );

        if (wouldCycle(parents, id, n)) {
          return badRequest(
            "that would make the document its own ancestor"
          );
        }

        d.prepare("UPDATE documents SET parent_id = ? WHERE id = ?").run(n, id);
      }
    }

    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) return badRequest("title cannot be empty");
      // The slug is NOT recomputed. Renaming a page must not break every [[link]]
      // that points at it, so the slug is stable unless somebody asks for a new one.
      d.prepare("UPDATE documents SET title = ? WHERE id = ?").run(
        title.slice(0, 200),
        id
      );
    }

    const nextBody = body.body !== undefined ? String(body.body) : existing.body;
    if (body.body !== undefined) {
      d.prepare("UPDATE documents SET body = ? WHERE id = ?").run(nextBody, id);
    }

    if (body.published !== undefined) {
      d.prepare("UPDATE documents SET published = ? WHERE id = ?").run(
        body.published ? 1 : 0,
        id
      );
    }

    d.prepare("UPDATE documents SET updated_at = datetime('now') WHERE id = ?").run(id);

    const changedBody = body.body !== undefined || body.title !== undefined;
    if (changedBody) {
      const updated = d.prepare("SELECT * FROM documents WHERE id = ?").get(id) as {
        title: string;
        body: string;
      };
      d.prepare(
        "INSERT INTO revisions (document_id, title, body) VALUES (?, ?, ?)"
      ).run(id, updated.title, updated.body);
    }

    if (body.body !== undefined) {
      syncLinks(id, nextBody, existing.collection_id);
    }

    const document = d.prepare("SELECT * FROM documents WHERE id = ?").get(id);
    return NextResponse.json({ document });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("document id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM documents WHERE id = ?").get(id)) {
      return notFound("document not found");
    }

    const remove = d.transaction(() => {
      // Children are promoted to the deleted document's parent rather than deleted:
      // deleting a chapter should not silently delete its sections.
      const document = d
        .prepare("SELECT parent_id FROM documents WHERE id = ?")
        .get(id) as { parent_id: number | null };

      d.prepare("UPDATE documents SET parent_id = ? WHERE parent_id = ?").run(
        document.parent_id,
        id
      );

      d.prepare("DELETE FROM links WHERE source_id = ? OR target_id = ?").run(id, id);
      d.prepare("DELETE FROM revisions WHERE document_id = ?").run(id);
      d.prepare("DELETE FROM documents WHERE id = ?").run(id);
    });

    remove();
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
