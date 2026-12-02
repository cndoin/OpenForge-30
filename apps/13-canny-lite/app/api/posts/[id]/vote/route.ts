import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { validateVoter } from "@/lib/votes";

export const dynamic = "force-dynamic";

/**
 * Vote on a post.
 *
 * The interesting part is that correctness here does not come from a check. It
 * comes from the UNIQUE index on (post_id, voter): the INSERT either works or the
 * database refuses it, atomically. A `SELECT ... then INSERT` has a gap that two
 * concurrent requests slip through, and the resulting vote count is unexplainable.
 *
 * `posts.votes` is then RECOUNTED from the votes table rather than incremented.
 * A counter maintained by arithmetic drifts the moment any path forgets to update
 * it, and a vote count people can see is exactly the number that must not drift.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const postId = Number(id);
    if (!Number.isInteger(postId)) return badRequest("bad post id");

    const body = await readJson<{ voter?: string; direction?: "up" | "down" }>(req);
    const voter = validateVoter(body.voter);
    if (!voter) return badRequest("a voter id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM posts WHERE id = ?").get(postId)) {
      return notFound("post not found");
    }

    const direction = body.direction === "down" ? "down" : "up";

    let voted: boolean;

    if (direction === "up") {
      try {
        d.prepare("INSERT INTO votes (post_id, voter) VALUES (?, ?)").run(
          postId,
          voter
        );
        voted = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("UNIQUE") || message.includes("constraint")) {
          // Already voted. Report that plainly rather than as an error.
          voted = false;
        } else {
          throw err;
        }
      }
    } else {
      d.prepare("DELETE FROM votes WHERE post_id = ? AND voter = ?").run(
        postId,
        voter
      );
      voted = false;
    }

    // Recount, do not increment.
    const count = d
      .prepare("SELECT COUNT(*) AS n FROM votes WHERE post_id = ?")
      .get(postId) as { n: number };
    d.prepare("UPDATE posts SET votes = ? WHERE id = ?").run(count.n, postId);

    return NextResponse.json({ votes: count.n, voted });
  } catch (err) {
    return handle(err);
  }
}
