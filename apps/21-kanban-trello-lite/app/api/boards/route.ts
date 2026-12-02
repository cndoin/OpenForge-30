import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { LABEL_COLORS } from "@/lib/board";

export const dynamic = "force-dynamic";

/** The whole board: lists, cards and labels in one response. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const board = d.prepare("SELECT * FROM boards WHERE id = ?").get(id);
      if (!board) return notFound("board not found");

      const lists = d
        .prepare("SELECT * FROM lists WHERE board_id = ? ORDER BY position ASC, id ASC")
        .all(id) as { id: number; name: string; position: number }[];

      const cards = d
        .prepare(
          `SELECT c.* FROM cards c JOIN lists l ON l.id = c.list_id
           WHERE l.board_id = ? ORDER BY c.position ASC, c.id ASC`
        )
        .all(id) as (Record<string, unknown> & { id: number; list_id: number })[];

      const labels = d
        .prepare("SELECT * FROM labels WHERE board_id = ? ORDER BY id ASC")
        .all(id);

      const links = d
        .prepare(
          `SELECT cl.card_id, cl.label_id FROM card_labels cl
           JOIN labels lb ON lb.id = cl.label_id WHERE lb.board_id = ?`
        )
        .all(id) as { card_id: number; label_id: number }[];

      const byCard = new Map<number, number[]>();
      for (const link of links) {
        const list = byCard.get(link.card_id) ?? [];
        list.push(link.label_id);
        byCard.set(link.card_id, list);
      }

      return NextResponse.json({
        board,
        lists,
        cards: cards.map((c) => ({ ...c, labels: byCard.get(c.id) ?? [] })),
        labels,
      });
    }

    const boards = d
      .prepare(
        `SELECT b.*,
                (SELECT COUNT(*) FROM lists l WHERE l.board_id = b.id) AS list_count,
                (SELECT COUNT(*) FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = b.id) AS card_count
         FROM boards b ORDER BY b.id ASC`
      )
      .all();
    return NextResponse.json({ boards });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a board name is required");
    if (name.length > 120) return badRequest("board name too long");

    const d = db();

    // A new board with three default columns is the difference between "empty screen"
    // and "usable in five seconds".
    const create = d.transaction(() => {
      const info = d.prepare("INSERT INTO boards (name) VALUES (?)").run(name);
      const boardId = Number(info.lastInsertRowid);

      const insertList = d.prepare(
        "INSERT INTO lists (board_id, name, position) VALUES (?, ?, ?)"
      );
      ["To do", "Doing", "Done"].forEach((listName, i) => {
        insertList.run(boardId, listName, i);
      });

      const insertLabel = d.prepare(
        "INSERT INTO labels (board_id, name, color) VALUES (?, ?, ?)"
      );
      [
        ["Bug", LABEL_COLORS[0]],
        ["Feature", LABEL_COLORS[5]],
        ["Urgent", LABEL_COLORS[1]],
      ].forEach(([labelName, color]) => {
        insertLabel.run(boardId, labelName, color);
      });

      return boardId;
    });

    const id = create();
    const board = d.prepare("SELECT * FROM boards WHERE id = ?").get(id);
    return NextResponse.json({ board }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("board id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM boards WHERE id = ?").get(id)) {
      return notFound("board not found");
    }

    const lists = d.prepare("SELECT id FROM lists WHERE board_id = ?").all(id) as {
      id: number;
    }[];

    // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
    // PRAGMA foreign_keys on, and relying on a pragma the connection may not set is
    // how orphaned rows appear.
    for (const list of lists) {
      d.prepare("DELETE FROM cards WHERE list_id = ?").run(list.id);
    }
    const cardIds = d
      .prepare(
        "SELECT c.id FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = ?"
      )
      .all(id);
    void cardIds;

    d.prepare("DELETE FROM lists WHERE board_id = ?").run(id);
    d.prepare("DELETE FROM labels WHERE board_id = ?").run(id);
    d.prepare("DELETE FROM boards WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
