import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  deriveComponentStatus,
  overallStatus,
  uptimePercent,
  validateComponentStatus,
  type ComponentStatus,
} from "@/lib/status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const d = db();

    const components = d
      .prepare("SELECT * FROM components ORDER BY position ASC, id ASC")
      .all() as { id: number; name: string; description: string; status: string }[];

    // One query for every open incident's component links, then group in memory.
    // A query per component would be N+1 and this page is the one a stranger loads
    // during an outage, which is exactly when it must not be slow.
    const openLinks = d
      .prepare(
        `SELECT ic.component_id, i.impact
         FROM incident_components ic
         JOIN incidents i ON i.id = ic.incident_id
         WHERE i.resolved_at IS NULL`
      )
      .all() as { component_id: number; impact: string }[];

    const openByComponent = new Map<number, { impact: string }[]>();
    for (const link of openLinks) {
      const list = openByComponent.get(link.component_id) ?? [];
      list.push({ impact: link.impact });
      openByComponent.set(link.component_id, list);
    }

    // Uptime needs each component's incident history, which is a different shape
    // from the open-incident lookup.
    const history = d
      .prepare(
        `SELECT ic.component_id, i.impact, i.created_at, i.resolved_at
         FROM incident_components ic
         JOIN incidents i ON i.id = ic.incident_id`
      )
      .all() as {
      component_id: number;
      impact: string;
      created_at: string;
      resolved_at: string | null;
    }[];

    const historyByComponent = new Map<
      number,
      { impact: string; created_at: string; resolved_at: string | null }[]
    >();
    for (const row of history) {
      const list = historyByComponent.get(row.component_id) ?? [];
      list.push({
        impact: row.impact,
        created_at: row.created_at,
        resolved_at: row.resolved_at,
      });
      historyByComponent.set(row.component_id, list);
    }

    const enriched = components.map((c) => ({
      ...c,
      status: deriveComponentStatus(
        c.status,
        openByComponent.get(c.id) ?? []
      ) as ComponentStatus,
      open_incidents: (openByComponent.get(c.id) ?? []).length,
      uptime_30d: uptimePercent(historyByComponent.get(c.id) ?? [], 30),
    }));

    const incidents = d
      .prepare(
        `SELECT * FROM incidents ORDER BY
           CASE WHEN resolved_at IS NULL THEN 0 ELSE 1 END,
           created_at DESC, id DESC
         LIMIT 50`
      )
      .all() as { id: number; created_at: string }[];

    const links = d
      .prepare(
        `SELECT ic.incident_id, c.id, c.name
         FROM incident_components ic JOIN components c ON c.id = ic.component_id`
      )
      .all() as { incident_id: number; id: number; name: string }[];

    const componentsByIncident = new Map<number, { id: number; name: string }[]>();
    for (const l of links) {
      const list = componentsByIncident.get(l.incident_id) ?? [];
      list.push({ id: l.id, name: l.name });
      componentsByIncident.set(l.incident_id, list);
    }

    // Day-by-day uptime strip for the last 30 days, worst status per day.
    const days: { day: string; status: ComponentStatus }[] = [];
    for (let i = 29; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      const affecting = incidents.filter((inc) => {
        const started = inc.created_at.slice(0, 10);
        return started === day;
      });
      // recompute the worst impact on that day
      let worst: ComponentStatus = "operational";
      for (const inc of affecting) {
        const row = d
          .prepare("SELECT impact FROM incidents WHERE id = ?")
          .get(inc.id) as { impact: string } | undefined;
        if (!row) continue;
        const mapped =
          row.impact === "critical"
            ? "major_outage"
            : row.impact === "major"
              ? "partial_outage"
              : "degraded_performance";
        const order: Record<string, number> = {
          operational: 0,
          under_maintenance: 1,
          degraded_performance: 2,
          partial_outage: 3,
          major_outage: 4,
        };
        if (order[mapped] > order[worst]) worst = mapped as ComponentStatus;
      }
      days.push({ day, status: worst });
    }

    return NextResponse.json({
      components: enriched,
      incidents: incidents.map((i) => ({
        ...i,
        components: componentsByIncident.get(i.id) ?? [],
      })),
      overall: overallStatus(enriched.map((c) => c.status)),
      days,
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; description?: string }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a component name is required");
    if (name.length > 120) return badRequest("name too long");

    const d = db();
    const max = d
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM components")
      .get() as { m: number };

    const info = d
      .prepare(
        "INSERT INTO components (name, description, position) VALUES (?, ?, ?)"
      )
      .run(name, String(body.description ?? "").slice(0, 500), max.m + 1);

    const component = d
      .prepare("SELECT * FROM components WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ component }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

/** Update a component: name, description, or the manual status override. */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      description?: string;
      status?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("component id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM components WHERE id = ?").get(id)) {
      return notFound("component not found");
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE components SET name = ? WHERE id = ?").run(name, id);
    }
    if (body.description !== undefined) {
      d.prepare("UPDATE components SET description = ? WHERE id = ?").run(
        String(body.description).slice(0, 500),
        id
      );
    }
    if (body.status !== undefined) {
      const status = validateComponentStatus(body.status);
      if (!status) return badRequest(`unknown component status: ${body.status}`);
      d.prepare("UPDATE components SET status = ? WHERE id = ?").run(status, id);
    }

    const component = d.prepare("SELECT * FROM components WHERE id = ?").get(id);
    return NextResponse.json({ component });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    // Number(null) is 0 and Number.isInteger(0) is true, so a missing id used to
    // be reported as "component not found" rather than "component id is required".
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("component id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM components WHERE id = ?").get(id)) {
      return notFound("component not found");
    }

    d.prepare("DELETE FROM incident_components WHERE component_id = ?").run(id);
    d.prepare("DELETE FROM components WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
