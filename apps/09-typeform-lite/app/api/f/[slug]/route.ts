import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  parseQuestion,
  validateSubmission,
  type Question,
} from "@/lib/questions";

export const dynamic = "force-dynamic";

/**
 * Public submission endpoint for a form.
 *
 * This is the one route in the repository that anonymous strangers are meant to
 * post to, so it is written defensively:
 *
 *   - A form that is not published returns 404, not 403. A 403 confirms the form
 *     exists, which is information a form owner may not want to leak while they
 *     are still drafting.
 *   - Every answer is validated on the server. The browser's validation is a
 *     convenience; anyone can post directly.
 *   - The payload is size-capped before parsing.
 *   - Answers are stored against question ids, so a later rename of a question
 *     does not corrupt existing responses.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;

    const raw = await req.text();
    if (raw.length > 100_000) {
      return NextResponse.json({ error: "submission too large" }, { status: 413 });
    }

    let body: { answers?: Record<string, unknown> };
    try {
      body = JSON.parse(raw) as { answers?: Record<string, unknown> };
    } catch {
      return badRequest("body must be JSON");
    }

    if (!body.answers || typeof body.answers !== "object") {
      return badRequest("answers are required");
    }

    const d = db();
    const form = d
      .prepare("SELECT * FROM forms WHERE slug = ? AND published = 1")
      .get(slug) as { id: number } | undefined;
    if (!form) return notFound("no published form with that name");

    const questions = (
      d
        .prepare("SELECT * FROM questions WHERE form_id = ? ORDER BY position ASC, id ASC")
        .all(form.id) as Question[]
    ).map(parseQuestion);

    if (questions.length === 0) {
      return badRequest("this form has no questions yet");
    }

    const result = validateSubmission(questions, body.answers);
    if (!result.ok) return badRequest(result.error);

    const info = d
      .prepare("INSERT INTO responses (form_id, answers) VALUES (?, ?)")
      .run(form.id, JSON.stringify(result.value));

    const response = d
      .prepare("SELECT id, submitted_at FROM responses WHERE id = ?")
      .get(info.lastInsertRowid);

    return NextResponse.json({ response }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const form = d
      .prepare("SELECT * FROM forms WHERE slug = ? AND published = 1")
      .get(slug) as { id: number } | undefined;
    if (!form) return notFound("no published form with that name");

    const questions = (
      d
        .prepare("SELECT * FROM questions WHERE form_id = ? ORDER BY position ASC, id ASC")
        .all(form.id) as Question[]
    ).map(parseQuestion);

    return NextResponse.json({ form, questions });
  } catch (err) {
    return handle(err);
  }
}
