/**
 * Question types and answer validation, shared by the builder and the public form.
 *
 * The important detail is that required-checking and type-checking happen on the
 * SERVER at submit time, not only in the UI. A public form is the one surface in
 * this whole repository that unknown people can post to, so client-side validation
 * is a convenience and the server check is the actual rule.
 */

export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "email",
  "number",
  "single_choice",
  "multi_choice",
  "rating",
  "yes_no",
] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export interface Question {
  id: number;
  form_id: number;
  type: QuestionType;
  label: string;
  required: number;
  options: string;
  position: number;
}

export interface ParsedQuestion extends Omit<Question, "options"> {
  options: string[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseQuestion(q: Question): ParsedQuestion {
  let options: string[] = [];
  try {
    const parsed = JSON.parse(q.options || "[]");
    if (Array.isArray(parsed)) options = parsed.map((o) => String(o));
  } catch {
    options = [];
  }
  return { ...q, options };
}

export type AnswerResult =
  | { ok: true; value: string | number | string[] }
  | { ok: false; error: string };

export function validateAnswer(q: ParsedQuestion, raw: unknown): AnswerResult {
  const isEmpty =
    raw === undefined ||
    raw === null ||
    raw === "" ||
    (Array.isArray(raw) && raw.length === 0);

  if (isEmpty) {
    if (q.required) return { ok: false, error: `"${q.label}" is required` };
    return { ok: true, value: "" };
  }

  switch (q.type) {
    case "short_text":
    case "long_text": {
      const s = String(raw);
      const limit = q.type === "short_text" ? 500 : 5000;
      if (s.length > limit) {
        return { ok: false, error: `"${q.label}" is limited to ${limit} characters` };
      }
      return { ok: true, value: s };
    }

    case "email": {
      const s = String(raw).trim();
      if (!EMAIL_RE.test(s)) {
        return { ok: false, error: `"${q.label}" needs a valid email address` };
      }
      return { ok: true, value: s };
    }

    case "number": {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) {
        return { ok: false, error: `"${q.label}" needs a number` };
      }
      return { ok: true, value: n };
    }

    case "rating": {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 5) {
        return { ok: false, error: `"${q.label}" must be 1 to 5` };
      }
      return { ok: true, value: n };
    }

    case "yes_no": {
      if (typeof raw === "boolean") return { ok: true, value: raw ? "yes" : "no" };
      const s = String(raw).toLowerCase();
      if (s === "yes" || s === "no") return { ok: true, value: s };
      return { ok: false, error: `"${q.label}" must be yes or no` };
    }

    case "single_choice": {
      const s = String(raw);
      if (!q.options.includes(s)) {
        return { ok: false, error: `"${s}" is not an option for "${q.label}"` };
      }
      return { ok: true, value: s };
    }

    case "multi_choice": {
      if (!Array.isArray(raw)) {
        return { ok: false, error: `"${q.label}" needs a list of choices` };
      }
      const picks = raw.map((r) => String(r));
      for (const p of picks) {
        if (!q.options.includes(p)) {
          return { ok: false, error: `"${p}" is not an option for "${q.label}"` };
        }
      }
      return { ok: true, value: picks };
    }

    default:
      return { ok: false, error: `unknown question type` };
  }
}

/** Validate a whole submission against a form's questions. */
export function validateSubmission(
  questions: ParsedQuestion[],
  answers: Record<string, unknown>
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const byId = new Map(questions.map((q) => [String(q.id), q]));
  const out: Record<string, unknown> = {};

  // Unknown keys are rejected rather than dropped. A submission that references a
  // question the form does not have usually means the form changed while the
  // respondent had it open, and silently discarding their answer is the worst
  // possible response to that.
  for (const key of Object.keys(answers)) {
    if (!byId.has(key)) {
      return { ok: false, error: `this form has no question with id ${key}` };
    }
  }

  for (const q of questions) {
    const result = validateAnswer(q, answers[String(q.id)]);
    if (!result.ok) return { ok: false, error: result.error };
    out[String(q.id)] = result.value;
  }

  return { ok: true, value: out };
}
