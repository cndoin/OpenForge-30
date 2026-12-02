import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { tally, validateBallot, type BallotLike, type OptionLike } from "@/lib/poll";

export const dynamic = "force-dynamic";

/**
 * Cast a ballot.
 *
 * The integrity of the whole poll rests on one thing: the UNIQUE index on
 * (poll_id, voter). A SELECT-then-INSERT check is not enough, because two submissions
 * arriving together both pass the SELECT. The index is what makes exactly one of them
 * count, and the catching of its constraint error is what produces the 409.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      slug?: string;
      voter?: string;
      option_ids?: number[];
    }>(req);

    const slug = String(body.slug ?? "").trim();
    if (!slug) return badRequest("slug is required");

    const voter = String(body.voter ?? "").trim();
    if (!voter) return badRequest("a voter id is required");
    if (voter.length > 100) return badRequest("voter id too long");

    const d = db();
    const poll = d.prepare("SELECT * FROM polls WHERE slug = ?").get(slug) as
      | { id: number; multi: number; closed: number }
      | undefined;
    if (!poll) return notFound("poll not found");

    if (poll.closed) return badRequest("this poll is closed");

    const options = d
      .prepare("SELECT id, label, position FROM options WHERE poll_id = ?")
      .all(poll.id) as OptionLike[];

    const checked = validateBallot(
      Array.isArray(body.option_ids) ? body.option_ids : [],
      options,
      poll.multi === 1
    );
    if (!checked.ok) return badRequest(checked.error);

    // Check first so the common case gets a useful message rather than a constraint
    // error. The UNIQUE index below is still the actual guard.
    const existing = d.prepare(
      "SELECT id FROM ballots WHERE poll_id = ? AND voter = ?"
    ).get(poll.id, voter);
    if (existing) {
      return NextResponse.json(
        { error: "you have already voted in this poll", duplicate: true },
        { status: 409 }
      );
    }

    try {
      const cast = d.transaction(() => {
        const info = d
          .prepare("INSERT INTO ballots (poll_id, voter) VALUES (?, ?)")
          .run(poll.id, voter);
        const ballotId = Number(info.lastInsertRowid);

        const insertVote = d.prepare(
          "INSERT INTO votes (ballot_id, option_id) VALUES (?, ?)"
        );
        for (const optionId of checked.ids) insertVote.run(ballotId, optionId);

        return ballotId;
      });

      cast();
    } catch (err) {
      // The UNIQUE index fired: another request inserted the same (poll, voter)
      // between the check above and this insert.
      if (err instanceof Error && /UNIQUE/i.test(err.message)) {
        return NextResponse.json(
          { error: "you have already voted in this poll", duplicate: true },
          { status: 409 }
        );
      }
      throw err;
    }

    const ballots = d
      .prepare("SELECT id FROM ballots WHERE poll_id = ?")
      .all(poll.id) as { id: number }[];
    const votes = d
      .prepare(
        `SELECT v.ballot_id, v.option_id FROM votes v
         JOIN ballots b ON b.id = v.ballot_id WHERE b.poll_id = ?`
      )
      .all(poll.id) as { ballot_id: number; option_id: number }[];

    const byBallot = new Map<number, number[]>();
    for (const vote of votes) {
      const list = byBallot.get(vote.ballot_id) ?? [];
      list.push(vote.option_id);
      byBallot.set(vote.ballot_id, list);
    }

    const shaped: BallotLike[] = ballots.map((b) => ({
      voter: String(b.id),
      option_ids: byBallot.get(b.id) ?? [],
    }));

    return NextResponse.json({ result: tally(options, shaped) }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
