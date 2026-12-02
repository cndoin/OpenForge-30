import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import {
  validateImpact,
  validateIncidentStatus,
  INCIDENT_LABEL,
} from "@/lib/status";

export const dynamic = "force-dynamic";

/**
 * Create an incident.
 *
 * An incident is created with its first timeline update, because an incident with
 * no update is useless: the page would say "Investigating" with no explanation of
 * what is being investigated. Creating both in one transaction means there is no
 * window where the incident exists and the timeline is empty.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      title?: string;
      impact?: string;
      body?: string;
      component_ids?: number[];
    }>(req);

    const title = String(body.title ?? "").trim();
    if (!title) return badRequest("a title is required");
    if (title.length > 200) return badRequest("title too long");

    const impact = validateImpact(body.impact);
    if (!impact) return badRequest(`impact must be one of minor, major, critical`);

    const text = String(body.body ?? "").trim();
    if (!text) return badRequest("the first update needs some text");
    if (text.length > 5000) return badRequest("update text too long");

    const d = db();

    const componentIds = Array.isArray(body.component_ids)
      ? body.component_ids.map(Number).filter((n) => Number.isInteger(n))
      : [];

    // Validate every component id before writing anything, so a bad id cannot
    // leave a half-created incident behind.
    for (const id of componentIds) {
      if (!d.prepare("SELECT id FROM components WHERE id = ?").get(id)) {
        return badRequest(`no component with id ${id}`);
      }
    }

    const create = d.transaction(() => {
      const info = d
        .prepare(
          `INSERT INTO incidents (title, impact, status, body)
           VALUES (?, ?, 'investigating', ?)`
        )
        .run(title, impact, text);

      const incidentId = Number(info.lastInsertRowid);

      d.prepare(
        `INSERT INTO updates (incident_id, status, body)
         VALUES (?, 'investigating', ?)`
      ).run(incidentId, text);

      for (const componentId of componentIds) {
        d.prepare(
          "INSERT OR IGNORE INTO incident_components (incident_id, component_id) VALUES (?, ?)"
        ).run(incidentId, componentId);
      }

      return incidentId;
    });

    const id = create();
    const incident = d.prepare("SELECT * FROM incidents WHERE id = ?").get(id);
    return NextResponse.json({ incident }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    // see lib/params note: Number(null) is 0, which is a valid integer
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);

    const d = db();

    if (Number.isInteger(id)) {
      const incident = d.prepare("SELECT * FROM incidents WHERE id = ?").get(id);
      if (!incident) return badRequest("incident not found");

      const updates = d
        .prepare("SELECT * FROM updates WHERE incident_id = ? ORDER BY id ASC")
        .all(id);

      const components = d
        .prepare(
          `SELECT c.id, c.name FROM incident_components ic
           JOIN components c ON c.id = ic.component_id WHERE ic.incident_id = ?`
        )
        .all(id);

      return NextResponse.json({ incident, updates, components });
    }

    const incidents = d
      .prepare("SELECT * FROM incidents ORDER BY created_at DESC, id DESC LIMIT 100")
      .all();
    return NextResponse.json({ incidents });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Post a timeline update, and optionally change the incident status.
 *
 * Resolving is the case that needs care: `resolved_at` must be set exactly when the
 * status becomes resolved, and cleared if the incident is reopened. A status of
 * "resolved" with a null resolved_at would make the uptime calculation treat the
 * incident as still ongoing forever.
 */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      status?: string;
      body?: string;
      impact?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("incident id is required");

    const d = db();
    const incident = d
      .prepare("SELECT * FROM incidents WHERE id = ?")
      .get(id) as { status: string } | undefined;
    if (!incident) return badRequest("incident not found");

    if (body.impact !== undefined) {
      const impact = validateImpact(body.impact);
      if (!impact) return badRequest("unknown impact");
      d.prepare("UPDATE incidents SET impact = ? WHERE id = ?").run(impact, id);
    }

    if (body.status !== undefined) {
      const status = validateIncidentStatus(body.status);
      if (!status) return badRequest(`unknown incident status: ${body.status}`);

      if (status === "resolved") {
        d.prepare(
          "UPDATE incidents SET status = ?, resolved_at = datetime('now') WHERE id = ?"
        ).run(status, id);
      } else {
        // reopening clears the resolution time, otherwise the incident looks
        // resolved to the uptime maths no matter what the status column says
        d.prepare(
          "UPDATE incidents SET status = ?, resolved_at = NULL WHERE id = ?"
        ).run(status, id);
      }
    }

    if (body.body !== undefined) {
      const text = String(body.body).trim();
      if (!text) return badRequest("an update needs some text");

      const status = body.status
        ? (validateIncidentStatus(body.status) ?? incident.status)
        : incident.status;

      d.prepare(
        "INSERT INTO updates (incident_id, status, body) VALUES (?, ?, ?)"
      ).run(id, status, text);
    }

    d.prepare("UPDATE incidents SET updated_at = datetime('now') WHERE id = ?").run(id);

    const updated = d.prepare("SELECT * FROM incidents WHERE id = ?").get(id);
    return NextResponse.json({ incident: updated });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("incident id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM incidents WHERE id = ?").get(id)) {
      return badRequest("incident not found");
    }

    d.prepare("DELETE FROM updates WHERE incident_id = ?").run(id);
    d.prepare("DELETE FROM incident_components WHERE incident_id = ?").run(id);
    d.prepare("DELETE FROM incidents WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}

/** Human labels, so the client does not carry a second copy of them. */
export async function OPTIONS() {
  return NextResponse.json({ labels: INCIDENT_LABEL });
}
