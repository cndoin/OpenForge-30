import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { dueAfter, isValidGrade, review, type CardState } from "@/lib/srs";

export const dynamic = "force-dynamic";

interface CardRow {
  id: number;
  deck_id: number;
  front: string;
  back: string;
  ease: number;
  interval_days: number;
  repetitions: number;
  due_at: string;
  lapses: number;
}

/** What the four grade buttons would do to this card, before anything is written. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("card_id");
    const cardId = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(cardId)) return badRequest("card_id is required");

    const d = db();
    const card = d.prepare("SELECT * FROM cards WHERE id = ?").get(cardId) as
      | CardRow
      | undefined;
    if (!card) return notFound("card not found");

    const state: CardState = {
      ease: card.ease,
      interval_days: card.interval_days,
      repetitions: card.repetitions,
    };

    return NextResponse.json({
      card_id: card.id,
      state,
      previews: [0, 3, 4, 5].map((grade) => {
        const outcome = review(state, grade);
        return { grade, ...outcome };
      }),
    });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Record one review.
 *
 * The new state is computed on the SERVER from the stored card, never accepted from the
 * client. If the browser sent the resulting interval, a stale tab left open across
 * midnight would write yesterday's schedule back over today's, and a bug in the UI would
 * silently corrupt the whole deck's history.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ card_id?: number; grade?: number }>(req);

    const cardId = Number(body.card_id);
    if (!Number.isInteger(cardId)) return badRequest("card_id is required");

    const grade = Number(body.grade);
    if (!isValidGrade(grade)) return badRequest("grade must be an integer from 0 to 5");

    const d = db();
    const card = d.prepare("SELECT * FROM cards WHERE id = ?").get(cardId) as
      | CardRow
      | undefined;
    if (!card) return notFound("card not found");

    const before: CardState = {
      ease: card.ease,
      interval_days: card.interval_days,
      repetitions: card.repetitions,
    };

    const outcome = review(before, grade);
    const dueAt = dueAfter(outcome.interval_days);

    const apply = d.transaction(() => {
      d.prepare(
        `UPDATE cards
         SET ease = ?, interval_days = ?, repetitions = ?, due_at = ?,
             lapses = lapses + ?
         WHERE id = ?`
      ).run(
        outcome.ease,
        outcome.interval_days,
        outcome.repetitions,
        dueAt,
        outcome.lapsed ? 1 : 0,
        cardId
      );

      // The review log records BOTH sides, so a schedule can be reconstructed and audited
      // rather than taken on trust.
      d.prepare(
        `INSERT INTO reviews
           (card_id, grade, ease_before, ease_after, interval_before, interval_after)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        cardId,
        grade,
        card.ease,
        outcome.ease,
        card.interval_days,
        outcome.interval_days
      );
    });
    apply();

    const updated = d.prepare("SELECT * FROM cards WHERE id = ?").get(cardId) as CardRow;

    return NextResponse.json({
      card: updated,
      outcome: { ...outcome, due_at: dueAt },
    });
  } catch (err) {
    return handle(err);
  }
}

/** Review history for one card, newest first. */
export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("card_id");
    const cardId = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(cardId)) return badRequest("card_id is required");

    const d = db();
    const card = d.prepare("SELECT id FROM cards WHERE id = ?").get(cardId) as
      | { id: number }
      | undefined;
    if (!card) return notFound("card not found");

    const history = d
      .prepare("SELECT * FROM reviews WHERE card_id = ? ORDER BY id DESC LIMIT 50")
      .all(cardId);

    return NextResponse.json({ card_id: cardId, history });
  } catch (err) {
    return handle(err);
  }
}
