import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Element validation.
 *
 * The canvas stores its elements as JSON in one column. That is the right shape
 * for a drawing (the set of elements is the document, and a relational schema for
 * arbitrary shapes would be a worse fit than a blob), but it means the server is
 * accepting arbitrary JSON from a client and handing it back later.
 *
 * So the boundary is validated: every element must have an id, a known type and
 * numeric geometry, and the array is capped. Without this a client could store a
 * 200 MB value or an element list the renderer chokes on, and the failure would
 * happen at read time in the UI rather than at write time with a clear error.
 */

const ELEMENT_TYPES = new Set([
  "rectangle",
  "ellipse",
  "diamond",
  "arrow",
  "line",
  "text",
  "freedraw",
]);

const MAX_ELEMENTS = 2000;
const MAX_DATA_BYTES = 2 * 1024 * 1024;

interface Element {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  [k: string]: unknown;
}

function validateElements(raw: unknown): { ok: true; value: Element[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw)) return { ok: false, reason: "data must be an array" };
  if (raw.length > MAX_ELEMENTS) {
    return { ok: false, reason: `too many elements (max ${MAX_ELEMENTS})` };
  }

  const seen = new Set<string>();
  const out: Element[] = [];

  for (let i = 0; i < raw.length; i++) {
    const el = raw[i] as Partial<Element> | null;
    if (!el || typeof el !== "object") {
      return { ok: false, reason: `element ${i} is not an object` };
    }
    if (typeof el.id !== "string" || !el.id) {
      return { ok: false, reason: `element ${i} has no id` };
    }
    // duplicate ids would break React keys and hit-testing
    if (seen.has(el.id)) {
      return { ok: false, reason: `duplicate element id: ${el.id}` };
    }
    seen.add(el.id);

    if (typeof el.type !== "string" || !ELEMENT_TYPES.has(el.type)) {
      return { ok: false, reason: `element ${i} has unknown type ${String(el.type)}` };
    }
    for (const k of ["x", "y", "width", "height"] as const) {
      if (typeof el[k] !== "number" || !Number.isFinite(el[k])) {
        return { ok: false, reason: `element ${i} has a non-numeric ${k}` };
      }
    }

    out.push(el as Element);
  }

  return { ok: true, value: out };
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export async function GET() {
  try {
    const boards = db()
      .prepare(
        `SELECT id, name, created_at, updated_at,
                json_array_length(data) AS element_count
         FROM boards ORDER BY updated_at DESC`
      )
      .all();
    return NextResponse.json({ boards });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; data?: unknown }>(req);

    const name = String(body.name ?? "Untitled board").trim() || "Untitled board";
    if (name.length > 120) return badRequest("name too long");

    const data = body.data ?? [];
    const check = validateElements(data);
    if (!check.ok) return badRequest(check.reason);

    if (byteLength(check.value) > MAX_DATA_BYTES) {
      return badRequest("drawing is too large (max 2 MB)");
    }

    const d = db();
    const info = d
      .prepare("INSERT INTO boards (name, data) VALUES (?, ?)")
      .run(name, JSON.stringify(check.value));

    const board = d
      .prepare("SELECT * FROM boards WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ board }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
