import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { validateFieldType, validateRole } from "@/lib/signing";
import { optionalInt } from "@/lib/params";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const d = db();
    const templates = d
      .prepare(
        `SELECT t.*,
                (SELECT COUNT(*) FROM fields f WHERE f.template_id = t.id) AS field_count,
                (SELECT COUNT(*) FROM envelopes e WHERE e.template_id = t.id) AS envelope_count
         FROM templates t ORDER BY t.id DESC`
      )
      .all();
    return NextResponse.json({ templates });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      body?: string;
      fields?: { role: string; label: string; field_type: string }[];
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a template name is required");
    if (name.length > 200) return badRequest("name too long");

    const text = String(body.body ?? "");
    if (!text.trim()) return badRequest("a template needs some document text");
    if (text.length > 20_000) return badRequest("document text is too long");

    const fields = Array.isArray(body.fields) ? body.fields : [];
    if (fields.length === 0) return badRequest("add at least one signature field");
    if (fields.length > 40) return badRequest("at most 40 fields per template");

    const cleaned: { role: string; label: string; field_type: string }[] = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f || typeof f !== "object") return badRequest(`field ${i} is invalid`);

      const role = validateRole(f.role);
      if (!role) return badRequest(`field ${i} needs a valid role name`);

      const label = String(f.label ?? "").trim();
      if (!label) return badRequest(`field ${i} needs a label`);
      if (label.length > 120) return badRequest(`field ${i} label too long`);

      const type = validateFieldType(f.field_type);
      if (!type) return badRequest(`field ${i} has unknown type ${String(f.field_type)}`);

      cleaned.push({ role, label, field_type: type });
    }

    const d = db();
    const create = d.transaction(() => {
      const info = d
        .prepare("INSERT INTO templates (name, body) VALUES (?, ?)")
        .run(name, text);
      const templateId = Number(info.lastInsertRowid);

      const insert = d.prepare(
        "INSERT INTO fields (template_id, role, label, field_type, position) VALUES (?, ?, ?, ?, ?)"
      );
      cleaned.forEach((f, i) => {
        insert.run(templateId, f.role, f.label, f.field_type, i);
      });

      return templateId;
    });

    const id = create();
    const template = d.prepare("SELECT * FROM templates WHERE id = ?").get(id);
    const savedFields = d
      .prepare("SELECT * FROM fields WHERE template_id = ? ORDER BY position ASC")
      .all(id);

    return NextResponse.json({ template, fields: savedFields }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const id = optionalInt(url.searchParams.get("id"));
    if (id === null) return badRequest("template id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM templates WHERE id = ?").get(id)) {
      return notFound("template not found");
    }

    const envelopes = d
      .prepare("SELECT id FROM envelopes WHERE template_id = ?")
      .all(id) as { id: number }[];

    for (const e of envelopes) {
      d.prepare("DELETE FROM signature_fields WHERE envelope_id = ?").run(e.id);
      d.prepare("DELETE FROM events WHERE envelope_id = ?").run(e.id);
    }
    d.prepare("DELETE FROM envelopes WHERE template_id = ?").run(id);
    d.prepare("DELETE FROM fields WHERE template_id = ?").run(id);
    d.prepare("DELETE FROM templates WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id, envelopes: envelopes.length });
  } catch (err) {
    return handle(err);
  }
}
