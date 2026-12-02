import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Run one check against one monitor.
 *
 * The interesting logic is not the HTTP request, it is the incident lifecycle:
 *
 *   failing check + no open incident  -> open one
 *   failing check + open incident     -> leave it alone
 *   passing check + open incident     -> close it
 *   passing check + no incident       -> nothing
 *
 * The common bug is opening a new incident on every failed check, which turns a
 * ten-minute outage into ten incidents and makes the incident list useless. The
 * second common bug is closing on the first success, which flaps. A recovery
 * threshold would be the next step; it is not implemented here and the README
 * says so rather than implying it exists.
 */

const MAX_REDIRECTS = 3;

interface CheckOutcome {
  ok: boolean;
  status: number;
  responseMs: number;
  error: string;
}

async function performCheck(monitor: {
  url: string;
  method: string;
  timeout_ms: number;
  expected_status: number;
  body_keyword: string;
}): Promise<CheckOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), monitor.timeout_ms);
  const started = Date.now();

  try {
    let res = await fetch(monitor.url, {
      method: monitor.method,
      redirect: "manual",
      signal: controller.signal,
      headers: { "user-agent": "OpenForge-UptimeKumaLite/1.0" },
    });

    // Follow redirects by hand so the count is bounded and every hop is timed.
    // fetch's own redirect handling would hide which hop failed.
    let hops = 0;
    while (
      res.status >= 300 &&
      res.status < 400 &&
      hops < MAX_REDIRECTS &&
      res.headers.get("location")
    ) {
      const next = new URL(res.headers.get("location")!, monitor.url).toString();
      res = await fetch(next, {
        method: monitor.method,
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": "OpenForge-UptimeKumaLite/1.0" },
      });
      hops++;
    }

    const ms = Date.now() - started;

    if (res.status !== monitor.expected_status) {
      return {
        ok: false,
        status: res.status,
        responseMs: ms,
        error: `expected ${monitor.expected_status}, got ${res.status}`,
      };
    }

    if (monitor.body_keyword) {
      const text = await res.text();
      if (!text.includes(monitor.body_keyword)) {
        return {
          ok: false,
          status: res.status,
          responseMs: ms,
          error: `body did not contain "${monitor.body_keyword}"`,
        };
      }
    }

    return { ok: true, status: res.status, responseMs: ms, error: "" };
  } catch (err) {
    const ms = Date.now() - started;
    const message =
      err instanceof Error && err.name === "AbortError"
        ? `timed out after ${monitor.timeout_ms}ms`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, status: 0, responseMs: ms, error: message };
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const monitorId = Number(id);
    if (!Number.isInteger(monitorId)) return badRequest("bad monitor id");

    const d = db();
    const monitor = d
      .prepare("SELECT * FROM monitors WHERE id = ?")
      .get(monitorId) as
      | {
          id: number;
          url: string;
          method: string;
          timeout_ms: number;
          expected_status: number;
          body_keyword: string;
          paused: number;
        }
      | undefined;
    if (!monitor) return notFound("monitor not found");

    if (monitor.paused) {
      return NextResponse.json(
        { skipped: true, reason: "monitor is paused" },
        { status: 200 }
      );
    }

    const outcome = await performCheck(monitor);

    d.prepare(
      "INSERT INTO checks (monitor_id, ok, status, response_ms, error) VALUES (?, ?, ?, ?, ?)"
    ).run(
      monitorId,
      outcome.ok ? 1 : 0,
      outcome.status,
      outcome.responseMs,
      outcome.error
    );

    const open = d
      .prepare(
        "SELECT id FROM incidents WHERE monitor_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1"
      )
      .get(monitorId) as { id: number } | undefined;

    let incidentAction: "opened" | "closed" | "none" = "none";

    if (!outcome.ok && !open) {
      d.prepare(
        "INSERT INTO incidents (monitor_id, cause) VALUES (?, ?)"
      ).run(monitorId, outcome.error);
      incidentAction = "opened";
    } else if (outcome.ok && open) {
      d.prepare(
        "UPDATE incidents SET ended_at = datetime('now') WHERE id = ?"
      ).run(open.id);
      incidentAction = "closed";
    }

    // Keep the check history bounded. A monitoring tool that grows forever is a
    // monitoring tool that eventually fills the disk it is meant to watch.
    d.prepare(
      `DELETE FROM checks WHERE monitor_id = ? AND id NOT IN (
         SELECT id FROM checks WHERE monitor_id = ? ORDER BY id DESC LIMIT 500
       )`
    ).run(monitorId, monitorId);

    const check = d
      .prepare("SELECT * FROM checks WHERE monitor_id = ? ORDER BY id DESC LIMIT 1")
      .get(monitorId);

    return NextResponse.json({ check, ...outcome, incidentAction });
  } catch (err) {
    return handle(err);
  }
}
