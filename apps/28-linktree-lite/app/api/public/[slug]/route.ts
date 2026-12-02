import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle, notFound } from "@/lib/api";
import { renderPublicPage, validateTheme } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * The public bio page.
 *
 * Served as a standalone, server-rendered HTML document rather than as a Next page
 * component, for two reasons: a link-in-bio page is what crawlers and social unfurlers
 * read, and they will not run JavaScript; and generating it as a string makes the escaping
 * explicit at every single interpolation rather than trusting JSX to do it.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const page = d.prepare("SELECT * FROM pages WHERE slug = ?").get(slug) as
      | {
          id: number;
          slug: string;
          title: string;
          bio: string;
          theme: string;
          avatar_url: string;
          published: number;
        }
      | undefined;

    if (!page) {
      return new NextResponse("<h1>Page not found</h1>", {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // An unpublished page is not a 404 on the owner's own preview, but it must not be
    // served publicly: that is the whole point of the flag.
    if (!page.published) {
      return new NextResponse(
        "<!doctype html><meta charset=\"utf-8\"><title>Not available</title><p>This page is not published.</p>",
        { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }

    const links = d
      .prepare("SELECT id, label, url, icon FROM links WHERE page_id = ? ORDER BY position ASC, id ASC")
      .all(page.id) as { id: number; label: string; url: string; icon: string }[];

    const socials = d
      .prepare("SELECT network, url FROM socials WHERE page_id = ? ORDER BY position ASC, id ASC")
      .all(page.id) as { network: string; url: string }[];

    const html = renderPublicPage({
      title: page.title,
      bio: page.bio,
      theme: validateTheme(page.theme),
      avatarUrl: page.avatar_url,
      links,
      socials,
    });

    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // A published page is public; caching it briefly is free performance.
        "Cache-Control": "public, max-age=30",
      },
    });
  } catch (err) {
    return handle(err);
  }
}
