import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const monitorId = Number(id);
    if (!Number.isInteger(monitorId)) return badRequest("bad monitor id");

    const d = db();
    const monitor = d.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId);
    if (!monitor) return notFound("monitor not found");

    const checks = d
      .prepare(
        "SELECT * FROM checks WHERE monitor_id = ? ORDER BY id DESC LIMIT 100"
      )
      .all(monitorId);

    const incidents = d
      .prepare(
        "SELECT * FROM incidents WHERE monitor_id = ? ORDER BY id DESC LIMIT 50"
      )
      .all(monitorId);

    return NextResponse.json({ monitor, checks, incidents });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const monitorId = Number(id);
    if (!Number.isInteger(monitorId)) return badRequest("bad monitor id");

    const body = await readJson<{
      name?: string;
      paused?: boolean;
      interval_seconds?: number;
    }>(req);

    const d = db();
    const existing = d.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId);
    if (!existing) return notFound("monitor not found");

    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) return badRequest("name cannot be empty");
      d.prepare("UPDATE monitors SET name = ? WHERE id = ?").run(n, monitorId);
    }
    if (body.paused !== undefined) {
      d.prepare("UPDATE monitors SET paused = ? WHERE id = ?").run(
        body.paused ? 1 : 0,
        monitorId
      );
    }
    if (body.interval_seconds !== undefined) {
      const n = Number(body.interval_seconds);
      if (!Number.isFinite(n) || n < 10) return badRequest("interval too small");
      d.prepare("UPDATE monitors SET interval_seconds = ? WHERE id = ?").run(
        Math.round(n),
        monitorId
      );
    }

    const monitor = d.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId);
    return NextResponse.json({ monitor });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const monitorId = Number(id);
    if (!Number.isInteger(monitorId)) return badRequest("bad monitor id");

    const d = db();
    const existing = d.prepare("SELECT id FROM monitors WHERE id = ?").get(monitorId);
    if (!existing) return notFound("monitor not found");

    d.prepare("DELETE FROM checks WHERE monitor_id = ?").run(monitorId);
    d.prepare("DELETE FROM incidents WHERE monitor_id = ?").run(monitorId);
    d.prepare("DELETE FROM monitors WHERE id = ?").run(monitorId);
    return NextResponse.json({ deleted: monitorId });
  } catch (err) {
    return handle(err);
  }
}
