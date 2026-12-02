import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;

export async function GET() {
  try {
    const d = db();
    const eventTypes = d
      .prepare(
        `SELECT e.*,
                (SELECT COUNT(*) FROM bookings b WHERE b.event_type_id = e.id AND b.cancelled = 0) AS booking_count
         FROM event_types e ORDER BY e.id ASC`
      )
      .all();
    const availability = d
      .prepare("SELECT * FROM availability ORDER BY weekday ASC, start_min ASC")
      .all();
    return NextResponse.json({ eventTypes, availability });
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
      duration_min?: number;
      buffer_min?: number;
    }>(req);

    const slug = String(body.slug ?? "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      return badRequest(
        "slug must be 3-50 characters of lowercase letters, numbers and dashes"
      );
    }

    const title = String(body.title ?? "").trim();
    if (!title) return badRequest("title is required");
    if (title.length > 120) return badRequest("title too long");

    const duration = Number(body.duration_min ?? 30);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      return badRequest("duration must be between 5 and 480 minutes");
    }

    const buffer = Number(body.buffer_min ?? 0);
    if (!Number.isInteger(buffer) || buffer < 0 || buffer > 120) {
      return badRequest("buffer must be between 0 and 120 minutes");
    }

    const d = db();
    const existing = d
      .prepare("SELECT id FROM event_types WHERE slug = ?")
      .get(slug);
    if (existing) return badRequest("that slug is already taken");

    const info = d
      .prepare(
        `INSERT INTO event_types (slug, title, description, duration_min, buffer_min)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(slug, title, String(body.description ?? ""), duration, buffer);

    const eventType = d
      .prepare("SELECT * FROM event_types WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ eventType }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
