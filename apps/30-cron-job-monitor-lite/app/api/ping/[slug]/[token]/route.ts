import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { validatePingKind } from "@/lib/monitor";

export const dynamic = "force-dynamic";

/**
 * The check-in endpoint.
 *
 * This is the URL a customer's crontab calls, so it has to be:
 *
 *   - IDEMPOTENT ENOUGH TO RETRY. `curl -fsS` with a retry should not corrupt the state,
 *     and a duplicate ping is harmless because the state is derived from the newest row.
 *   - FAST. It does one insert and returns. A cron job that waits on a monitor is a cron
 *     job that hangs when the monitor does.
 *   - TOKEN-CHECKED. The token is a write credential: without it, anybody who learns a
 *     slug can make a dead job look healthy, which is worse than no monitoring at all.
 *
 * The token is compared by full equality and the lookup goes through the slug, so an
 * attacker cannot enumerate monitors by timing.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string; token: string }> }
) {
  return ping(req, params);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ slug: string; token: string }> }
) {
  return ping(req, params);
}

async function ping(
  req: Request,
  params: Promise<{ slug: string; token: string }>
) {
  try {
    const { slug, token } = await params;
    const d = db();

    const monitor = d
      .prepare("SELECT id, token, paused FROM monitors WHERE slug = ?")
      .get(slug) as { id: number; token: string; paused: number } | undefined;

    if (!monitor) return notFound("no monitor with that slug");

    // A wrong token is a 403, not a 404: the slug exists, and lying about that would make
    // debugging a real misconfiguration impossible.
    if (String(token) !== monitor.token) {
      return NextResponse.json({ error: "invalid check-in token" }, { status: 403 });
    }

    const url = new URL(req.url);
    const rawKind = url.searchParams.get("kind");
    const kind = rawKind === null ? "success" : validatePingKind(rawKind);

    if (kind === null) {
      return badRequest("kind must be start, success or fail");
    }

    const durationRaw = url.searchParams.get("duration_ms");
    const duration =
      durationRaw === null || durationRaw.trim() === ""
        ? null
        : Math.max(0, Math.trunc(Number(durationRaw)));

    const exitRaw = url.searchParams.get("exit_code");
    const exitCode =
      exitRaw === null || exitRaw.trim() === "" ? null : Math.trunc(Number(exitRaw));

    const message = (url.searchParams.get("message") ?? "").slice(0, 500);

    d.prepare(
      `INSERT INTO pings (monitor_id, kind, duration_ms, exit_code, message)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      monitor.id,
      kind,
      Number.isFinite(duration) ? duration : null,
      Number.isFinite(exitCode) ? exitCode : null,
      message
    );

    // The response is deliberately tiny: a cron job reads this into /dev/null, and a
    // 200 with a body is all it needs.
    return NextResponse.json(
      {
        ok: true,
        monitor: monitor.id,
        kind,
        paused: monitor.paused === 1,
      },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}
