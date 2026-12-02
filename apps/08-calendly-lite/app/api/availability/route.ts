import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const availability = db()
      .prepare("SELECT * FROM availability ORDER BY weekday ASC, start_min ASC")
      .all();
    return NextResponse.json({ availability });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Replace the whole weekly availability.
 *
 * Replace rather than merge, because the UI is a weekly grid: the user edits a
 * week and saves a week. Merging window-by-window would leave orphaned rows behind
 * whenever a day was cleared, and an orphaned window is an availability the user
 * thinks they deleted but which still offers slots.
 */
export async function PUT(req: Request) {
  try {
    const body = await readJson<{
      availability?: { weekday: number; start_min: number; end_min: number }[];
    }>(req);

    if (!Array.isArray(body.availability)) {
      return badRequest("availability must be an array");
    }
    if (body.availability.length > 50) {
      return badRequest("too many windows");
    }

    const cleaned: { weekday: number; start_min: number; end_min: number }[] = [];

    for (const w of body.availability) {
      const weekday = Number(w.weekday);
      const start = Number(w.start_min);
      const end = Number(w.end_min);

      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
        return badRequest("weekday must be 0-6");
      }
      if (!Number.isInteger(start) || start < 0 || start > 1439) {
        return badRequest("start_min must be 0-1439");
      }
      if (!Number.isInteger(end) || end < 1 || end > 1440) {
        return badRequest("end_min must be 1-1440");
      }
      if (end <= start) {
        return badRequest("a window must end after it starts");
      }

      cleaned.push({ weekday, start_min: start, end_min: end });
    }

    // Overlapping windows would generate the same slot twice, and the second
    // insert would hit the unique index on bookings in a confusing way rather
    // than failing here with a clear message.
    for (let i = 0; i < cleaned.length; i++) {
      for (let j = i + 1; j < cleaned.length; j++) {
        const a = cleaned[i];
        const b = cleaned[j];
        if (a.weekday !== b.weekday) continue;
        if (a.start_min < b.end_min && b.start_min < a.end_min) {
          return badRequest(
            `two windows on weekday ${a.weekday} overlap`
          );
        }
      }
    }

    const d = db();
    const replace = d.transaction(() => {
      d.prepare("DELETE FROM availability").run();
      const insert = d.prepare(
        "INSERT INTO availability (weekday, start_min, end_min) VALUES (?, ?, ?)"
      );
      for (const w of cleaned) insert.run(w.weekday, w.start_min, w.end_min);
    });
    replace();

    const availability = d
      .prepare("SELECT * FROM availability ORDER BY weekday ASC, start_min ASC")
      .all();
    return NextResponse.json({ availability });
  } catch (err) {
    return handle(err);
  }
}
