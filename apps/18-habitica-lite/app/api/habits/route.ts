import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  clampHp,
  levelFromXp,
  validateDifficulty,
  validateKind,
  MAX_HP,
} from "@/lib/game";

export const dynamic = "force-dynamic";

/** Ensure the singleton profile row exists. */
function ensureProfile() {
  const d = db();
  const row = d.prepare("SELECT * FROM profile WHERE id = 1").get();
  if (!row) {
    d.prepare(
      "INSERT INTO profile (id, name, xp, gold, hp, level) VALUES (1, 'Adventurer', 0, 0, ?, 1)"
    ).run(MAX_HP);
  }
  return d.prepare("SELECT * FROM profile WHERE id = 1").get() as {
    name: string;
    xp: number;
    gold: number;
    hp: number;
  };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const habit = d.prepare("SELECT * FROM habits WHERE id = ?").get(id);
      if (!habit) return notFound("habit not found");

      const entries = d
        .prepare("SELECT * FROM log WHERE habit_id = ? ORDER BY id DESC LIMIT 60")
        .all(id);

      return NextResponse.json({ habit, entries });
    }

    const profile = ensureProfile();
    const habits = d
      .prepare(
        `SELECT h.*,
                (SELECT COUNT(*) FROM log l WHERE l.habit_id = h.id AND l.direction = 'up') AS total_up,
                (SELECT MAX(day) FROM log l WHERE l.habit_id = h.id AND l.direction = 'up') AS last_up
         FROM habits h WHERE h.archived = 0 ORDER BY h.id ASC`
      )
      .all();

    const recent = d
      .prepare(
        `SELECT l.*, h.name AS habit_name, h.difficulty
         FROM log l JOIN habits h ON h.id = l.habit_id
         ORDER BY l.id DESC LIMIT 30`
      )
      .all();

    const progress = levelFromXp(profile.xp);

    return NextResponse.json({
      profile: {
        name: profile.name,
        xp: profile.xp,
        gold: profile.gold,
        hp: clampHp(profile.hp),
        max_hp: MAX_HP,
        ...progress,
      },
      habits,
      recent,
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      kind?: string;
      difficulty?: string;
      positive_only?: boolean;
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a habit name is required");
    if (name.length > 120) return badRequest("name too long");

    const kind = validateKind(body.kind) ?? "habit";
    const difficulty = validateDifficulty(body.difficulty) ?? "easy";

    const d = db();
    const info = d
      .prepare(
        `INSERT INTO habits (name, kind, difficulty, positive_only)
         VALUES (?, ?, ?, ?)`
      )
      .run(name, kind, difficulty, body.positive_only ? 1 : 0);

    const habit = d.prepare("SELECT * FROM habits WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ habit }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      difficulty?: string;
      archived?: boolean;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("habit id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM habits WHERE id = ?").get(id)) {
      return notFound("habit not found");
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE habits SET name = ? WHERE id = ?").run(name, id);
    }
    if (body.difficulty !== undefined) {
      const difficulty = validateDifficulty(body.difficulty);
      if (!difficulty) return badRequest(`unknown difficulty: ${body.difficulty}`);
      d.prepare("UPDATE habits SET difficulty = ? WHERE id = ?").run(difficulty, id);
    }
    if (body.archived !== undefined) {
      d.prepare("UPDATE habits SET archived = ? WHERE id = ?").run(
        body.archived ? 1 : 0,
        id
      );
    }

    const habit = d.prepare("SELECT * FROM habits WHERE id = ?").get(id);
    return NextResponse.json({ habit });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("habit id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM habits WHERE id = ?").get(id)) {
      return notFound("habit not found");
    }

    // The log is deleted with the habit. XP already awarded is NOT taken back: the
    // player earned it, and retroactively removing it would let somebody reset a
    // level by deleting a habit.
    d.prepare("DELETE FROM log WHERE habit_id = ?").run(id);
    d.prepare("DELETE FROM habits WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
