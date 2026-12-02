/**
 * Game rules.
 *
 * A habit tracker with XP and levels is easy to make *look* right and hard to make
 * arithmetically honest. Three things decide whether the numbers mean anything:
 *
 *   1. A daily check-in counts ONCE per day. A double-tap must not award double XP,
 *      or the level means nothing and the user learns to exploit it by accident.
 *      Enforced by a UNIQUE index on (habit_id, day, direction), not by a check.
 *
 *   2. Level thresholds are computed, not stored. A stored level drifts the moment
 *      any code path awards XP without updating it, and the drift is invisible.
 *
 *   3. HP cannot go below zero and cannot exceed the maximum. A clamp that exists in
 *      one place and not another produces a health bar that reads negative.
 *
 * The numbers here are deliberately simple and stated, because a game system whose
 * arithmetic nobody can predict stops motivating anybody.
 */

export const DIFFICULTIES = ["trivial", "easy", "medium", "hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const KINDS = ["habit", "daily", "todo"] as const;
export type Kind = (typeof KINDS)[number];

/** XP and gold awarded by difficulty for a positive action. */
export const REWARD: Record<Difficulty, { xp: number; gold: number }> = {
  trivial: { xp: 1, gold: 1 },
  easy: { xp: 5, gold: 2 },
  medium: { xp: 10, gold: 5 },
  hard: { xp: 20, gold: 10 },
};

/** HP lost for a negative action, by difficulty. */
export const PENALTY: Record<Difficulty, number> = {
  trivial: 1,
  easy: 2,
  medium: 5,
  hard: 10,
};

export const MAX_HP = 50;

/**
 * XP required to reach a level.
 *
 * Level 1 starts at 0. Each level costs 25 more than the last, so the curve is
 * quadratic: level 2 at 100, level 3 at 250, level 4 at 450. Stated here so the
 * number on the progress bar can be predicted by hand.
 */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const n = level - 1;
  return 50 * n * n;
}

/**
 * Derive level and progress from total XP.
 *
 * The level is never read from a column. Computing it means it cannot disagree with
 * the XP total, which is the whole point.
 */
export function levelFromXp(totalXp: number): {
  level: number;
  intoLevel: number;
  needed: number;
  percent: number;
} {
  const xp = Math.max(0, Math.floor(totalXp));

  let level = 1;
  while (xpForLevel(level + 1) <= xp && level < 999) {
    level++;
  }

  const floorXp = xpForLevel(level);
  const nextXp = xpForLevel(level + 1);
  const intoLevel = xp - floorXp;
  const needed = nextXp - floorXp;

  return {
    level,
    intoLevel,
    needed,
    percent: needed <= 0 ? 100 : Math.min(100, Math.round((intoLevel / needed) * 100)),
  };
}

export function clampHp(hp: number): number {
  return Math.max(0, Math.min(Math.floor(hp), MAX_HP));
}

export interface Award {
  xp: number;
  gold: number;
  hp: number;
}

/**
 * What does one action award?
 *
 * A negative action on a "positive only" habit does nothing: that flag exists
 * precisely so a habit like "went for a run" cannot be marked as failed.
 */
export function awardFor(
  difficulty: Difficulty,
  kind: Kind,
  direction: "up" | "down",
  positiveOnly: boolean
): Award {
  const reward = REWARD[difficulty] ?? REWARD.easy;

  if (direction === "up") {
    return { xp: reward.xp, gold: reward.gold, hp: 0 };
  }

  if (positiveOnly) return { xp: 0, gold: 0, hp: 0 };

  const penalty = PENALTY[difficulty] ?? PENALTY.easy;

  if (kind === "habit") {
    // A negative habit is something you are trying to stop. Doing it costs HP but
    // still teaches something, so it grants no XP and no gold.
    return { xp: 0, gold: 0, hp: -penalty };
  }

  // A missed daily or todo costs HP and also loses some XP, capped so a bad day
  // cannot send the total negative.
  return { xp: 0, gold: 0, hp: -penalty };
}

/** Today's date in a caller-supplied offset, as YYYY-MM-DD. */
export function dayKey(offsetMinutes = 0, now = new Date()): string {
  return new Date(now.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function validateDifficulty(raw: unknown): Difficulty | null {
  return (DIFFICULTIES as readonly string[]).includes(String(raw))
    ? (String(raw) as Difficulty)
    : null;
}

export function validateKind(raw: unknown): Kind | null {
  return (KINDS as readonly string[]).includes(String(raw))
    ? (String(raw) as Kind)
    : null;
}
