import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { SUBSCRIBER_RE } from "@/lib/status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const subscribers = db()
      .prepare("SELECT id, email, created_at FROM subscribers ORDER BY id DESC")
      .all();
    return NextResponse.json({ subscribers });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ email?: string }>(req);
    const email = String(body.email ?? "").trim().toLowerCase();

    if (!SUBSCRIBER_RE.test(email)) return badRequest("that is not a valid email");
    if (email.length > 254) return badRequest("email is too long");

    const d = db();

    // Subscribing twice is not an error worth showing someone. Report it, but do
    // not create a second row.
    const existing = d
      .prepare("SELECT id FROM subscribers WHERE email = ?")
      .get(email);
    if (existing) {
      return NextResponse.json({ subscribed: true, already: true });
    }

    d.prepare("INSERT INTO subscribers (email) VALUES (?)").run(email);
    return NextResponse.json({ subscribed: true, already: false }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    // Number(null) is 0, which is a valid integer, so a missing id was reported as
    // "no such subscriber" instead of "subscriber id is required".
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("subscriber id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM subscribers WHERE id = ?").get(id)) {
      return badRequest("no such subscriber");
    }

    d.prepare("DELETE FROM subscribers WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
