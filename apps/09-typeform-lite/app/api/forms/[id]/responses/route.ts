import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { parseQuestion, type Question } from "@/lib/questions";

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
    const form = d.prepare("SELECT id FROM forms WHERE id = ?").get(formId);
    if (!form) return notFound("form not found");

    const questions = (
      d
        .prepare("SELECT * FROM questions WHERE form_id = ? ORDER BY position ASC, id ASC")
        .all(formId) as Question[]
    ).map(parseQuestion);

    const responses = d
      .prepare(
        "SELECT * FROM responses WHERE form_id = ? ORDER BY submitted_at DESC, id DESC"
      )
      .all(formId) as { id: number; answers: string; submitted_at: string }[];

    const parsed = responses.map((r) => ({
      ...r,
      answers: JSON.parse(r.answers) as Record<string, unknown>,
    }));

    // Summary counts per question, computed here rather than in the client so the
    // numbers cannot disagree between two open tabs.
    const summary = questions.map((q) => {
      const counts = new Map<string, number>();
      let answered = 0;

      for (const r of parsed) {
        const v = r.answers[String(q.id)];
        if (v === "" || v === undefined || v === null) continue;
        if (Array.isArray(v) && v.length === 0) continue;
        answered++;
        const keys = Array.isArray(v) ? v.map(String) : [String(v)];
        for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
      }

      return {
        question_id: q.id,
        label: q.label,
        type: q.type,
        answered,
        counts: [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([value, n]) => ({ value, n })),
      };
    });

    return NextResponse.json({ questions, responses: parsed, summary });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const formId = Number(id);
    if (!Number.isInteger(formId)) return badRequest("bad form id");

    const url = new URL(req.url);
    // Number(null) is 0 and Number.isInteger(0) is true, so the old form took the
    // single-response branch for a request that meant "delete ALL responses": it
    // deleted id 0, removed nothing, and reported success. A caller clearing a
    // form's results would have been told it worked.
    const rawResponseId = url.searchParams.get("response_id");
    const responseId =
      rawResponseId === null || rawResponseId.trim() === ""
        ? NaN
        : Number(rawResponseId);

    const d = db();
    if (!d.prepare("SELECT id FROM forms WHERE id = ?").get(formId)) {
      return notFound("form not found");
    }

    if (Number.isInteger(responseId)) {
      d.prepare("DELETE FROM responses WHERE id = ? AND form_id = ?").run(
        responseId,
        formId
      );
      return NextResponse.json({ deleted: responseId });
    }

    d.prepare("DELETE FROM responses WHERE form_id = ?").run(formId);
    return NextResponse.json({ deletedAll: true });
  } catch (err) {
    return handle(err);
  }
}
