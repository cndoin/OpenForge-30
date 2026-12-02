import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  deriveEnvelopeStatus,
  validateValue,
  type FieldRow,
} from "@/lib/signing";

export const dynamic = "force-dynamic";

/**
 * Sign one field.
 *
 * Three rules, each of which a demo would skip:
 *
 *  1. The field must belong to this envelope.
 *  2. The signer's role must own the field. Without this the first recipient can
 *     sign everywhere, and a two-party agreement becomes a one-party agreement
 *     with two names on it.
 *  3. The field must not already be signed. The check is a conditional UPDATE
 *     whose affected-row count decides the winner, so two simultaneous submissions
 *     cannot both succeed and the second one cannot overwrite the first's
 *     timestamp -- which is the single piece of evidence a signature exists for.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const envelopeId = Number(id);
    if (!Number.isInteger(envelopeId)) return badRequest("bad envelope id");

    const body = await readJson<{
      field_id?: number;
      role?: string;
      value?: string;
    }>(req);

    const fieldId = Number(body.field_id);
    if (!Number.isInteger(fieldId)) return badRequest("field_id is required");

    const role = String(body.role ?? "").trim();
    if (!role) return badRequest("a signing role is required");

    const d = db();
    const envelope = d
      .prepare("SELECT * FROM envelopes WHERE id = ?")
      .get(envelopeId) as { status: string } | undefined;
    if (!envelope) return notFound("envelope not found");

    if (envelope.status === "declined") {
      return badRequest("this envelope was declined and can no longer be signed");
    }

    const field = d
      .prepare("SELECT * FROM signature_fields WHERE id = ? AND envelope_id = ?")
      .get(fieldId, envelopeId) as FieldRow | undefined;
    if (!field) return notFound("no such field on this envelope");

    // rule 2: a signer signs only their own role's fields
    if (field.role !== role) {
      return NextResponse.json(
        {
          error: `this field belongs to "${field.role}", not "${role}"`,
          field_role: field.role,
        },
        { status: 403 }
      );
    }

    // rule 3, fast path: tell the caller plainly rather than silently no-op'ing
    if (field.signed_at) {
      return NextResponse.json(
        {
          error: "this field has already been signed",
          signed_at: field.signed_at,
        },
        { status: 409 }
      );
    }

    const value = validateValue(field.field_type, body.value);
    if (value === null) {
      return badRequest(
        field.field_type === "date"
          ? "a date field needs a real ISO date (YYYY-MM-DD)"
          : `that is not a valid ${field.field_type} value`
      );
    }

    // rule 3, authoritative: the WHERE clause is the guard. A concurrent second
    // request updates zero rows and is rejected, even though both passed the check
    // above.
    const updated = d
      .prepare(
        `UPDATE signature_fields
         SET value = ?, signed_at = datetime('now')
         WHERE id = ? AND envelope_id = ? AND signed_at IS NULL`
      )
      .run(value, fieldId, envelopeId);

    if (updated.changes === 0) {
      return NextResponse.json(
        { error: "this field has already been signed" },
        { status: 409 }
      );
    }

    // Record who signed what, so the audit trail is not reconstructed later.
    d.prepare(
      "INSERT INTO events (envelope_id, kind, detail) VALUES (?, 'signed', ?)"
    ).run(envelopeId, `${role} signed "${field.label}"`);

    const fields = d
      .prepare("SELECT * FROM signature_fields WHERE envelope_id = ? ORDER BY id ASC")
      .all(envelopeId) as FieldRow[];

    const status = deriveEnvelopeStatus(fields, envelope.status);
    if (status !== envelope.status) {
      d.prepare(
        `UPDATE envelopes SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN datetime('now') ELSE completed_at END WHERE id = ?`
      ).run(status, status, envelopeId);

      if (status === "completed") {
        d.prepare(
          "INSERT INTO events (envelope_id, kind, detail) VALUES (?, 'completed', ?)"
        ).run(envelopeId, "all fields signed");
      }
    }

    return NextResponse.json({ signed: fieldId, status, fields });
  } catch (err) {
    return handle(err);
  }
}

/** Which fields are still outstanding for a role? Used by the signing view. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const envelopeId = Number(id);
    if (!Number.isInteger(envelopeId)) return badRequest("bad envelope id");

    const url = new URL(req.url);
    const role = url.searchParams.get("role");

    const d = db();
    if (!d.prepare("SELECT id FROM envelopes WHERE id = ?").get(envelopeId)) {
      return notFound("envelope not found");
    }

    const fields = d
      .prepare(
        "SELECT * FROM signature_fields WHERE envelope_id = ? ORDER BY id ASC"
      )
      .all(envelopeId) as FieldRow[];

    const mine = role ? fields.filter((f) => f.role === role) : fields;

    return NextResponse.json({
      fields: mine,
      remaining: mine.filter((f) => !f.signed_at).length,
      roles: [...new Set(fields.map((f) => f.role))],
    });
  } catch (err) {
    return handle(err);
  }
}
