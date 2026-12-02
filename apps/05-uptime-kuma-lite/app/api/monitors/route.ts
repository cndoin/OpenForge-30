import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const METHODS = ["GET", "HEAD"];

export interface MonitorRow {
  id: number;
  name: string;
  url: string;
  method: string;
  interval_seconds: number;
  timeout_ms: number;
  expected_status: number;
  body_keyword: string;
  active: number;
  paused: number;
  created_at: string;
}

export async function GET() {
  try {
    const d = db();
    // Everything the list view needs in one round trip: last check, uptime over
    // the last 24h and the number of checks in that window. The alternative --
    // one request per monitor -- is how a monitoring dashboard becomes slow
    // enough that people stop looking at it.
    const monitors = d
      .prepare(
        `SELECT m.*,
                (SELECT ok FROM checks c WHERE c.monitor_id = m.id ORDER BY c.id DESC LIMIT 1) AS last_ok,
                (SELECT status FROM checks c WHERE c.monitor_id = m.id ORDER BY c.id DESC LIMIT 1) AS last_status,
                (SELECT response_ms FROM checks c WHERE c.monitor_id = m.id ORDER BY c.id DESC LIMIT 1) AS last_ms,
                (SELECT checked_at FROM checks c WHERE c.monitor_id = m.id ORDER BY c.id DESC LIMIT 1) AS last_checked,
                (SELECT COUNT(*) FROM checks c WHERE c.monitor_id = m.id
                   AND c.checked_at >= datetime('now','-1 day')) AS checks_24h,
                (SELECT COUNT(*) FROM checks c WHERE c.monitor_id = m.id
                   AND c.checked_at >= datetime('now','-1 day') AND c.ok = 1) AS ok_24h
         FROM monitors m
         ORDER BY m.id ASC`
      )
      .all();

    const openIncidents = d
      .prepare(
        `SELECT monitor_id, COUNT(*) AS n FROM incidents
         WHERE ended_at IS NULL GROUP BY monitor_id`
      )
      .all() as { monitor_id: number; n: number }[];

    return NextResponse.json({ monitors, openIncidents });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      url?: string;
      method?: string;
      interval_seconds?: number;
      timeout_ms?: number;
      expected_status?: number;
      body_keyword?: string;
    }>(req);

    const name = (body.name ?? "").trim();
    if (!name) return badRequest("name is required");
    if (name.length > 120) return badRequest("name too long");

    const rawUrl = (body.url ?? "").trim();
    if (!rawUrl) return badRequest("url is required");
    const url = /^[a-z]+:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return badRequest("that is not a valid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return badRequest("only http and https can be monitored");
    }

    const method = (body.method ?? "GET").toUpperCase();
    if (!METHODS.includes(method)) return badRequest("method must be GET or HEAD");

    const interval = Number(body.interval_seconds ?? 60);
    if (!Number.isFinite(interval) || interval < 10) {
      return badRequest("interval must be at least 10 seconds");
    }
    if (interval > 86400) return badRequest("interval cannot exceed a day");

    const timeout = Number(body.timeout_ms ?? 10000);
    if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 60000) {
      return badRequest("timeout must be between 1000 and 60000 ms");
    }

    const expected = Number(body.expected_status ?? 200);
    if (!Number.isInteger(expected) || expected < 100 || expected > 599) {
      return badRequest("expected_status must be a real HTTP status");
    }

    const d = db();
    const info = d
      .prepare(
        `INSERT INTO monitors (name, url, method, interval_seconds, timeout_ms, expected_status, body_keyword)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name,
        url,
        method,
        Math.round(interval),
        Math.round(timeout),
        expected,
        String(body.body_keyword ?? "").slice(0, 500)
      );

    const monitor = d
      .prepare("SELECT * FROM monitors WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ monitor }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
