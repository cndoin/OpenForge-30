import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;

export async function GET() {
  try {
    const forms = db()
      .prepare(
        `SELECT f.*,
                (SELECT COUNT(*) FROM questions q WHERE q.form_id = f.id) AS question_count,
                (SELECT COUNT(*) FROM responses r WHERE r.form_id = f.id) AS response_count
         FROM forms f ORDER BY f.id DESC`
      )
      .all();
    return NextResponse.json({ forms });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      slug?: string;
      title?: string;
      description?: string;
    }>(req);

    const slug = String(body.slug ?? "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      return badRequest(
        "slug must be 3-50 characters of lowercase letters, numbers and dashes"
      );
    }

    const title = String(body.title ?? "").trim() || "Untitled form";
    if (title.length > 200) return badRequest("title too long");

    const d = db();
    if (d.prepare("SELECT id FROM forms WHERE slug = ?").get(slug)) {
      return badRequest("that slug is already taken");
    }

    const info = d
      .prepare("INSERT INTO forms (slug, title, description) VALUES (?, ?, ?)")
      .run(slug, title, String(body.description ?? "").slice(0, 2000));

    const form = d
      .prepare("SELECT * FROM forms WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ form }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
