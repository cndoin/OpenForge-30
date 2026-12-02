/**
 * Expense splitting.
 *
 * Everything here is INTEGER CENTS. There is no float in this file, and that is the
 * single most important design decision in the app.
 *
 * The problem people underestimate is this: 1.00 divided by 3 is 0.33333..., and three
 * of those do not add back to 1.00. Round each share independently and the shares
 * either overshoot the amount (the group now owes more than was spent) or undershoot it
 * (a cent vanishes). Both are visible to users, both generate support questions, and
 * neither can be fixed after the fact because the ledger is what it is.
 *
 * The answer is largest-remainder apportionment, the same method used for seat
 * allocation in elections and for the poll percentages in app 23: give every person the
 * floor of their exact share, then distribute the leftover cents one at a time to the
 * people with the largest fractional remainders. The sum is then EXACTLY the amount,
 * always, and every discrepancy is at most one cent from the exact figure.
 *
 * Two further decisions:
 *
 *   - REMAINDER ORDER IS DETERMINISTIC. Ties break on the member id, not on array
 *     position or insertion order. A split that gives the odd cent to a different person
 *     depending on query order is a bug that reproduces once a month.
 *
 *   - THE PAYER IS NOT SPECIAL. Who paid and who owes are separate. Conflating them
 *     ("the payer gets the change") produces a ledger that cannot express "I paid for
 *     dinner but you owe me for the taxi".
 */

export interface MemberLike {
  id: number;
  name: string;
}

export interface ShareLike {
  member_id: number;
  amount_cents: number;
}

/**
 * Split `amountCents` equally among `memberIds`, in cents that sum to exactly the
 * amount.
 *
 * Negative amounts are handled (a refund), because the same code path pays people back.
 */
export function splitEqually(
  amountCents: number,
  memberIds: number[]
): ShareLike[] {
  const amount = Math.trunc(amountCents);
  const ids = [...new Set(memberIds.map((n) => Math.trunc(n)))];
  if (ids.length === 0) return [];

  // Deterministic order: the remainder must not depend on the caller's array order.
  const ordered = [...ids].sort((a, b) => a - b);
  const sign = amount < 0 ? -1 : 1;
  const magnitude = Math.abs(amount);

  const base = Math.floor(magnitude / ordered.length);
  let remainder = magnitude - base * ordered.length;

  return ordered.map((member_id) => {
    let share = base;
    if (remainder > 0) {
      share += 1;
      remainder -= 1;
    }
    return { member_id, amount_cents: share * sign };
  });
}

/**
 * Split by explicit weights (e.g. 2:1:1 for rooms of different sizes).
 *
 * Same apportionment rule; weights need not sum to anything in particular.
 */
export function splitByWeights(
  amountCents: number,
  weighted: { member_id: number; weight: number }[]
): ShareLike[] {
  const amount = Math.trunc(amountCents);
  const cleaned = weighted
    .map((w) => ({
      member_id: Math.trunc(w.member_id),
      weight: Math.max(0, Math.trunc(w.weight)),
    }))
    .filter((w) => w.weight > 0)
    .sort((a, b) => a.member_id - b.member_id);

  if (cleaned.length === 0) return [];

  const totalWeight = cleaned.reduce((sum, w) => sum + w.weight, 0);
  if (totalWeight === 0) return [];

  const sign = amount < 0 ? -1 : 1;
  const magnitude = Math.abs(amount);

  const exact = cleaned.map((w) => (magnitude * w.weight) / totalWeight);
  const floors = exact.map((v) => Math.floor(v));
  let remainder = magnitude - floors.reduce((sum, n) => sum + n, 0);

  const order = exact
    .map((value, index) => ({
      index,
      fraction: value - Math.floor(value),
      // deterministic tie-break by member id
      memberId: cleaned[index].member_id,
    }))
    .sort((a, b) => {
      if (b.fraction !== a.fraction) return b.fraction - a.fraction;
      return a.memberId - b.memberId;
    });

  const result = [...floors];
  for (let i = 0; i < order.length && remainder > 0; i++) {
    result[order[i].index] += 1;
    remainder -= 1;
  }

  return cleaned.map((w, index) => ({
    member_id: w.member_id,
    amount_cents: result[index] * sign,
  }));
}

/**
 * Split by exact amounts supplied by the user.
 *
 * These must sum to the total. Accepting a mismatch would make the ledger disagree with
 * the bank statement, which is worse than refusing the expense.
 */
export function validateExact(
  amountCents: number,
  shares: ShareLike[]
): { ok: true } | { ok: false; error: string } {
  if (shares.length === 0) return { ok: false, error: "at least one share is required" };

  const total = shares.reduce((sum, s) => sum + Math.trunc(s.amount_cents), 0);
  if (total !== Math.trunc(amountCents)) {
    const diff = Math.trunc(amountCents) - total;
    return {
      ok: false,
      error: `the shares add up to ${formatCents(total)}, which is ${formatCents(
        Math.abs(diff)
      )} ${diff > 0 ? "less" : "more"} than the total`,
    };
  }

  return { ok: true };
}

