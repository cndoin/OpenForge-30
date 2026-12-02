import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { loadGroup } from "@/lib/group-data";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    // Number(null) is 0 and Number.isInteger(0) is true, so a bare Number(get(...))
    // turns "list the groups" into "load group 0".
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);

    if (Number.isInteger(id)) {
      const payload = loadGroup(id);
      if (!payload) return notFound("group not found");
      return NextResponse.json(payload);
    }

    const groups = db()
      .prepare(
        `SELECT g.*,
                (SELECT COUNT(*) FROM members m WHERE m.group_id = g.id) AS member_count,
                (SELECT COUNT(*) FROM expenses e WHERE e.group_id = g.id) AS expense_count,
                (SELECT COALESCE(SUM(e.amount_cents), 0) FROM expenses e WHERE e.group_id = g.id) AS total_cents
         FROM groups g ORDER BY g.id ASC`
      )
      .all();

    return NextResponse.json({ groups });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; members?: string[] }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a group name is required");
    if (name.length > 120) return badRequest("group name too long");

    const memberNames = (Array.isArray(body.members) ? body.members : [])
      .map((m) => String(m ?? "").trim())
      .filter(Boolean);

    if (memberNames.length < 1) return badRequest("a group needs at least one member");
    if (memberNames.length > 50) return badRequest("a group can have at most 50 members");

    const uniqueNames = [...new Set(memberNames)];
    if (uniqueNames.length !== memberNames.length) {
      return badRequest("member names must be distinct");
    }

    const d = db();
    const create = d.transaction(() => {
      const info = d.prepare("INSERT INTO groups (name) VALUES (?)").run(name);
      const groupId = Number(info.lastInsertRowid);

      const insertMember = d.prepare(
        "INSERT INTO members (group_id, name) VALUES (?, ?)"
      );
      for (const memberName of uniqueNames) {
        insertMember.run(groupId, memberName.slice(0, 80));
      }

      return groupId;
    });

    const id = create();
    return NextResponse.json(loadGroup(id), { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("group id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM groups WHERE id = ?").get(id)) {
      return notFound("group not found");
    }

    // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
    // PRAGMA foreign_keys on, which this connection does not set.
    d.prepare(
      "DELETE FROM shares WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)"
    ).run(id);
    d.prepare("DELETE FROM expenses WHERE group_id = ?").run(id);
    d.prepare("DELETE FROM settlements WHERE group_id = ?").run(id);
    d.prepare("DELETE FROM members WHERE group_id = ?").run(id);
    d.prepare("DELETE FROM groups WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
