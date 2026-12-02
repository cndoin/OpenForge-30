import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { generateSlots, type AvailabilityWindow } from "@/lib/slots";

export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET() {
  try {
    const bookings = db()
      .prepare(
        `SELECT b.*, e.title AS event_title, e.slug AS event_slug
         FROM bookings b JOIN event_types e ON e.id = b.event_type_id
         WHERE b.cancelled = 0 AND b.starts_at >= datetime('now', '-7 day')
         ORDER BY b.starts_at ASC`
      )
      .all();
    return NextResponse.json({ bookings });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Book a slot.
 *
 * Two things make this endpoint correct rather than merely functional:
 *
 * 1. The requested start time is re-validated against the freshly generated slot
 *    list. Accepting whatever the client sends would let anyone book 03:17 on a
 *    Sunday, or a slot in the past, by posting it directly.
 *
 * 2. The insert is guarded by a unique index on (event_type_id, starts_at) for
 *    non-cancelled bookings. Two people clicking the same slot at the same moment
 *    is not hypothetical, and a check-then-insert has a gap between the check and
 *    the insert. The index is the thing that actually prevents the double booking;
 *    the constraint error is caught and reported as a conflict.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      slug?: string;
      start?: string;
      name?: string;
      email?: string;
      notes?: string;
    }>(req);

    const slug = String(body.slug ?? "").trim();
    if (!slug) return badRequest("slug is required");

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("your name is required");
    if (name.length > 120) return badRequest("name too long");

    const email = String(body.email ?? "").trim();
    if (!EMAIL_RE.test(email)) return badRequest("a valid email is required");

    const start = String(body.start ?? "").trim();
    if (!start) return badRequest("start is required");

    const d = db();
    const eventType = d
      .prepare("SELECT * FROM event_types WHERE slug = ? AND active = 1")
      .get(slug) as
      | { id: number; duration_min: number; buffer_min: number }
      | undefined;
    if (!eventType) return badRequest("no such event type");

    const windows = d
      .prepare("SELECT weekday, start_min, end_min FROM availability")
      .all() as AvailabilityWindow[];

    const bookings = d
      .prepare(
        `SELECT starts_at, ends_at FROM bookings
         WHERE cancelled = 0 AND starts_at >= datetime('now', '-1 day')`
      )
      .all() as { starts_at: string; ends_at: string }[];

    const valid = generateSlots({
      windows,
      bookings,
      durationMin: eventType.duration_min,
      bufferMin: eventType.buffer_min,
      from: new Date(),
      horizonDays: 60,
    });

    const wanted = valid.find(
      (s) => s.start === start || s.start.replace("Z", "") === start.replace("Z", "")
    );
    if (!wanted) {
      return NextResponse.json(
        {
          error:
            "that time is not available. It may be outside your hours, in the past, or already booked.",
        },
        { status: 409 }
      );
    }

    try {
      const info = d
        .prepare(
          `INSERT INTO bookings (event_type_id, starts_at, ends_at, name, email, notes)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          eventType.id,
          wanted.start,
          wanted.end,
          name,
          email,
          String(body.notes ?? "").slice(0, 2000)
        );

      const booking = d
        .prepare("SELECT * FROM bookings WHERE id = ?")
        .get(info.lastInsertRowid);

      return NextResponse.json({ booking }, { status: 201 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("UNIQUE") || message.includes("constraint")) {
        return NextResponse.json(
          { error: "that slot was just taken by someone else. Pick another." },
          { status: 409 }
        );
      }
      throw err;
    }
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
    const booking = d
      .prepare("SELECT id FROM bookings WHERE id = ? AND cancelled = 0")
      .get(id);
    if (!booking) return notFound("booking not found");

    // Cancelled, not deleted: the slot becomes bookable again because the unique
    // index only covers non-cancelled rows, and the record is kept so the calendar
    // does not silently lose the fact that a meeting was once scheduled.
    d.prepare("UPDATE bookings SET cancelled = 1 WHERE id = ?").run(id);
    return NextResponse.json({ cancelled: id });
  } catch (err) {
    return handle(err);
  }
}
