/**
 * Poll counting.
 *
 * The interesting problem here is not collecting votes, it is DISPLAYING them
 * honestly. Three traps, all of which produce a poll whose numbers look fine and are
 * not:
 *
 *   1. PERCENTAGES THAT DO NOT SUM TO 100. Three options with 1 vote each are
 *      33.33 / 33.33 / 33.33, which sums to 99.99. Round each independently and a
 *      five-option poll can total 98 or 102. A reader who adds the column up sees a
 *      poll that is provably wrong. The fix is largest-remainder apportionment: round
 *      down everywhere, then hand the leftover points to the options with the largest
 *      fractional parts. The total is then exactly 100 whenever there is at least one
 *      vote, and 0 across the board when there is not.
 *
 *   2. DIVIDING BY ZERO. A poll with no votes has no percentages. "0%" for every
 *      option is a claim; the honest answer is that there is no result yet.
 *
 *   3. COUNTING VOTES INSTEAD OF BALLOTS. In a multi-select poll, 40 people choosing
 *      three options each is 120 votes but 40 voters. Reporting "120 votes" makes the
 *      poll look three times as popular as it is. Both numbers are shown, labelled.
 */

export interface Tally {
  option_id: number;
  label: string;
  votes: number;
  percent: number;
}

/**
 * Largest-remainder apportionment to whole percentages summing to exactly 100.
 *
 * Returns the apportioned integers in the same order as `counts`.
 */
export function apportionPercent(counts: number[]): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);

  const exact = counts.map((n) => (n / total) * 100);
  const floors = exact.map((n) => Math.floor(n));
  let remainder = 100 - floors.reduce((sum, n) => sum + n, 0);

  // Distribute the leftover point(s) to the largest fractional parts, breaking ties by
  // the larger count and then by index so the result is deterministic.
  const order = exact
    .map((value, index) => ({
      index,
      fraction: value - Math.floor(value),
      count: counts[index],
    }))
    .sort((a, b) => {
      if (b.fraction !== a.fraction) return b.fraction - a.fraction;
      if (b.count !== a.count) return b.count - a.count;
      return a.index - b.index;
    });

  const result = [...floors];
  for (let i = 0; i < order.length && remainder > 0; i++) {
    result[order[i].index] += 1;
    remainder -= 1;
  }

  return result;
}

/** Same apportionment, but keeping one decimal for the chart labels. */
export function apportionTenths(counts: number[]): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);

  const exact = counts.map((n) => (n / total) * 1000);
  const floors = exact.map((n) => Math.floor(n));
  let remainder = 1000 - floors.reduce((sum, n) => sum + n, 0);

  const order = exact
    .map((value, index) => ({
      index,
      fraction: value - Math.floor(value),
      count: counts[index],
    }))
    .sort((a, b) => {
      if (b.fraction !== a.fraction) return b.fraction - a.fraction;
      if (b.count !== a.count) return b.count - a.count;
      return a.index - b.index;
    });

  const result = [...floors];
  for (let i = 0; i < order.length && remainder > 0; i++) {
    result[order[i].index] += 1;
    remainder -= 1;
  }
  return result;
}

export interface BallotLike {
  voter: string;
  option_ids: number[];
}

export interface OptionLike {
  id: number;
  label: string;
  position: number;
}

export interface PollResult {
  options: Tally[];
  ballots: number;
  total_votes: number;
  has_votes: boolean;
}

/**
 * Count ballots into a displayed result.
 *
 * Votes are recounted from the ballots every time rather than read from a counter
 * column. An incremented counter cannot be audited and drifts the moment one code path
 * forgets to increment it; recounting is cheap at this scale and is checkable.
 */
export function tally(
  options: OptionLike[],
  ballots: BallotLike[]
): PollResult {
  const counts = new Map<number, number>();
  for (const option of options) counts.set(option.id, 0);

  let totalVotes = 0;
  for (const ballot of ballots) {
    for (const optionId of ballot.option_ids) {
      // A vote for an option that no longer exists is ignored, not counted and not
      // an error: options can be removed while a poll is open.
      if (!counts.has(optionId)) continue;
      counts.set(optionId, counts.get(optionId)! + 1);
      totalVotes += 1;
    }
  }

  const ordered = [...options].sort(
    (a, b) => a.position - b.position || a.id - b.id
  );
  const rawCounts = ordered.map((o) => counts.get(o.id) ?? 0);
  const tenths = apportionTenths(rawCounts);

  return {
    options: ordered.map((option, index) => ({
      option_id: option.id,
      label: option.label,
      votes: rawCounts[index],
      percent: tenths[index] / 10,
    })),
    ballots: ballots.length,
    total_votes: totalVotes,
    has_votes: ballots.length > 0,
  };
}

/** A short, unambiguous slug for a poll URL. */
export function makeSlug(random: () => number = Math.random): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 10; i++) {
    out += alphabet[Math.floor(random() * alphabet.length)];
  }
  return out;
}

/**
 * Validate a submitted ballot against a poll's rules.
 *
 * Returns an explicit reason rather than a boolean, because the caller has to tell the
 * voter what to change and "invalid" is not actionable.
 */
export function validateBallot(
  optionIds: number[],
  pollOptions: OptionLike[],
  multi: boolean
): { ok: true; ids: number[] } | { ok: false; error: string } {
  const valid = new Set(pollOptions.map((o) => o.id));

  const unique: number[] = [];
  for (const raw of optionIds) {
    const n = Number(raw);
    if (!Number.isInteger(n)) {
      return { ok: false, error: "each vote must be an option id" };
    }
    if (!valid.has(n)) {
      return { ok: false, error: "that is not an option in this poll" };
    }
    if (!unique.includes(n)) unique.push(n);
  }

  if (unique.length === 0) {
    return { ok: false, error: "choose at least one option" };
  }

  if (!multi && unique.length > 1) {
    return { ok: false, error: "this poll accepts a single choice" };
  }

  return { ok: true, ids: unique };
}