/** Format integer cents for display. Never used for arithmetic. */
export function formatCents(cents: number): string {
  const n = Math.trunc(cents);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100);
  const part = abs % 100;
  return `${sign}$${whole}.${String(part).padStart(2, "0")}`;
}

/** Parse a user-typed amount into integer cents, or null when it is not a number. */
export function parseCents(input: string): number | null {
  const text = String(input ?? "").trim().replace(/[$,\s]/g, "");
  if (!text) return null;
  // Accept "12", "12.5", "12.50" and reject "12.345" rather than silently rounding.
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;

  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ""] = unsigned.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

/** The amount each member's position stands at, before settlements. */
export interface Balance {
  member_id: number;
  name: string;
  paid_cents: number;
  owed_cents: number;
  balance_cents: number;
}

export function computeBalances(
  members: MemberLike[],
  expenses: { amount_cents: number; paid_by: number }[],
  shares: ShareLike[],
  settlements: { from_member: number; to_member: number; amount_cents: number }[]
): Balance[] {
  const paid = new Map<number, number>();
  const owed = new Map<number, number>();

  for (const member of members) {
    paid.set(member.id, 0);
    owed.set(member.id, 0);
  }

  for (const expense of expenses) {
    if (paid.has(expense.paid_by)) {
      paid.set(expense.paid_by, paid.get(expense.paid_by)! + expense.amount_cents);
    }
  }

  for (const share of shares) {
    if (owed.has(share.member_id)) {
      owed.set(share.member_id, owed.get(share.member_id)! + share.amount_cents);
    }
  }

  for (const settlement of settlements) {
    // A settlement moves money from someone who owed to someone who was owed, so it
    // reduces both balances without changing the total.
    if (paid.has(settlement.to_member)) {
      paid.set(
        settlement.to_member,
        paid.get(settlement.to_member)! - settlement.amount_cents
      );
    }
    if (owed.has(settlement.from_member)) {
      owed.set(
        settlement.from_member,
        owed.get(settlement.from_member)! - settlement.amount_cents
      );
    }
  }

  return members.map((member) => {
    const p = paid.get(member.id) ?? 0;
    const o = owed.get(member.id) ?? 0;
    return {
      member_id: member.id,
      name: member.name,
      paid_cents: p,
      owed_cents: o,
      balance_cents: p - o,
    };
  });
}

/**
 * The transfers that settle everyone up.
 *
 * This is the "who pays whom" list, and there is a real trap: the number of transfers
 * is not unique. Greedy largest-debtor-to-largest-creditor is not optimal in general,
 * but it is exact (balances reach zero), simple, and never produces more than n-1
 * transfers. An optimal solution is NP-hard and would be dishonest to claim here.
 *
 * Every returned transfer is a positive number of cents. A zero transfer is dropped
 * because "pay $0.00" in a list is noise.
 */
export function settleUp(
  balances: Balance[]
): { from_member: number; from_name: string; to_member: number; to_name: string; amount_cents: number }[] {
  // Work on integer copies so nothing can drift.
  const debtors = balances
    .filter((b) => b.balance_cents < 0)
    .map((b) => ({ ...b, remaining: -b.balance_cents }))
    .sort((a, b) => b.remaining - a.remaining || a.member_id - b.member_id);

  const creditors = balances
    .filter((b) => b.balance_cents > 0)
    .map((b) => ({ ...b, remaining: b.balance_cents }))
    .sort((a, b) => b.remaining - a.remaining || a.member_id - b.member_id);

  const transfers: {
    from_member: number;
    from_name: string;
    to_member: number;
    to_name: string;
    amount_cents: number;
  }[] = [];

  let d = 0;
  let c = 0;

  while (d < debtors.length && c < creditors.length) {
    const debtor = debtors[d];
    const creditor = creditors[c];

    const amount = Math.min(debtor.remaining, creditor.remaining);
    if (amount > 0) {
      transfers.push({
        from_member: debtor.member_id,
        from_name: debtor.name,
        to_member: creditor.member_id,
        to_name: creditor.name,
        amount_cents: amount,
      });
    }

    debtor.remaining -= amount;
    creditor.remaining -= amount;

    if (debtor.remaining === 0) d++;
    if (creditor.remaining === 0) c++;
  }

  return transfers;
}

/**
 * The invariant that makes the whole ledger trustworthy: the balances sum to zero.
 *
 * If they do not, a share was recorded without a matching payment (or the reverse) and
 * every settle-up answer derived from it is wrong. The route refuses to report a
 * settle-up when this fails rather than showing plausible-looking transfers.
 */
export function balancesAreConsistent(balances: Balance[]): boolean {
  return balances.reduce((sum, b) => sum + b.balance_cents, 0) === 0;
}
