import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Test-only: move a monitor's ping timestamps backwards.
 *
 * WHY THIS EXISTS. Every interesting behaviour of a cron monitor is a function of elapsed
 * time, and the only way to test "62 minutes after the last check-in" without this is to
 * sleep for 62 minutes. A suite that takes an hour is a suite nobody runs.
 *
 * WHY IT IS OFF BY DEFAULT. An endpoint that can rewrite history is a way to make a dead
 * job look healthy, which is the exact thing this product exists to prevent. So it is
 * gated behind an explicit environment flag that the test harness sets and nothing else
 * does. In any normal deployment `ALLOW_TEST_BACKDATE` is unset, and this route answers
 * 404 -- not 403, because a 403 would advertise that the capability is there.
 *
 * The Playwright config sets the flag for the server it starts. That means the flag is
 * demonstrably required: if it were not, the tests would pass with it removed.
 */
export async function POST(req: Request) {
  if (process.env.ALLOW_TEST_BACKDATE !== "1") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  try {
    const body = await readJson<{ monitor_id?: number; minutes?: number }>(req);

    const monitorId = Number(body.monitor_id);
    if (!Number.isInteger(monitorId)) return badRequest("monitor_id is required");

    const minutes = Math.trunc(Number(body.minutes));
    if (!Number.isFinite(minutes) || minutes < 0) {
      return badRequest("minutes must be zero or greater");
    }

    const d = db();
    if (!d.prepare("SELECT id FROM monitors WHERE id = ?").get(monitorId)) {
      return badRequest("monitor not found");
    }

    // Shift every ping of this monitor back by the same amount, so their relative order
    // and each individual gap are preserved. Only the newest one matters to evaluate(),
    // but shifting them all keeps the history coherent for the uptime window.
    d.prepare(
      `UPDATE pings
       SET created_at = datetime(created_at, ?)
       WHERE monitor_id = ?`
    ).run(`-${minutes} minutes`, monitorId);

    const newest = d
      .prepare(
        "SELECT created_at FROM pings WHERE monitor_id = ? ORDER BY id DESC LIMIT 1"
      )
      .get(monitorId) as { created_at: string } | undefined;

    return NextResponse.json({
      backdated: monitorId,
      minutes,
      newest_ping_at: newest?.created_at ?? null,
    });
  } catch (err) {
    return handle(err);
  }
}
