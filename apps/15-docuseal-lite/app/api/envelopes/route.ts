import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { deriveEnvelopeStatus, progressOf, type FieldRow } from "@/lib/signing";
import { optionalInt } from "@/lib/params";

export const dynamic = "force-dynamic";

/**
 * Create an envelope from a template.
 *
 * The signature_fields rows are COPIED from the template's fields at creation time
 * rather than referenced. If they were referenced, editing or deleting a template
 * field after somebody signed would retroactively change what the signed document
 * said. The copy is the record of what was actually put in front of the signer.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ template_id?: number; title?: string }>(req);

    const templateId = Number(body.template_id);
    if (!Number.isInteger(templateId)) return badRequest("template_id is required");

    const d = db();
    const template = d
      .prepare("SELECT * FROM templates WHERE id = ?")
      .get(templateId) as { name: string } | undefined;
    if (!template) return badRequest("that template does not exist");

    const fields = d
      .prepare("SELECT * FROM fields WHERE template_id = ? ORDER BY position ASC")
      .all(templateId) as {
      id: number;
      role: string;
      label: string;
      field_type: string;
    }[];

    if (fields.length === 0) return badRequest("that template has no fields");

    const title = String(body.title ?? template.name).trim().slice(0, 200);

    const create = d.transaction(() => {
      const info = d
        .prepare("INSERT INTO envelopes (template_id, title) VALUES (?, ?)")
        .run(templateId, title);
      const envelopeId = Number(info.lastInsertRowid);

      const insert = d.prepare(
        `INSERT INTO signature_fields (envelope_id, field_id, role, label, field_type)
         VALUES (?, ?, ?, ?, ?)`
      );
      for (const f of fields) {
        insert.run(envelopeId, f.id, f.role, f.label, f.field_type);
      }

      d.prepare(
        "INSERT INTO events (envelope_id, kind, detail) VALUES (?, 'created', ?)"
      ).run(envelopeId, `created from template "${template.name}"`);

      return envelopeId;
    });

    const id = create();
    const envelope = d.prepare("SELECT * FROM envelopes WHERE id = ?").get(id);
    return NextResponse.json({ envelope }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    // Number(null) is 0 and Number.isInteger(0) is true, so the old form sent a
    // bare list request into the detail branch looking for id 0.
    const id = optionalInt(url.searchParams.get("id"));
    const d = db();

    if (id !== null) {
      const envelope = d
        .prepare(
          `SELECT e.*, t.body AS template_body, t.name AS template_name
           FROM envelopes e JOIN templates t ON t.id = e.template_id
           WHERE e.id = ?`
        )
        .get(id);
      if (!envelope) return notFound("envelope not found");

      const fields = d
        .prepare(
          "SELECT * FROM signature_fields WHERE envelope_id = ? ORDER BY id ASC"
        )
        .all(id) as FieldRow[];

      const events = d
        .prepare("SELECT * FROM events WHERE envelope_id = ? ORDER BY id ASC")
        .all(id);

      return NextResponse.json({
        envelope,
        fields,
        events,
        progress: progressOf(fields),
        roles: [...new Set(fields.map((f) => f.role))],
      });
    }

    const rows = d
      .prepare(
        `SELECT e.*, t.name AS template_name,
                (SELECT COUNT(*) FROM signature_fields s WHERE s.envelope_id = e.id) AS total,
                (SELECT COUNT(*) FROM signature_fields s WHERE s.envelope_id = e.id AND s.signed_at IS NOT NULL) AS signed
         FROM envelopes e JOIN templates t ON t.id = e.template_id
         ORDER BY e.id DESC`
      )
      .all();
    return NextResponse.json({ envelopes: rows });
  } catch (err) {
    return handle(err);
  }
}

/** Decline an envelope. Declining is sticky: see deriveEnvelopeStatus. */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{ id?: number; action?: string; reason?: string }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("envelope id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM envelopes WHERE id = ?").get(id)) {
      return notFound("envelope not found");
    }

    if (body.action === "decline") {
      const reason = String(body.reason ?? "").trim().slice(0, 500);
      d.prepare("UPDATE envelopes SET status = 'declined' WHERE id = ?").run(id);
      d.prepare(
        "INSERT INTO events (envelope_id, kind, detail) VALUES (?, 'declined', ?)"
      ).run(id, reason || "declined without a reason");
    }

    const envelope = d.prepare("SELECT * FROM envelopes WHERE id = ?").get(id);
    return NextResponse.json({ envelope });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const id = optionalInt(url.searchParams.get("id"));
    if (id === null) return badRequest("envelope id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM envelopes WHERE id = ?").get(id)) {
      return notFound("envelope not found");
    }

    d.prepare("DELETE FROM signature_fields WHERE envelope_id = ?").run(id);
    d.prepare("DELETE FROM events WHERE envelope_id = ?").run(id);
    d.prepare("DELETE FROM envelopes WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}

/** Re-derive the stored status from the fields. Exported for the reconcile test. */
export async function PUT(req: Request) {
  try {
    const body = await readJson<{ id?: number }>(req);
    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("envelope id is required");

    const d = db();
    const envelope = d
      .prepare("SELECT * FROM envelopes WHERE id = ?")
      .get(id) as { status: string } | undefined;
    if (!envelope) return notFound("envelope not found");

    const fields = d
      .prepare("SELECT signed_at FROM signature_fields WHERE envelope_id = ?")
      .all(id) as { signed_at: string | null }[];

    const status = deriveEnvelopeStatus(fields, envelope.status);
    d.prepare("UPDATE envelopes SET status = ? WHERE id = ?").run(status, id);

    return NextResponse.json({ status });
  } catch (err) {
    return handle(err);
  }
}
