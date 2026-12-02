import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import {
  hashPassword,
  newSlug,
  normaliseSyntax,
  normaliseVisibility,
  validateContent,
} from "@/lib/pastes";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 30), 1), 100);

    // The list only ever shows public pastes. Unlisted and private ones are
    // reachable by slug alone, which is the whole point of the distinction.
    const pastes = db()
      .prepare(
        `SELECT slug, title, syntax, views, created_at, expires_at,
                burn_after, LENGTH(content) AS bytes
         FROM pastes
         WHERE visibility = 'public'
           AND (expires_at IS NULL OR expires_at > datetime('now'))
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(limit);

    return NextResponse.json({ pastes });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      title?: string;
      content?: string;
      syntax?: string;
      visibility?: string;
      password?: string;
      expires_in_hours?: number;
      burn_after?: boolean;
    }>(req);

    const content = String(body.content ?? "");
    const problem = validateContent(content);
    if (problem) return badRequest(problem);

    const title = String(body.title ?? "").trim().slice(0, 200);
    const visibility = normaliseVisibility(body.visibility);
    const syntax = normaliseSyntax(body.syntax);

    const password = String(body.password ?? "");
    if (visibility === "private" && !password) {
      return badRequest("a private paste needs a password");
    }
    if (password && password.length < 4) {
      return badRequest("paste password must be at least 4 characters");
    }

    let expiresAt: string | null = null;
    if (body.expires_in_hours !== undefined && body.expires_in_hours !== null) {
      const hours = Number(body.expires_in_hours);
      if (!Number.isFinite(hours) || hours <= 0) {
        return badRequest("expires_in_hours must be a positive number");
      }
      if (hours > 24 * 365) {
        return badRequest("expiry cannot exceed a year");
      }
      const when = new Date(Date.now() + hours * 3600_000);
      expiresAt = when.toISOString().replace("T", " ").slice(0, 19);
    }

    const burnAfter = body.burn_after ? 1 : 0;

    const d = db();

    // Retry on the astronomically unlikely slug collision rather than returning a
    // 500. With 8 characters from a 32-symbol alphabet this will never run twice,
    // but "never" is what a UNIQUE constraint is for.
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = newSlug();
      const clash = d.prepare("SELECT id FROM pastes WHERE slug = ?").get(slug);
      if (clash) continue;

      const info = d
        .prepare(
          `INSERT INTO pastes (slug, title, content, syntax, visibility, password_hash, burn_after, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          slug,
          title,
          content,
          syntax,
          visibility,
          password ? hashPassword(password) : "",
          burnAfter,
          expiresAt
        );

      const paste = d
        .prepare(
          "SELECT slug, title, syntax, visibility, burn_after, expires_at, created_at FROM pastes WHERE id = ?"
        )
        .get(info.lastInsertRowid);
      return NextResponse.json({ paste }, { status: 201 });
    }

    return badRequest("could not allocate a slug, please retry");
  } catch (err) {
    return handle(err);
  }
}
