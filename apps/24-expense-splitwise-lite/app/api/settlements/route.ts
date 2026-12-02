import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { loadGroup } from "@/lib/group-data";
import { parseCents } from "@/lib/money";

export const dynamic = "force-dynamic";

/**
 * Record a settlement: A paid B some money.
 *
 * A settlement is NOT an expense. Recording it as one ("A paid for settling up") gets
 * the balances wrong twice: it adds a payment nobody made and a debt nobody owes. It is
 * its own row that quietly moves both members' positions toward zero.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      group_id?: number;
      from_member?: number;
      to_member?: number;
      amount?: string | number;
    }>(req);

    const groupId = Number(body.group_id);
    if (!Number.isInteger(groupId)) return badRequest("group_id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM groups WHERE id = ?").get(groupId)) {
      return notFound("group not found");
    }

    const fromMember = Number(body.from_member);
    const toMember = Number(body.to_member);
    if (!Number.isInteger(fromMember) || !Number.isInteger(toMember)) {
      return badRequest("from_member and to_member are required");
    }
    if (fromMember === toMember) {
      return badRequest("a member cannot settle up with themselves");
    }

    const members = d
      .prepare("SELECT id FROM members WHERE group_id = ?")
      .all(groupId) as { id: number }[];
    const ids = new Set(members.map((m) => m.id));
    if (!ids.has(fromMember) || !ids.has(toMember)) {
      return badRequest("both members must belong to this group");
    }

    const rawAmount =
      typeof body.amount === "number" ? body.amount.toFixed(2) : String(body.amount ?? "");
    const amountCents = parseCents(rawAmount);
    if (amountCents === null) return badRequest("the amount must be a number");
    if (amountCents <= 0) return badRequest("a settlement must be a positive amount");

    d.prepare(
      `INSERT INTO settlements (group_id, from_member, to_member, amount_cents)
       VALUES (?, ?, ?, ?)`
    ).run(groupId, fromMember, toMember, amountCents);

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
    if (!Number.isInteger(id)) return badRequest("settlement id is required");

    const d = db();
    const row = d
      .prepare("SELECT group_id FROM settlements WHERE id = ?")
      .get(id) as { group_id: number } | undefined;
    if (!row) return notFound("settlement not found");

    d.prepare("DELETE FROM settlements WHERE id = ?").run(id);
    return NextResponse.json(loadGroup(row.group_id));
  } catch (err) {
    return handle(err);
  }
}
