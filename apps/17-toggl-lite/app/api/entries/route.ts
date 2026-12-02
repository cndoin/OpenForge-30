import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  durationSeconds,
  earningsCents,
  validateIsoTimestamp,
  type EntryRow,
} from "@/lib/time";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    const running = d
      .prepare(
        `SELECT e.*, p.name AS project_name, p.color, p.rate_cents
         FROM entries e JOIN projects p ON p.id = e.project_id
         WHERE e.stopped_at IS NULL LIMIT 1`
      )
      .get() as (EntryRow & { project_name: string; rate_cents: number }) | undefined;

    if (Number.isInteger(id)) {
      const entry = d
        .prepare(
          `SELECT e.*, p.name AS project_name, p.color, p.rate_cents
           FROM entries e JOIN projects p ON p.id = e.project_id WHERE e.id = ?`
        )
        .get(id) as (EntryRow & { project_name: string; rate_cents: number }) | undefined;
      if (!entry) return notFound("entry not found");

      const seconds = durationSeconds(entry.started_at, entry.stopped_at);
      return NextResponse.json({
        entry: { ...entry, seconds },
        earnings_cents: entry.billable
          ? earningsCents(seconds, entry.rate_cents)
          : 0,
      });
    }

    const entries = d
      .prepare(
        `SELECT e.*, p.name AS project_name, p.color, p.rate_cents
         FROM entries e JOIN projects p ON p.id = e.project_id
         ORDER BY e.started_at DESC, e.id DESC
         LIMIT 500`
      )
      .all() as (EntryRow & { project_name: string; color: string; rate_cents: number })[];

    const enriched = entries.map((e) => {
      const seconds = durationSeconds(e.started_at, e.stopped_at);
      return {
        ...e,
        seconds,
        earnings_cents: e.billable ? earningsCents(seconds, e.rate_cents) : 0,
      };
    });

    const totalSeconds = enriched.reduce((n, e) => n + e.seconds, 0);
    const billableSeconds = enriched
      .filter((e) => e.billable)
      .reduce((n, e) => n + e.seconds, 0);
    const totalEarnings = enriched.reduce((n, e) => n + e.earnings_cents, 0);

    const runningSeconds = running
      ? durationSeconds(running.started_at, null)
      : 0;

    return NextResponse.json({
      entries: enriched,
      running: running ? { ...running, seconds: runningSeconds } : null,
      totals: {
        seconds: totalSeconds,
        billable_seconds: billableSeconds,
        earnings_cents: totalEarnings,
        entry_count: enriched.length,
      },
    });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Start a timer.
 *
 * The "only one running" rule is enforced by the partial UNIQUE index, not by a
 * check here. Two simultaneous starts would both pass a SELECT, and the person's
 * hours would then be counted twice. Catch the constraint and report it plainly.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      project_id?: number;
      description?: string;
      started_at?: string;
      billable?: boolean;
    }>(req);

    const projectId = Number(body.project_id);
    if (!Number.isInteger(projectId)) return badRequest("project_id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM projects WHERE id = ?").get(projectId)) {
      return badRequest("that project does not exist");
    }

    const startedAt =
      validateIsoTimestamp(body.started_at) ?? new Date().toISOString();

    try {
      const info = d
        .prepare(
          `INSERT INTO entries (project_id, description, started_at, billable)
           VALUES (?, ?, ?, ?)`
        )
        .run(
          projectId,
          String(body.description ?? "").slice(0, 500),
          startedAt,
          body.billable === false ? 0 : 1
        );

      const entry = d.prepare("SELECT * FROM entries WHERE id = ?").get(
        info.lastInsertRowid
      );
      return NextResponse.json({ entry }, { status: 201 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("UNIQUE") || message.includes("constraint")) {
        const current = d
          .prepare(
            `SELECT e.id, p.name FROM entries e JOIN projects p ON p.id = e.project_id
             WHERE e.stopped_at IS NULL LIMIT 1`
          )
          .get() as { id: number; name: string } | undefined;
        return NextResponse.json(
          {
            error: current
              ? `a timer is already running (${current.name}) — stop it first`
              : "a timer is already running",
            running_id: current?.id ?? null,
          },
          { status: 409 }
        );
      }
      throw err;
    }
  } catch (err) {
    return handle(err);
  }
}

/**
 * Stop the running timer, or create a completed entry directly.
 *
 * Stopping is a conditional UPDATE so the same timer cannot be stopped twice with
 * two different end times.
 */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      action?: string;
      stopped_at?: string;
      description?: string;
      billable?: boolean;
    }>(req);

    const d = db();

    if (body.action === "stop" || body.id !== undefined) {
      let id: number;

      if (body.action === "stop" && body.id === undefined) {
        const running = d
          .prepare("SELECT id FROM entries WHERE stopped_at IS NULL LIMIT 1")
          .get() as { id: number } | undefined;
        if (!running) return badRequest("no timer is running");
        id = running.id;
      } else {
        id = Number(body.id);
        if (!Number.isInteger(id)) return badRequest("entry id is required");
      }

      const entry = d
        .prepare("SELECT * FROM entries WHERE id = ?")
        .get(id) as EntryRow | undefined;
      if (!entry) return notFound("entry not found");

      if (body.stopped_at !== undefined) {
        const stoppedAt = validateIsoTimestamp(body.stopped_at);
        if (!stoppedAt) return badRequest("stopped_at must be a valid timestamp");

        // A duration is never negative. A clock that moved backwards, or a typo,
        // must not subtract from the day's total where nobody can see it.
        if (Date.parse(stoppedAt) < Date.parse(entry.started_at)) {
          return badRequest("the end time cannot be before the start time");
        }

        const updated = d
          .prepare(
            "UPDATE entries SET stopped_at = ? WHERE id = ? AND stopped_at IS NULL"
          )
          .run(stoppedAt, id);

        if (updated.changes === 0) {
          return NextResponse.json(
            { error: "this entry has already been stopped" },
            { status: 409 }
          );
        }
      } else if (entry.stopped_at === null) {
        const updated = d
          .prepare(
            "UPDATE entries SET stopped_at = ? WHERE id = ? AND stopped_at IS NULL"
          )
          .run(new Date().toISOString(), id);

        if (updated.changes === 0) {
          return NextResponse.json(
            { error: "this entry has already been stopped" },
            { status: 409 }
          );
        }
      }

      if (body.description !== undefined) {
        d.prepare("UPDATE entries SET description = ? WHERE id = ?").run(
          String(body.description).slice(0, 500),
          id
        );
      }
      if (body.billable !== undefined) {
        d.prepare("UPDATE entries SET billable = ? WHERE id = ?").run(
          body.billable ? 1 : 0,
          id
        );
      }

      const updatedEntry = d
        .prepare("SELECT * FROM entries WHERE id = ?")
        .get(id) as EntryRow;
      return NextResponse.json({
        entry: {
          ...updatedEntry,
          seconds: durationSeconds(updatedEntry.started_at, updatedEntry.stopped_at),
        },
      });
    }

    return badRequest("nothing to do");
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("entry id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM entries WHERE id = ?").get(id)) {
      return notFound("entry not found");
    }

    d.prepare("DELETE FROM entries WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
