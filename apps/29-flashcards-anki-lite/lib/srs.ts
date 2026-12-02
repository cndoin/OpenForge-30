/**
 * SM-2 spaced repetition.
 *
 * The algorithm itself is forty years old and simple. What is NOT simple is getting the
 * arithmetic right, and the failure modes are subtle.
 *
 *   1. FLOATS IN A SCHEDULER ACCUMULATE. Textbook SM-2 uses an ease factor like 2.5 and
 *      multiplies. Do that with floats and a card with ease 2.5 meeting a factor of 0.72
 *      gives 1.7999999999999998, which is not 2.0 and does not behave like it over
 *      thousands of reviews. Ease is stored here as an INTEGER PERCENT (250 = 2.50) and
 *      all intermediate arithmetic is integer. A card's history is reproducible from its
 *      integer state, which it would not be from a float.
 *
 *   2. THE EASE FLOOR IS 1.30. Without it, a card graded badly enough converges to an ease
 *      near zero and then stays there forever -- the card is never shown again because its
 *      interval is zero. 1.30 is the floor SM-2 specifies and it exists for this reason.
 *
 *   3. A LAPSE IS NOT A FAILED REVIEW WITH A SMALLER INTERVAL. When a card is forgotten
 *      its interval RESETS to 1 day and the repetition counter resets to 0. Merely
 *      shrinking the interval produces a card that comes back in two days, is failed
 *      again, and never leaves the queue.
 *
 *   4. THE NEXT DAY IS COMPUTED, NOT ADDED. `Date.now() + interval * 86400000` crosses a
 *      daylight-saving boundary by an hour, so a card due "tomorrow" can be due yesterday.
 *      The due date is built as a calendar date.
 *
 * Grades follow the SM-2 convention: 0-5, where 3 is the lowest PASSING grade.
 */

export const MIN_EASE = 130; // 1.30
export const DEFAULT_EASE = 250; // 2.50
export const MAX_EASE = 400; // a card cannot become infinitely easy

export interface CardState {
  ease: number;
  interval_days: number;
  repetitions: number;
}

export interface ReviewOutcome {
  ease: number;
  interval_days: number;
  repetitions: number;
  lapsed: boolean;
}

/** Validate a grade. 0-5 only; anything else is a bug in the caller. */
export function isValidGrade(grade: unknown): grade is number {
  return Number.isInteger(grade) && (grade as number) >= 0 && (grade as number) <= 5;
}

/**
 * Apply one grade to a card's state.
 *
 * Integer arithmetic throughout. `ease` is a percent, so an adjustment of "+0.1" is +10.
 */
export function review(state: CardState, grade: number): ReviewOutcome {
  if (!isValidGrade(grade)) {
    throw new Error(`grade must be an integer 0-5, got ${String(grade)}`);
  }

  const ease = clampEase(state.ease);
  const repetitions = Math.max(0, Math.trunc(state.repetitions));
  const interval = Math.max(0, Math.trunc(state.interval_days));

  // grade < 3 is a failure: the card restarts.
  if (grade < 3) {
    const adjusted = clampEase(
      ease + (grade === 0 ? -30 : grade === 1 ? -20 : -10)
    );
    return {
      ease: adjusted,
      interval_days: 1,
      repetitions: 0,
      lapsed: true,
    };
  }

  // Passing. The ease adjustment depends on how confidently it was recalled.
  const adjustment = grade === 5 ? 10 : grade === 4 ? 5 : grade === 3 ? -10 : 0;
  const nextEase = clampEase(ease + adjustment);

  let nextInterval: number;

  if (repetitions === 0) {
    nextInterval = 1;
  } else if (repetitions === 1) {
    // SM-2 uses a fixed 6 days for the second successful review rather than multiplying,
    // because the first interval carries no information about difficulty.
    nextInterval = 6;
  } else {
    // interval * ease, in integer hundredths, then rounded up so a card never gets a
    // shorter interval from a PASSING grade.
    const scaled = Math.round((interval * nextEase) / 100);
    nextInterval = Math.max(interval + 1, scaled);
  }

  // A hard ceiling: beyond a few years the schedule stops being meaningful and the numbers
  // stop fitting comfortably in a date.
  nextInterval = Math.min(nextInterval, 365 * 10);

  return {
    ease: nextEase,
    interval_days: nextInterval,
    repetitions: repetitions + 1,
    lapsed: false,
  };
}

export function clampEase(ease: number): number {
  const value = Math.trunc(ease);
  if (!Number.isFinite(value)) return DEFAULT_EASE;
  return Math.min(MAX_EASE, Math.max(MIN_EASE, value));
}

/**
 * The calendar date `days` ahead, as a UTC ISO string.
 *
 * Built from the date rather than by adding milliseconds, so a daylight-saving transition
 * cannot move a card due tomorrow to yesterday.
 */
export function dueAfter(days: number, from: Date = new Date()): string {
  const whole = Math.max(0, Math.trunc(days));
  const base = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())
  );
  base.setUTCDate(base.getUTCDate() + whole);
  return base.toISOString();
}

/** Human-readable interval, for the button labels. */
export function humanInterval(days: number): string {
  const n = Math.max(0, Math.trunc(days));
  if (n === 0) return "today";
  if (n === 1) return "1 day";
  if (n < 30) return `${n} days`;
  if (n < 365) {
    const months = Math.round(n / 30);
    return `${months} month${months === 1 ? "" : "s"}`;
  }
  const years = Math.round((n / 365) * 10) / 10;
  return `${years} year${years === 1 ? "" : "s"}`;
}

/** What each of the four visible buttons would do, for the UI to label honestly. */
export function previewGrades(state: CardState): {
  grade: number;
  label: string;
  interval: string;
  ease: number;
}[] {
  const labels: Record<number, string> = {
    0: "Again",
    3: "Hard",
    4: "Good",
    5: "Easy",
  };

  return [0, 3, 4, 5].map((grade) => {
    const outcome = review(state, grade);
    return {
      grade,
      label: labels[grade],
      interval: humanInterval(outcome.interval_days),
      ease: outcome.ease,
    };
  });
}

/** Is a card due? Compared as instants, because due_at is a timestamp. */
export function isDue(dueAt: string, now: Date = new Date()): boolean {
  const ms = Date.parse(dueAt);
  if (Number.isNaN(ms)) return true; // an unparseable date should not hide a card forever
  return ms <= now.getTime();
}

/** Days until due, for the "next review" line. Negative when overdue. */
export function daysUntil(dueAt: string, now: Date = new Date()): number {
  const ms = Date.parse(dueAt);
  if (Number.isNaN(ms)) return 0;
  const day = 86400000;
  return Math.ceil((ms - now.getTime()) / day);
}

export interface DeckStats {
  total: number;
  due: number;
  new_cards: number;
  learning: number;
  mature: number;
  average_ease: number;
}

export function deckStats(
  cards: { due_at: string; repetitions: number; interval_days: number; ease: number }[],
  now: Date = new Date()
): DeckStats {
  let due = 0;
  let fresh = 0;
  let learning = 0;
  let mature = 0;
  let easeSum = 0;

  for (const card of cards) {
    if (isDue(card.due_at, now)) due++;
    if (card.repetitions === 0) fresh++;
    else if (card.interval_days < 21) learning++;
    else mature++;
    easeSum += card.ease;
  }

  return {
    total: cards.length,
    due,
    new_cards: fresh,
    learning,
    mature,
    // reported as a percent, matching the stored representation
    average_ease: cards.length ? Math.round(easeSum / cards.length) : 0,
  };
}
