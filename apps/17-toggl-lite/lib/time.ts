/**
 * Time tracking rules.
 *
 * A timer looks like a two-field CRUD app and is not. The rules that decide whether
 * the reported hours are true:
 *
 *   1. Only ONE timer may run at a time. Two running entries at once means the
 *      person's hours are counted twice, and nobody notices until the invoice is
 *      wrong. Enforced with a partial UNIQUE index -- not a check -- so two
 *      simultaneous starts cannot both succeed.
 *
 *   2. A duration is never negative. If the system clock moves backwards, or a
 *      user types an end time before the start, the result must be zero rather than
 *      a negative number silently reducing the day's total.
 *
 *   3. Time is stored as UTC ISO strings and only converted for display in the
 *      group-by-day step, which takes an explicit offset. A tracker that groups by
 *      the SERVER's timezone gives a remote worker in a different zone a wrong day.
 */

export interface EntryRow {
  id: number;
  project_id: number;
  description: string;
  started_at: string;
  stopped_at: string | null;
  billable: number;
}

/**
 * Seconds between two ISO timestamps.
 *
 * Clamped at zero: a negative duration is never a real answer, and letting one
 * through subtracts from a total where the user cannot see where the loss came
 * from.
 */
export function durationSeconds(
  startedAt: string,
  stoppedAt: string | null,
  now = new Date()
): number {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return 0;

  const end = stoppedAt ? Date.parse(stoppedAt) : now.getTime();
  if (Number.isNaN(end)) return 0;

  return Math.max(0, Math.floor((end - start) / 1000));
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function formatDurationShort(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

/**
 * Group seconds by calendar day in a GIVEN timezone offset.
 *
 * The offset is passed in rather than read from the server, because the question
 * "how many hours did I work on Tuesday" belongs to the user's timezone. A server
 * in UTC answering for somebody in UTC+8 puts their evening work on the previous
 * day, every day, and the weekly total looks plausible while being wrong.
 *
 * @param offsetMinutes minutes EAST of UTC (UTC+8 is 480)
 */
export function groupByDay(
  entries: { started_at: string; seconds: number }[],
  offsetMinutes = 0
): { day: string; seconds: number }[] {
  const map = new Map<string, number>();

  for (const entry of entries) {
    const ms = Date.parse(entry.started_at);
    if (Number.isNaN(ms)) continue;

    // shift into the display zone, then take the date part
    const shifted = new Date(ms + offsetMinutes * 60_000);
    const day = shifted.toISOString().slice(0, 10);

    map.set(day, (map.get(day) ?? 0) + entry.seconds);
  }

  return [...map.entries()]
    .map(([day, seconds]) => ({ day, seconds }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** The start of "today" in a given offset, as an ISO string. */
export function startOfDay(offsetMinutes: number, now = new Date()): string {
  const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
  const iso = shifted.toISOString().slice(0, 10);
  const midnightLocal = Date.parse(`${iso}T00:00:00Z`) - offsetMinutes * 60_000;
  return new Date(midnightLocal).toISOString();
}

export function validateIsoTimestamp(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

export function formatMoney(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  return `${negative ? "-" : ""}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}

/** Earnings from seconds at an hourly rate in cents. Rounded once, half up. */
export function earningsCents(seconds: number, hourlyRateCents: number): number {
  return Math.round((Math.max(0, seconds) / 3600) * hourlyRateCents);
}
