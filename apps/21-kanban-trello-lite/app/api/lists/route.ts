import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { moveList, renumberUpdates, type Positioned } from "@/lib/board";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ board_id?: number; name?: string }>(req);

    const boardId = Number(body.board_id);
    if (!Number.isInteger(boardId)) return badRequest("board_id is required");

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a list name is required");
    if (name.length > 80) return badRequest("list name too long");

    const d = db();
    if (!d.prepare("SELECT id FROM boards WHERE id = ?").get(boardId)) {
      return badRequest("that board does not exist");
    }

    const max = d
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM lists WHERE board_id = ?")
      .get(boardId) as { m: number };

    const info = d
      .prepare("INSERT INTO lists (board_id, name, position) VALUES (?, ?, ?)")
      .run(boardId, name, max.m + 1);

    const list = d.prepare("SELECT * FROM lists WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ list }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      to_index?: number;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("list id is required");

    const d = db();
    const list = d
      .prepare("SELECT * FROM lists WHERE id = ?")
      .get(id) as { id: number; board_id: number } | undefined;
    if (!list) return notFound("list not found");

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE lists SET name = ? WHERE id = ?").run(name.slice(0, 80), id);
    }

    if (body.to_index !== undefined) {
      const targetIndex = Number(body.to_index);
      if (!Number.isFinite(targetIndex)) return badRequest("to_index must be a number");

      const lists = d
        .prepare(
          "SELECT id, position FROM lists WHERE board_id = ? ORDER BY position ASC, id ASC"
        )
        .all(list.board_id) as Positioned[];

      const order = moveList(lists, id, targetIndex);

      const apply = d.transaction(() => {
        const update = d.prepare("UPDATE lists SET position = ? WHERE id = ?");
        for (const row of renumberUpdates(order)) {
          update.run(row.position, row.id);
        }
      });
      apply();
    }

    const updated = d.prepare("SELECT * FROM lists WHERE id = ?").get(id);
    return NextResponse.json({ list: updated });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("list id is required");

    const d = db();
    const list = d
      .prepare("SELECT * FROM lists WHERE id = ?")
      .get(id) as { id: number; board_id: number } | undefined;
    if (!list) return notFound("list not found");

    const remaining = d
      .prepare("SELECT COUNT(*) AS n FROM lists WHERE board_id = ?")
      .get(list.board_id) as { n: number };

    // A board with no lists has nowhere to put a card and its UI has nothing to
    // render, so the last list cannot be deleted.
    if (remaining.n <= 1) {
      return badRequest("a board needs at least one list");
    }

    const remove = d.transaction(() => {
      const cards = d
        .prepare("SELECT id FROM cards WHERE list_id = ?")
        .all(id) as { id: number }[];

      for (const card of cards) {
        d.prepare("DELETE FROM card_labels WHERE card_id = ?").run(card.id);
      }
      d.prepare("DELETE FROM cards WHERE list_id = ?").run(id);
      d.prepare("DELETE FROM lists WHERE id = ?").run(id);

      // close the gap and keep the board's columns contiguous
      const remainingLists = d
        .prepare(
          "SELECT id FROM lists WHERE board_id = ? ORDER BY position ASC, id ASC"
        )
        .all(list.board_id) as { id: number }[];

      const update = d.prepare("UPDATE lists SET position = ? WHERE id = ?");
      remainingLists.forEach((row, index) => update.run(index, row.id));
    });

    remove();
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
