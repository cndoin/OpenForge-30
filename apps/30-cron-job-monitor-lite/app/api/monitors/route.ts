import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  clampMinutes,
  checkInCommand,
  evaluate,
  failCommand,
  newToken,
  parseStoredTime,
  slugify,
  uniqueSlug,
  uptimePercent,
  type LastPing,
} from "@/lib/monitor";

export const dynamic = "force-dynamic";

function originOf(req: Request): string {
  const configured = process.env.PUBLIC_ORIGIN;
  if (configured) return configured.replace(/\/+$/, "");
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}`;
}

interface MonitorRow {
  id: number;
  name: string;
  slug: string;
  period_minutes: number;
  grace_minutes: number;
  token: string;
  paused: number;
}

function lastPingFor(monitorId: number): LastPing | null {
  const row = db()
    .prepare(
      "SELECT kind, created_at FROM pings WHERE monitor_id = ? ORDER BY id DESC LIMIT 1"
    )
    .get(monitorId) as LastPing | undefined;
  return row ?? null;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();
    const origin = originOf(req);

    if (Number.isInteger(id)) {
      const monitor = d.prepare("SELECT * FROM monitors WHERE id = ?").get(id) as
        | MonitorRow
        | undefined;
      if (!monitor) return notFound("monitor not found");

      const pings = d
        .prepare("SELECT * FROM pings WHERE monitor_id = ? ORDER BY id DESC LIMIT 100")
        .all(id) as {
        id: number;
        kind: string;
        duration_ms: number | null;
        exit_code: number | null;
        message: string;
        created_at: string;
      }[];

      const now = new Date();
      const evaluation = evaluate(monitor, latestOf(pings), now);

      return NextResponse.json({
        monitor: {
          ...monitor,
          // The token is a write credential. The dashboard needs it to show the command,
          // so it is returned here -- this endpoint is the admin view, not a public one.
          check_in: checkInCommand(origin, monitor.slug, monitor.token),
          fail: failCommand(origin, monitor.slug, monitor.token),
        },
        evaluation,
        uptime: {
          day: uptimePercent(pings, 1440, now),
          week: uptimePercent(pings, 10080, now),
        },
        pings,
      });
    }

    const monitors = d
      .prepare("SELECT * FROM monitors ORDER BY id ASC")
      .all() as MonitorRow[];

    const now = new Date();
    const rows = monitors.map((monitor) => {
      const last = lastPingFor(monitor.id);
      return {
        ...monitor,
        evaluation: evaluate(monitor, last, now),
        last_ping_at: last?.created_at ?? null,
        ping_count: (
          d
            .prepare("SELECT COUNT(*) AS n FROM pings WHERE monitor_id = ?")
            .get(monitor.id) as { n: number }
        ).n,
      };
    });

    return NextResponse.json({ monitors: rows });
  } catch (err) {
    return handle(err);
  }
}

/**
 * The newest row of a DESC-ordered list.
 *
 * The pings query is `ORDER BY id DESC`, so index 0 is the NEWEST. Taking the last element
 * instead judges the monitor by its first-ever ping: a job that just checked in still looks
 * overdue, and nothing later can ever change the verdict.
 */
function latestOf(pings: { kind: string; created_at: string }[]): LastPing | null {
  if (pings.length === 0) return null;
  return pings[0];
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      period_minutes?: number;
      grace_minutes?: number;
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a name is required");
    if (name.length > 120) return badRequest("name too long");

    const d = db();
    const taken = new Set(
      (d.prepare("SELECT slug FROM monitors").all() as { slug: string }[]).map(
        (r) => r.slug
      )
    );

    const slug = uniqueSlug(slugify(name), taken);
    const period = clampMinutes(body.period_minutes, 60, 1, 525600);
    const grace = clampMinutes(body.grace_minutes, 5, 0, 1440);

    const info = d
      .prepare(
        "INSERT INTO monitors (name, slug, period_minutes, grace_minutes, token) VALUES (?, ?, ?, ?, ?)"
      )
      .run(name.slice(0, 120), slug, period, grace, newToken());

    const monitor = d.prepare("SELECT * FROM monitors WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ monitor }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      period_minutes?: number;
      grace_minutes?: number;
      paused?: boolean;
      rotate_token?: boolean;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("monitor id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM monitors WHERE id = ?").get(id)) {
      return notFound("monitor not found");
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE monitors SET name = ? WHERE id = ?").run(name.slice(0, 120), id);
    }
    if (body.period_minutes !== undefined) {
      d.prepare("UPDATE monitors SET period_minutes = ? WHERE id = ?").run(
        clampMinutes(body.period_minutes, 60, 1, 525600),
        id
      );
    }
    if (body.grace_minutes !== undefined) {
      d.prepare("UPDATE monitors SET grace_minutes = ? WHERE id = ?").run(
        clampMinutes(body.grace_minutes, 5, 0, 1440),
        id
      );
    }
    if (body.paused !== undefined) {
      d.prepare("UPDATE monitors SET paused = ? WHERE id = ?").run(
        body.paused ? 1 : 0,
        id
      );
    }
    if (body.rotate_token) {
      // A leaked check-in URL is a write credential for this monitor, so rotating it
      // without deleting the monitor has to be possible.
      d.prepare("UPDATE monitors SET token = ? WHERE id = ?").run(newToken(), id);
    }

    const monitor = d.prepare("SELECT * FROM monitors WHERE id = ?").get(id);
    return NextResponse.json({ monitor });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("monitor id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM monitors WHERE id = ?").get(id)) {
      return notFound("monitor not found");
    }

    // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
    // PRAGMA foreign_keys on, which this connection does not set.
    d.prepare("DELETE FROM pings WHERE monitor_id = ?").run(id);
    d.prepare("DELETE FROM monitors WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
