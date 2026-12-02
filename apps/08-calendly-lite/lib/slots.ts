/**
 * Slot generation.
 *
 * This is the heart of a scheduling tool and the easiest part to get subtly wrong.
 * Everything here is pure: given availability, an event duration, buffers and
 * existing bookings, produce the bookable start times. Keeping it out of the route
 * handler means it can be reasoned about, and the tests can hit the same rules
 * through the API.
 *
 * The rules, stated so they can be checked:
 *
 *   1. A slot must start inside one of the availability windows.
 *   2. The event must FIT inside that window: start + duration <= window end.
 *   3. The buffer applies on both sides. A booking from 10:00-10:30 with a 15 min
 *      buffer blocks 09:45-10:45, so the next bookable start is 10:45, not 10:30.
 *      Forgetting the second buffer is the classic double-booking bug.
 *   4. A slot may not start in the past.
 *   5. Slots are only offered in the future, up to a horizon.
 *
 * Times are handled as ISO strings in UTC and as minutes-from-midnight for
 * arithmetic, because adding minutes to a Date and comparing strings are two
 * different bugs and mixing them is a third.
 */

export const MINUTES_PER_DAY = 24 * 60;
export const SLOT_STEP_MIN = 15;
export const HORIZON_DAYS = 30;

export interface AvailabilityWindow {
  weekday: number; // 0 = Sunday
  start_min: number;
  end_min: number;
}

export interface Booking {
  starts_at: string;
  ends_at: string;
}

export interface SlotRequest {
  windows: AvailabilityWindow[];
  bookings: Booking[];
  durationMin: number;
  bufferMin: number;
  from: Date;
  horizonDays?: number;
  now?: Date;
}

export interface Slot {
  start: string; // ISO
  end: string; // ISO
}

function parseIso(s: string): number {
  return new Date(s.replace(" ", "T") + (s.includes("Z") ? "" : "Z")).getTime();
}

function toIso(d: Date): string {
  return d.toISOString().replace(".000Z", "Z");
}

/**
 * Convert a booking to the interval it actually occupies, buffers included.
 */
export function blockedInterval(
  booking: Booking,
  bufferMin: number
): { start: number; end: number } {
  const start = parseIso(booking.starts_at) - bufferMin * 60_000;
  const end = parseIso(booking.ends_at) + bufferMin * 60_000;
  return { start, end };
}

export function overlaps(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  // Half-open intervals: a booking that ends exactly when another begins does not
  // overlap. Using <= here would make back-to-back meetings impossible.
  return aStart < bEnd && bStart < aEnd;
}

export function generateSlots(req: SlotRequest): Slot[] {
  const now = req.now ?? new Date();
  const horizon = req.horizonDays ?? HORIZON_DAYS;
  const earliest = Math.max(req.from.getTime(), now.getTime());

  const blocked = req.bookings.map((b) => blockedInterval(b, req.bufferMin));

  const out: Slot[] = [];
  const dayMs = 86_400_000;

  // Start from midnight UTC of the first day so the weekday arithmetic is stable.
  const firstMidnight = new Date(req.from);
  firstMidnight.setUTCHours(0, 0, 0, 0);

  for (let d = 0; d < horizon; d++) {
    const dayStart = firstMidnight.getTime() + d * dayMs;
    const day = new Date(dayStart);
    const weekday = day.getUTCDay();

    const windows = req.windows.filter((w) => w.weekday === weekday);

    for (const w of windows) {
      // step through the window on a fixed grid so slots line up predictably
      for (let startMin = w.start_min; startMin < w.end_min; startMin += SLOT_STEP_MIN) {
        const endMin = startMin + req.durationMin;

        // rule 2: the whole event must fit
        if (endMin > w.end_min) continue;

        const slotStart = dayStart + startMin * 60_000;
        const slotEnd = dayStart + endMin * 60_000;

        // rule 4
        if (slotStart < earliest) continue;

        // rule 3, with buffers applied to the existing bookings and the new slot
        // needing to clear them
        const paddedStart = slotStart - req.bufferMin * 60_000;
        const paddedEnd = slotEnd + req.bufferMin * 60_000;

        const clash = blocked.some((b) =>
          overlaps(paddedStart, paddedEnd, b.start, b.end)
        );
        if (clash) continue;

        out.push({ start: toIso(new Date(slotStart)), end: toIso(new Date(slotEnd)) });
      }
    }
  }

  out.sort((a, b) => a.start.localeCompare(b.start));
  return out;
}

/** Group slots by their UTC calendar day, which is what the booking UI shows. */
export function groupByDay(slots: Slot[]): { day: string; slots: Slot[] }[] {
  const map = new Map<string, Slot[]>();
  for (const s of slots) {
    const day = s.start.slice(0, 10);
    if (!map.has(day)) map.set(day, []);
    map.get(day)!.push(s);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, list]) => ({ day, slots: list }));
}
