import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { checkExpiry, checkPasswordGate, type PasteRow } from "@/lib/pastes";

export const dynamic = "force-dynamic";

/**
 * Read one paste.
 *
 * The order of checks is deliberate:
 *
 *   1. does it exist
 *   2. has it expired              -> 410
 *   3. does it need a password     -> 401 with a flag the UI can use
 *   4. is it burn-after-read       -> delete FIRST, then serve
 *   5. serve it and count the view
 *
 * Step 4 is the interesting one. "Read once" has to mean once even when two
 * requests arrive together. Reading the row, then deleting it, then returning it
 * lets both requests see the content. Deleting first with a conditional statement
 * means only one caller can win: the DELETE reports how many rows it removed, and
 * a zero means somebody else got there first.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const paste = d
      .prepare("SELECT * FROM pastes WHERE slug = ?")
      .get(slug) as PasteRow | undefined;
    if (!paste) return notFound("no paste with that address");

    const expiry = checkExpiry(paste);
    if (!expiry.ok) {
      // Delete it now rather than leaving a corpse that says "expired" forever.
      d.prepare("DELETE FROM pastes WHERE id = ?").run(paste.id);
      return NextResponse.json({ error: expiry.reason }, { status: expiry.status });
    }

    const supplied =
      req.headers.get("x-paste-password") ?? new URL(req.url).searchParams.get("password");

    const gate = checkPasswordGate(paste, supplied);
    if (!gate.ok) {
      return NextResponse.json(
        {
          error: gate.reason,
          needs_password: true,
          // the title is safe to reveal: it is what tells the visitor they reached
          // the right paste rather than a wrong slug
          title: paste.title,
          slug: paste.slug,
        },
        { status: gate.status }
      );
    }

    if (paste.burn_after) {
      // Conditional delete: only the request that actually removed the row may
      // return the content.
      const removed = d.prepare("DELETE FROM pastes WHERE id = ?").run(paste.id);
      if (removed.changes === 0) {
        return NextResponse.json(
          { error: "this paste was already read and destroyed" },
          { status: 410 }
        );
      }

      return NextResponse.json({
        paste: {
          slug: paste.slug,
          title: paste.title,
          content: paste.content,
          syntax: paste.syntax,
          views: paste.views + 1,
          created_at: paste.created_at,
          burn_after: 1,
          expires_at: paste.expires_at,
          destroyed: true,
        },
      });
    }

    d.prepare("UPDATE pastes SET views = views + 1 WHERE id = ?").run(paste.id);

    return NextResponse.json({
      paste: {
        slug: paste.slug,
        title: paste.title,
        content: paste.content,
        syntax: paste.syntax,
        views: paste.views + 1,
        created_at: paste.created_at,
        burn_after: 0,
        expires_at: paste.expires_at,
      },
    });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const paste = d
      .prepare("SELECT * FROM pastes WHERE slug = ?")
      .get(slug) as PasteRow | undefined;
    if (!paste) return notFound("no paste with that address");

    // Deleting someone else's protected paste must not be possible just by knowing
    // the slug, so a password-protected paste requires the password to delete too.
    const supplied = req.headers.get("x-paste-password");
    const gate = checkPasswordGate(paste, supplied);
    if (!gate.ok) {
      return NextResponse.json({ error: gate.reason }, { status: gate.status });
    }

    d.prepare("DELETE FROM pastes WHERE id = ?").run(paste.id);
    return NextResponse.json({ deleted: slug });
  } catch (err) {
    return handle(err);
  }
}
