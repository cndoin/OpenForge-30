import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { QUESTION_TYPES, parseQuestion, type Question, type QuestionType } from "@/lib/questions";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const formId = Number(id);
    if (!Number.isInteger(formId)) return badRequest("bad form id");

    const d = db();
    const form = d.prepare("SELECT * FROM forms WHERE id = ?").get(formId);
    if (!form) return notFound("form not found");

    const questions = (
      d
        .prepare("SELECT * FROM questions WHERE form_id = ? ORDER BY position ASC, id ASC")
        .all(formId) as Question[]
    ).map(parseQuestion);

    return NextResponse.json({ form, questions });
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
    const formId = Number(id);
    if (!Number.isInteger(formId)) return badRequest("bad form id");

    const body = await readJson<{
      title?: string;
      description?: string;
      published?: boolean;
    }>(req);

    const d = db();
    const form = d.prepare("SELECT id FROM forms WHERE id = ?").get(formId);
    if (!form) return notFound("form not found");

    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) return badRequest("title cannot be empty");
      if (t.length > 200) return badRequest("title too long");
      d.prepare("UPDATE forms SET title = ? WHERE id = ?").run(t, formId);
    }
    if (body.description !== undefined) {
      d.prepare("UPDATE forms SET description = ? WHERE id = ?").run(
        String(body.description).slice(0, 2000),
        formId
      );
    }
    if (body.published !== undefined) {
      d.prepare("UPDATE forms SET published = ? WHERE id = ?").run(
        body.published ? 1 : 0,
        formId
      );
    }

    const updated = d.prepare("SELECT * FROM forms WHERE id = ?").get(formId);
    return NextResponse.json({ form: updated });
  } catch (err) {
    return handle(err);
  }
}

/** Replace the whole question list, which is how the builder saves. */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const formId = Number(id);
    if (!Number.isInteger(formId)) return badRequest("bad form id");

    const body = await readJson<{
      questions?: {
        type: string;
        label: string;
        required?: boolean;
        options?: string[];
      }[];
    }>(req);

    if (!Array.isArray(body.questions)) {
      return badRequest("questions must be an array");
    }
    if (body.questions.length > 100) return badRequest("at most 100 questions");

    const cleaned: {
      type: QuestionType;
      label: string;
      required: number;
      options: string[];
    }[] = [];

    for (let i = 0; i < body.questions.length; i++) {
      const q = body.questions[i];
      if (!q || typeof q !== "object") {
        return badRequest(`question ${i} is not an object`);
      }

      if (!QUESTION_TYPES.includes(q.type as QuestionType)) {
        return badRequest(`question ${i} has unknown type ${String(q.type)}`);
      }

      const label = String(q.label ?? "").trim();
      if (!label) return badRequest(`question ${i} needs a label`);
      if (label.length > 500) return badRequest(`question ${i} label too long`);

      let options: string[] = [];
      if (q.type === "single_choice" || q.type === "multi_choice") {
        options = Array.isArray(q.options)
          ? q.options.map((o) => String(o).trim()).filter(Boolean)
          : [];
        if (options.length < 2) {
          return badRequest(`question ${i} needs at least two choices`);
        }
        if (new Set(options).size !== options.length) {
          return badRequest(`question ${i} has duplicate choices`);
        }
        if (options.length > 50) {
          return badRequest(`question ${i} has too many choices`);
        }
      }

      cleaned.push({
        type: q.type as QuestionType,
        label,
        required: q.required ? 1 : 0,
        options,
      });
    }

    const d = db();
    const form = d.prepare("SELECT id FROM forms WHERE id = ?").get(formId);
    if (!form) return notFound("form not found");

    // Replace, because the builder owns the whole list. A per-question diff would
    // be more efficient and would also have to handle reordering, deletion and
    // id reuse -- and getting that wrong silently duplicates questions.
    const replace = d.transaction(() => {
      d.prepare("DELETE FROM questions WHERE form_id = ?").run(formId);
      const insert = d.prepare(
        `INSERT INTO questions (form_id, type, label, required, options, position)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      cleaned.forEach((q, i) => {
        insert.run(formId, q.type, q.label, q.required, JSON.stringify(q.options), i);
      });
    });
    replace();

    const questions = (
      d
        .prepare("SELECT * FROM questions WHERE form_id = ? ORDER BY position ASC, id ASC")
        .all(formId) as Question[]
    ).map(parseQuestion);

    return NextResponse.json({ questions });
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
    const formId = Number(id);
    if (!Number.isInteger(formId)) return badRequest("bad form id");

    const d = db();
    if (!d.prepare("SELECT id FROM forms WHERE id = ?").get(formId)) {
      return notFound("form not found");
    }

    d.prepare("DELETE FROM questions WHERE form_id = ?").run(formId);
    d.prepare("DELETE FROM responses WHERE form_id = ?").run(formId);
    d.prepare("DELETE FROM forms WHERE id = ?").run(formId);
    return NextResponse.json({ deleted: formId });
  } catch (err) {
    return handle(err);
  }
}
