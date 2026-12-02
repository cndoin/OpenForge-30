import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Run every due check. Called by the dashboard on an interval, and by anyone who
 * wants to put it on a real scheduler.
 *
 * "Due" is computed from interval_seconds and the last check, so this endpoint is
 * idempotent with respect to time: calling it every five seconds does not multiply
 * the check rate for a monitor configured to run every sixty.
 *
 * It is deliberately not a long-running background loop. A background timer in a
 * Next.js route handler does not survive across the server's own lifecycle, and a
 * monitoring tool whose checker silently stopped is worse than one you have to
 * poke. /api/checks/due is something a cron job can call and something the
 * dashboard can poll, and both are honest about when they ran.
 */
export async function POST() {
  try {
    const d = db();

    const due = d
      .prepare(
        `SELECT m.id
         FROM monitors m
         WHERE m.paused = 0
           AND (
             NOT EXISTS (SELECT 1 FROM checks c WHERE c.monitor_id = m.id)
             OR (
               SELECT c.checked_at FROM checks c
               WHERE c.monitor_id = m.id ORDER BY c.id DESC LIMIT 1
             ) <= datetime('now', '-' || m.interval_seconds || ' seconds')
           )`
      )
      .all() as { id: number }[];

    return NextResponse.json({ due: due.map((r) => r.id) });
  } catch (err) {
    return handle(err);
  }
}
