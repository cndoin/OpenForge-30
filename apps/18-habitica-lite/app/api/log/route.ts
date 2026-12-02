import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  awardFor,
  clampHp,
  dayKey,
  levelFromXp,
  MAX_HP,
  type Difficulty,
  type Kind,
} from "@/lib/game";

export const dynamic = "force-dynamic";

/**
 * Log one action against a habit.
 *
 * The rule that carries the whole design is "a daily check-in counts once". If a
 * double-tap awards double XP, the level is meaningless and the user learns to game
 * it by accident. The guard is the UNIQUE index on (habit_id, day, direction),
 * because a SELECT-then-INSERT lets two taps arriving together both through.
 *
 * XP and gold are written to the log row as well as to the profile, so the ledger
 * explains the total. A profile counter maintained only as a running sum cannot be
 * audited, and the first time somebody asks "why am I level 7" there is no answer.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      habit_id?: number;
      direction?: string;
      note?: string;
      offset_minutes?: number;
      force?: boolean;
    }>(req);

    const habitId = Number(body.habit_id);
    if (!Number.isInteger(habitId)) return badRequest("habit_id is required");

    const direction = body.direction === "down" ? "down" : "up";
    const offset = Number.isFinite(Number(body.offset_minutes))
      ? Number(body.offset_minutes)
      : 0;

    const d = db();

    const habit = d
      .prepare("SELECT * FROM habits WHERE id = ?")
      .get(habitId) as
      | {
          id: number;
          name: string;
          kind: string;
          difficulty: string;
          positive_only: number;
        }
      | undefined;
    if (!habit) return notFound("habit not found");

    // The profile row is a singleton; create it on first use rather than requiring a
    // separate setup step.
    if (!d.prepare("SELECT id FROM profile WHERE id = 1").get()) {
      d.prepare(
        "INSERT INTO profile (id, name, xp, gold, hp, level) VALUES (1, 'Adventurer', 0, 0, ?, 1)"
      ).run(MAX_HP);
    }

    const day = dayKey(offset);
    const award = awardFor(
      habit.difficulty as Difficulty,
      habit.kind as Kind,
      direction,
      habit.positive_only === 1
    );

    type LogResult =
      | { kind: "duplicate" }
      | { kind: "noop" }
      | {
          kind: "ok";
          xp: number;
          gold: number;
          hp: number;
          level: number;
          leveledUp: boolean;
        };

    const record = d.transaction((): LogResult => {
      const profile = d.prepare("SELECT * FROM profile WHERE id = 1").get() as {
        xp: number;
        gold: number;
        hp: number;
      };

      const before = levelFromXp(profile.xp);

      if (award.xp === 0 && award.gold === 0 && award.hp === 0) {
        // A negative action on a positive-only habit: nothing to record.
        return { kind: "noop" };
      }

      try {
        d.prepare(
          `INSERT INTO log (habit_id, direction, xp, gold, hp, note, day)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          habitId,
          direction,
          award.xp,
          award.gold,
          award.hp,
          String(body.note ?? "").slice(0, 500),
          day
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("UNIQUE") || message.includes("constraint")) {
          return { kind: "duplicate" };
        }
        throw err;
      }

      const nextXp = Math.max(0, profile.xp + award.xp);
      const nextGold = Math.max(0, profile.gold + award.gold);
      const nextHp = clampHp(profile.hp + award.hp);

      d.prepare("UPDATE profile SET xp = ?, gold = ?, hp = ? WHERE id = 1").run(
        nextXp,
        nextGold,
        nextHp
      );

      const after = levelFromXp(nextXp);

      if (direction === "up") {
        d.prepare("UPDATE habits SET counter_up = counter_up + 1 WHERE id = ?").run(
          habitId
        );
      } else {
        d.prepare(
          "UPDATE habits SET counter_down = counter_down + 1 WHERE id = ?"
        ).run(habitId);
      }

      return {
        kind: "ok",
        xp: nextXp,
        gold: nextGold,
        hp: nextHp,
        level: after.level,
        leveledUp: after.level > before.level,
      };
    });

    const result = record();

    if (result.kind === "duplicate") {
      return NextResponse.json(
        {
          error:
            direction === "up"
              ? "already checked in today"
              : "already logged as a slip today",
          duplicate: true,
        },
        { status: 409 }
      );
    }

    if (result.kind === "noop") {
      return NextResponse.json(
        {
          error: "this habit is positive-only, so it cannot be marked as a slip",
          noop: true,
        },
        { status: 400 }
      );
    }

    const profile = d.prepare("SELECT * FROM profile WHERE id = 1").get() as {
      xp: number;
      gold: number;
      hp: number;
    };

    return NextResponse.json(
      {
        awards: award,
        leveledUp: result.leveledUp,
        profile: {
          ...profile,
          hp: clampHp(profile.hp),
          max_hp: MAX_HP,
          ...levelFromXp(profile.xp),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}
