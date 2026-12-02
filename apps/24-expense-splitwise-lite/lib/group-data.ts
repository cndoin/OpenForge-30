import { db } from "@/lib/db";
import {
  balancesAreConsistent,
  computeBalances,
  settleUp,
  type Balance,
  type MemberLike,
  type ShareLike,
} from "@/lib/money";

/**
 * Load a group's complete ledger.
 *
 * This lives in lib rather than in the route because a Next route module may only
 * export HTTP method handlers and a small set of config values; exporting a helper from
 * route.ts is a build error. Both /api/groups and /api/expenses need this, so it has
 * one home.
 */
export interface GroupPayload {
  group: { id: number; name: string };
  members: MemberLike[];
  expenses: {
    id: number;
    description: string;
    amount_cents: number;
    paid_by: number;
    paid_by_name: string;
    split_mode: string;
    created_at: string;
    shares: ShareLike[];
  }[];
  balances: Balance[];
  settlements: {
    id: number;
    from_member: number;
    from_name: string;
    to_member: number;
    to_name: string;
    amount_cents: number;
    created_at: string;
  }[];
  transfers: ReturnType<typeof settleUp>;
  consistent: boolean;
}

export function loadGroup(groupId: number): GroupPayload | null {
  const d = db();
  const group = d.prepare("SELECT * FROM groups WHERE id = ?").get(groupId) as
    | { id: number; name: string }
    | undefined;
  if (!group) return null;

  const members = d
    .prepare("SELECT id, name FROM members WHERE group_id = ? ORDER BY id ASC")
    .all(groupId) as MemberLike[];

  const expenseRows = d
    .prepare(
      `SELECT e.*, m.name AS paid_by_name FROM expenses e
       JOIN members m ON m.id = e.paid_by
       WHERE e.group_id = ? ORDER BY e.id DESC`
    )
    .all(groupId) as {
    id: number;
    description: string;
    amount_cents: number;
    paid_by: number;
    paid_by_name: string;
    split_mode: string;
    created_at: string;
  }[];

  const shareRows = d
    .prepare(
      `SELECT s.expense_id, s.member_id, s.amount_cents FROM shares s
       JOIN expenses e ON e.id = s.expense_id WHERE e.group_id = ?`
    )
    .all(groupId) as { expense_id: number; member_id: number; amount_cents: number }[];

  const sharesByExpense = new Map<number, ShareLike[]>();
  for (const row of shareRows) {
    const list = sharesByExpense.get(row.expense_id) ?? [];
    list.push({ member_id: row.member_id, amount_cents: row.amount_cents });
    sharesByExpense.set(row.expense_id, list);
  }

  const expenses = expenseRows.map((e) => ({
    ...e,
    shares: sharesByExpense.get(e.id) ?? [],
  }));

  const settlementRows = d
    .prepare(
      `SELECT s.*, f.name AS from_name, t.name AS to_name FROM settlements s
       JOIN members f ON f.id = s.from_member
       JOIN members t ON t.id = s.to_member
       WHERE s.group_id = ? ORDER BY s.id DESC`
    )
    .all(groupId) as GroupPayload["settlements"];

  const balances = computeBalances(
    members,
    expenses.map((e) => ({ amount_cents: e.amount_cents, paid_by: e.paid_by })),
    shareRows.map((s) => ({ member_id: s.member_id, amount_cents: s.amount_cents })),
    settlementRows.map((s) => ({
      from_member: s.from_member,
      to_member: s.to_member,
      amount_cents: s.amount_cents,
    }))
  );

  const consistent = balancesAreConsistent(balances);

  return {
    group,
    members,
    expenses,
    balances,
    settlements: settlementRows,
    // Refuse to present a settle-up plan derived from a ledger that does not balance:
    // it would look authoritative and be wrong.
    transfers: consistent ? settleUp(balances) : [],
    consistent,
  };
}
