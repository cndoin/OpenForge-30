import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";
import { buildEmbedScript } from "@/lib/changelog";

export const dynamic = "force-dynamic";

/**
 * Serve the embed script as JavaScript.
 *
 * The origin is baked into the emitted script rather than read from the host page, so a
 * page cannot redirect the widget at an API it does not control. The script itself is
 * generated from a template with no interpolation of user text -- the slug is JSON-quoted
 * by buildEmbedScript, and the feed's own name and description are fetched at runtime and
 * escaped inside the widget.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const feed = d.prepare("SELECT * FROM feeds WHERE slug = ?").get(slug) as
      | { id: number; name: string; slug: string; description: string; accent: string }
      | undefined;

    if (!feed) return notFound("changelog not found");

    const url = new URL(req.url);
    const origin =
      process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "") ?? `${url.protocol}//${url.host}`;

    const script = buildEmbedScript(origin, feed);

    return new NextResponse(script, {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=300",
      },
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST() {
  return badRequest("this endpoint is read-only");
}
