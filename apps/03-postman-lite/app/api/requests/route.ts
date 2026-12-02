import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const BODY_TYPES = ["none", "json", "text", "form"];

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      collection_id?: number;
      name?: string;
      method?: string;
      url?: string;
    }>(req);

    const collectionId = Number(body.collection_id);
    if (!Number.isInteger(collectionId)) {
      return badRequest("collection_id is required");
    }

    const d = db();
    const col = d
      .prepare("SELECT id FROM collections WHERE id = ?")
      .get(collectionId);
    if (!col) return badRequest("collection does not exist");

    const method = (body.method ?? "GET").toUpperCase();
    if (!METHODS.includes(method)) return badRequest(`unknown method: ${method}`);

    const maxPos = d
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS m FROM requests WHERE collection_id = ?"
      )
      .get(collectionId) as { m: number };

    const info = d
      .prepare(
        `INSERT INTO requests (collection_id, name, method, url, position)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        collectionId,
        String(body.name ?? "New request"),
        method,
        String(body.url ?? ""),
        maxPos.m + 1
      );

    const request = d
      .prepare("SELECT * FROM requests WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ request }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      method?: string;
      url?: string;
      headers?: string;
      body?: string;
      body_type?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("id is required");

    const d = db();
    const existing = d.prepare("SELECT * FROM requests WHERE id = ?").get(id) as
      | { id: number; headers: string }
      | undefined;
    if (!existing) return notFound("request not found");

    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) return badRequest("name cannot be empty");
      d.prepare("UPDATE requests SET name = ? WHERE id = ?").run(n, id);
    }
    if (body.method !== undefined) {
      const m = String(body.method).toUpperCase();
      if (!METHODS.includes(m)) return badRequest(`unknown method: ${m}`);
      d.prepare("UPDATE requests SET method = ? WHERE id = ?").run(m, id);
    }
    if (body.url !== undefined) {
      d.prepare("UPDATE requests SET url = ? WHERE id = ?").run(
        String(body.url),
        id
      );
    }
    if (body.headers !== undefined) {
      // headers are stored as a JSON array of {key, value, enabled}. Validate
      // before storing so a malformed value cannot break the send path later.
      try {
        const parsed = JSON.parse(String(body.headers));
        if (!Array.isArray(parsed)) return badRequest("headers must be an array");
      } catch {
        return badRequest("headers must be valid JSON");
      }
      d.prepare("UPDATE requests SET headers = ? WHERE id = ?").run(
        String(body.headers),
        id
      );
    }
    if (body.body !== undefined) {
      d.prepare("UPDATE requests SET body = ? WHERE id = ?").run(
        String(body.body),
        id
      );
    }
    if (body.body_type !== undefined) {
      if (!BODY_TYPES.includes(String(body.body_type))) {
        return badRequest(`unknown body_type: ${body.body_type}`);
      }
      d.prepare("UPDATE requests SET body_type = ? WHERE id = ?").run(
        String(body.body_type),
        id
      );
    }

    d.prepare("UPDATE requests SET updated_at = datetime('now') WHERE id = ?").run(
      id
    );

    const request = d.prepare("SELECT * FROM requests WHERE id = ?").get(id);
    return NextResponse.json({ request });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    // A missing parameter is not id 0: Number(null) is 0 and Number.isInteger(0)
    // is true, so the old form reported "not found" where it meant "no id given".
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("id is required");

    const d = db();
    const existing = d.prepare("SELECT id FROM requests WHERE id = ?").get(id);
    if (!existing) return notFound("request not found");

    d.prepare("DELETE FROM requests WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
