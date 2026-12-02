import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  DEFAULT_EASE,
  deckStats,
  dueAfter,
  isDue,
  previewGrades,
  review,
  type CardState,
} from "@/lib/srs";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const deck = d.prepare("SELECT * FROM decks WHERE id = ?").get(id) as
        | { id: number; name: string; description: string }
        | undefined;
      if (!deck) return notFound("deck not found");

      const cards = d
        .prepare("SELECT * FROM cards WHERE deck_id = ? ORDER BY id ASC")
        .all(id) as {
        id: number;
        front: string;
        back: string;
        ease: number;
        interval_days: number;
        repetitions: number;
        due_at: string;
        lapses: number;
      }[];

      const now = new Date();

      return NextResponse.json({
        deck,
        cards: cards.map((card) => ({
          ...card,
          due: isDue(card.due_at, now),
        })),
        // the due queue, oldest overdue first
        queue: cards
          .filter((card) => isDue(card.due_at, now))
          .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))
          .map((card) => card.id),
        stats: deckStats(cards, now),
      });
    }

    const decks = d
      .prepare(
        `SELECT dk.*, (SELECT COUNT(*) FROM cards c WHERE c.deck_id = dk.id) AS card_count
         FROM decks dk ORDER BY dk.id ASC`
      )
      .all();

    return NextResponse.json({ decks });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      action?: string;
      name?: string;
      description?: string;
      deck_id?: number;
      front?: string;
      back?: string;
      cards?: { front: string; back: string }[];
    }>(req);

    const action = String(body.action ?? "");
    const d = db();

    if (action === "deck") {
      const name = String(body.name ?? "").trim();
      if (!name) return badRequest("a deck name is required");
      if (name.length > 120) return badRequest("name too long");

      const info = d
        .prepare("INSERT INTO decks (name, description) VALUES (?, ?)")
        .run(name, String(body.description ?? "").slice(0, 500));

      const deck = d.prepare("SELECT * FROM decks WHERE id = ?").get(
        info.lastInsertRowid
      );
      return NextResponse.json({ deck }, { status: 201 });
    }

    if (action === "card") {
      const deckId = Number(body.deck_id);
      if (!Number.isInteger(deckId)) return badRequest("deck_id is required");
      if (!d.prepare("SELECT id FROM decks WHERE id = ?").get(deckId)) {
        return notFound("deck not found");
      }

      const front = String(body.front ?? "").trim();
      if (!front) return badRequest("the front of the card cannot be empty");
      if (front.length > 2000) return badRequest("front too long");

      const info = d
        .prepare(
          "INSERT INTO cards (deck_id, front, back, ease, due_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run(
          deckId,
          front,
          String(body.back ?? "").slice(0, 4000),
          DEFAULT_EASE,
          // a brand new card is due now
          new Date().toISOString()
        );

      const card = d.prepare("SELECT * FROM cards WHERE id = ?").get(
        info.lastInsertRowid
      );
      return NextResponse.json({ card }, { status: 201 });
    }

    if (action === "import") {
      const deckId = Number(body.deck_id);
      if (!Number.isInteger(deckId)) return badRequest("deck_id is required");
      if (!d.prepare("SELECT id FROM decks WHERE id = ?").get(deckId)) {
        return notFound("deck not found");
      }

      const rows = Array.isArray(body.cards) ? body.cards : [];
      if (rows.length === 0) return badRequest("there is nothing to import");
      if (rows.length > 500) return badRequest("at most 500 cards per import");

      const insert = d.prepare(
        "INSERT INTO cards (deck_id, front, back, ease, due_at) VALUES (?, ?, ?, ?, ?)"
      );

      const run = d.transaction(() => {
        let added = 0;
        for (const row of rows) {
          const front = String(row.front ?? "").trim();
          if (!front) continue;
          insert.run(
            deckId,
            front.slice(0, 2000),
            String(row.back ?? "").slice(0, 4000),
            DEFAULT_EASE,
            new Date().toISOString()
          );
          added++;
        }
        return added;
      });

      const added = run();
      if (added === 0) return badRequest("every row was empty");

      return NextResponse.json({ added }, { status: 201 });
    }

    return badRequest(`unknown action "${action}"`);
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      front?: string;
      back?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("card id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM cards WHERE id = ?").get(id)) {
      return notFound("card not found");
    }

    if (body.front !== undefined) {
      const front = String(body.front).trim();
      if (!front) return badRequest("the front of the card cannot be empty");
      d.prepare("UPDATE cards SET front = ? WHERE id = ?").run(front.slice(0, 2000), id);
    }
    if (body.back !== undefined) {
      d.prepare("UPDATE cards SET back = ? WHERE id = ?").run(
        String(body.back).slice(0, 4000),
        id
      );
    }

    const card = d.prepare("SELECT * FROM cards WHERE id = ?").get(id);
    return NextResponse.json({ card });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const kind = url.searchParams.get("kind") ?? "card";
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("id is required");

    const d = db();

    if (kind === "card") {
      if (!d.prepare("SELECT id FROM cards WHERE id = ?").get(id)) {
        return notFound("card not found");
      }
      d.prepare("DELETE FROM reviews WHERE card_id = ?").run(id);
      d.prepare("DELETE FROM cards WHERE id = ?").run(id);
      return NextResponse.json({ deleted: id });
    }

    if (kind === "deck") {
      if (!d.prepare("SELECT id FROM decks WHERE id = ?").get(id)) {
        return notFound("deck not found");
      }
      d.prepare(
        "DELETE FROM reviews WHERE card_id IN (SELECT id FROM cards WHERE deck_id = ?)"
      ).run(id);
      d.prepare("DELETE FROM cards WHERE deck_id = ?").run(id);
      d.prepare("DELETE FROM decks WHERE id = ?").run(id);
      return NextResponse.json({ deleted: id });
    }

    return badRequest(`unknown kind "${kind}"`);
  } catch (err) {
    return handle(err);
  }
}
