import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { loadGroup } from "@/lib/group-data";
import {
  parseCents,
  splitByWeights,
  splitEqually,
  validateExact,
  type ShareLike,
} from "@/lib/money";

export const dynamic = "force-dynamic";

/**
 * Record an expense.
 *
 * The shares are computed HERE, on the server, and stored as integer cents that sum to
 * exactly the amount. The client is never trusted to supply a consistent split: if it
 * could, two clients could disagree about the same expense and the ledger would be
 * whatever was saved last.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      group_id?: number;
      description?: string;
      amount?: string | number;
      paid_by?: number;
      split_mode?: string;
      member_ids?: number[];
      weights?: { member_id: number; weight: number }[];
      exact?: { member_id: number; amount_cents: number }[];
    }>(req);

    const groupId = Number(body.group_id);
    if (!Number.isInteger(groupId)) return badRequest("group_id is required");

    const d = db();
    const group = d.prepare("SELECT id FROM groups WHERE id = ?").get(groupId);
    if (!group) return notFound("group not found");

    const description = String(body.description ?? "").trim();
    if (!description) return badRequest("a description is required");
    if (description.length > 200) return badRequest("description too long");

    // The amount arrives as a string from a form and as a number from the API. Both are
    // parsed to integer cents; "12.345" is REFUSED rather than silently rounded,
    // because silently rounding somebody's money is not acceptable.
    const rawAmount =
      typeof body.amount === "number" ? body.amount.toFixed(2) : String(body.amount ?? "");
    const amountCents = parseCents(rawAmount);
    if (amountCents === null) {
      return badRequest("the amount must be a number with at most two decimals");
    }
    if (amountCents === 0) return badRequest("the amount cannot be zero");

    const members = d
      .prepare("SELECT id, name FROM members WHERE group_id = ? ORDER BY id ASC")
      .all(groupId) as { id: number; name: string }[];
    const memberIds = new Set(members.map((m) => m.id));

    const paidBy = Number(body.paid_by);
    if (!Number.isInteger(paidBy)) return badRequest("paid_by is required");
    if (!memberIds.has(paidBy)) {
      return badRequest("the payer is not a member of this group");
    }

    const mode = String(body.split_mode ?? "equal");

    let shares: ShareLike[];

    if (mode === "exact") {
      const supplied = Array.isArray(body.exact) ? body.exact : [];
      shares = supplied.map((s) => ({
        member_id: Number(s.member_id),
        amount_cents: Math.trunc(Number(s.amount_cents)),
      }));

      for (const share of shares) {
        if (!memberIds.has(share.member_id)) {
          return badRequest("a share belongs to somebody outside this group");
        }
        if (!Number.isInteger(share.amount_cents)) {
          return badRequest("each share must be a whole number of cents");
        }
      }

      const checked = validateExact(amountCents, shares);
      if (!checked.ok) return badRequest(checked.error);
    } else if (mode === "weight") {
      const weighted = Array.isArray(body.weights) ? body.weights : [];
      for (const w of weighted) {
        if (!memberIds.has(Number(w.member_id))) {
          return badRequest("a weight belongs to somebody outside this group");
        }
      }
      shares = splitByWeights(
        amountCents,
        weighted.map((w) => ({
          member_id: Number(w.member_id),
          weight: Number(w.weight),
        }))
      );
      if (shares.length === 0) return badRequest("weights must include at least one person");
    } else {
      const ids = Array.isArray(body.member_ids) ? body.member_ids : [];
      const cleaned = ids.map((n) => Number(n));
      for (const id of cleaned) {
        if (!memberIds.has(id)) {
          return badRequest("a split member is not in this group");
        }
      }
      shares = splitEqually(amountCents, cleaned);
      if (shares.length === 0) return badRequest("choose at least one person to split with");
    }

    // The one invariant that must hold before anything is written.
    const total = shares.reduce((sum, s) => sum + s.amount_cents, 0);
    if (total !== amountCents) {
      return badRequest(
        "the computed shares do not add up to the amount, which is a bug"
      );
    }

    const create = d.transaction(() => {
      const info = d
        .prepare(
          `INSERT INTO expenses (group_id, description, amount_cents, paid_by, split_mode)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(groupId, description.slice(0, 200), amountCents, paidBy, mode);

      const expenseId = Number(info.lastInsertRowid);
      const insertShare = d.prepare(
        "INSERT INTO shares (expense_id, member_id, amount_cents) VALUES (?, ?, ?)"
      );
      for (const share of shares) {
        insertShare.run(expenseId, share.member_id, share.amount_cents);
      }

      return expenseId;
    });

    create();
    return NextResponse.json(loadGroup(groupId), { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("expense id is required");

    const d = db();
    const expense = d
      .prepare("SELECT group_id FROM expenses WHERE id = ?")
      .get(id) as { group_id: number } | undefined;
    if (!expense) return notFound("expense not found");

    d.prepare("DELETE FROM shares WHERE expense_id = ?").run(id);
    d.prepare("DELETE FROM expenses WHERE id = ?").run(id);

    return NextResponse.json(loadGroup(expense.group_id));
  } catch (err) {
    return handle(err);
  }
}
