import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const history = db()
      .prepare("SELECT * FROM history ORDER BY id DESC LIMIT 100")
      .all();
    return NextResponse.json({ history });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE() {
  try {
    db().prepare("DELETE FROM history").run();
    return NextResponse.json({ cleared: true });
  } catch (err) {
    return handle(err);
  }
}
