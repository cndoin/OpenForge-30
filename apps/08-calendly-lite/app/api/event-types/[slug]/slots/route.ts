import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { generateSlots, groupByDay, type AvailabilityWindow } from "@/lib/slots";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const eventType = d
      .prepare("SELECT * FROM event_types WHERE slug = ? AND active = 1")
      .get(slug) as
      | { id: number; duration_min: number; buffer_min: number; title: string }
      | undefined;
    if (!eventType) return notFound("no such event type");

    const windows = d
      .prepare("SELECT weekday, start_min, end_min FROM availability")
      .all() as AvailabilityWindow[];

    if (windows.length === 0) {
      return NextResponse.json({
        eventType,
        days: [],
        note: "no availability configured",
      });
    }

    const url = new URL(req.url);
    const days = Math.min(Math.max(Number(url.searchParams.get("days") ?? 14), 1), 60);

    // Bookings are fetched for every event type, not just this one. The owner has
    // one calendar; two event types must not offer the same instant twice.
    const bookings = d
      .prepare(
        `SELECT starts_at, ends_at FROM bookings
         WHERE cancelled = 0 AND starts_at >= datetime('now', '-1 day')`
      )
      .all() as { starts_at: string; ends_at: string }[];

    const slots = generateSlots({
      windows,
      bookings,
      durationMin: eventType.duration_min,
      bufferMin: eventType.buffer_min,
      from: new Date(),
      horizonDays: days,
    });

    return NextResponse.json({
      eventType,
      days: groupByDay(slots),
      total: slots.length,
    });
  } catch (err) {
    return handle(err);
  }
}
