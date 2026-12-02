import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      list_id?: number;
      title?: string;
      description?: string;
    }>(req);

    const listId = Number(body.list_id);
    if (!Number.isInteger(listId)) return badRequest("list_id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM lists WHERE id = ?").get(listId)) {
      return badRequest("that list does not exist");
    }

    const title = String(body.title ?? "").trim();
    if (!title) return badRequest("a card title is required");
    if (title.length > 300) return badRequest("title too long");

    // Append: position is one past the current maximum in this list.
    const max = d
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM cards WHERE list_id = ?")
      .get(listId) as { m: number };

    const info = d
      .prepare(
        "INSERT INTO cards (list_id, title, description, position) VALUES (?, ?, ?, ?)"
      )
      .run(listId, title, String(body.description ?? "").slice(0, 5000), max.m + 1);

    const card = d.prepare("SELECT * FROM cards WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ card }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      title?: string;
      description?: string;
      done?: boolean;
      label_ids?: number[];
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("card id is required");

    const d = db();
    const card = d
      .prepare("SELECT * FROM cards WHERE id = ?")
      .get(id) as { id: number; list_id: number } | undefined;
    if (!card) return notFound("card not found");

    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) return badRequest("title cannot be empty");
      d.prepare("UPDATE cards SET title = ? WHERE id = ?").run(title.slice(0, 300), id);
    }
    if (body.description !== undefined) {
      d.prepare("UPDATE cards SET description = ? WHERE id = ?").run(
        String(body.description).slice(0, 5000),
        id
      );
    }
    if (body.done !== undefined) {
      d.prepare("UPDATE cards SET done = ? WHERE id = ?").run(body.done ? 1 : 0, id);
    }
    if (body.label_ids !== undefined) {
      if (!Array.isArray(body.label_ids)) return badRequest("label_ids must be an array");

      const board = d
        .prepare("SELECT board_id FROM lists WHERE id = ?")
        .get(card.list_id) as { board_id: number };

      // Every label must belong to this board, or a card on board A could display a
      // label from board B.
      for (const labelId of body.label_ids) {
        const n = Number(labelId);
        if (!Number.isInteger(n)) return badRequest("label_ids must be integers");
        const label = d
          .prepare("SELECT board_id FROM labels WHERE id = ?")
          .get(n) as { board_id: number } | undefined;
        if (!label) return badRequest(`no label with id ${n}`);
        if (label.board_id !== board.board_id) {
          return badRequest("that label belongs to a different board");
        }
      }

      d.prepare("DELETE FROM card_labels WHERE card_id = ?").run(id);
      for (const labelId of body.label_ids) {
        d.prepare(
          "INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)"
        ).run(id, Number(labelId));
      }
    }

    const updated = d.prepare("SELECT * FROM cards WHERE id = ?").get(id);
    const labels = d
      .prepare("SELECT label_id FROM card_labels WHERE card_id = ?")
      .all(id) as { label_id: number }[];

    return NextResponse.json({
      card: { ...(updated as object), labels: labels.map((l) => l.label_id) },
    });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("card id is required");

    const d = db();
    const card = d
      .prepare("SELECT * FROM cards WHERE id = ?")
      .get(id) as { id: number; list_id: number } | undefined;
    if (!card) return notFound("card not found");

    // Close the gap the deleted card leaves, so the list stays contiguous.
    const remove = d.transaction(() => {
      d.prepare("DELETE FROM card_labels WHERE card_id = ?").run(id);
      d.prepare("DELETE FROM cards WHERE id = ?").run(id);

      const remaining = d
        .prepare(
          "SELECT id FROM cards WHERE list_id = ? ORDER BY position ASC, id ASC"
        )
        .all(card.list_id) as { id: number }[];

      const update = d.prepare("UPDATE cards SET position = ? WHERE id = ?");
      remaining.forEach((row, index) => update.run(index, row.id));
    });

    remove();
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
