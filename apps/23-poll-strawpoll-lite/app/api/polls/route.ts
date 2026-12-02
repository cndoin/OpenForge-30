import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { makeSlug, tally, type BallotLike, type OptionLike } from "@/lib/poll";

export const dynamic = "force-dynamic";

function loadPoll(slug: string) {
  const d = db();
  const poll = d.prepare("SELECT * FROM polls WHERE slug = ?").get(slug) as
    | {
        id: number;
        slug: string;
        question: string;
        description: string;
        multi: number;
        closed: number;
        created_at: string;
      }
    | undefined;
  if (!poll) return null;

  const options = d
    .prepare("SELECT id, label, position FROM options WHERE poll_id = ? ORDER BY position ASC, id ASC")
    .all(poll.id) as OptionLike[];

  const ballots = d
    .prepare("SELECT id, voter FROM ballots WHERE poll_id = ? ORDER BY id ASC")
    .all(poll.id) as { id: number; voter: string }[];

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
    voter: b.voter,
    option_ids: byBallot.get(b.id) ?? [],
  }));

  return { poll, options, result: tally(options, shaped) };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);

    const slugParam = url.searchParams.get("slug");
    if (slugParam && slugParam.trim()) {
      const found = loadPoll(slugParam.trim());
      if (!found) return notFound("poll not found");
      return NextResponse.json(found);
    }

    const polls = db()
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM ballots b WHERE b.poll_id = p.id) AS ballot_count,
                (SELECT COUNT(*) FROM options o WHERE o.poll_id = p.id) AS option_count
         FROM polls p ORDER BY p.id DESC LIMIT 100`
      )
      .all();

    return NextResponse.json({ polls });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      question?: string;
      description?: string;
      options?: string[];
      multi?: boolean;
    }>(req);

    const question = String(body.question ?? "").trim();
    if (!question) return badRequest("a question is required");
    if (question.length > 300) return badRequest("question too long");

    const rawOptions = Array.isArray(body.options) ? body.options : [];
    const labels = rawOptions
      .map((o) => String(o ?? "").trim())
      .filter(Boolean);

    if (labels.length < 2) return badRequest("a poll needs at least two options");
    if (labels.length > 20) return badRequest("a poll can have at most 20 options");

    const d = db();

    // Slugs are short and random rather than derived from the question: two people can
    // ask the same question, and a poll URL gets pasted around.
    let slug = makeSlug();
    let attempts = 0;
    while (d.prepare("SELECT id FROM polls WHERE slug = ?").get(slug)) {
      slug = makeSlug();
      if (++attempts > 50) return badRequest("could not allocate a poll id");
    }

    const create = d.transaction(() => {
      const info = d
        .prepare(
          "INSERT INTO polls (slug, question, description, multi) VALUES (?, ?, ?, ?)"
        )
        .run(
          slug,
          question,
          String(body.description ?? "").slice(0, 2000),
          body.multi ? 1 : 0
        );

      const pollId = Number(info.lastInsertRowid);
      const insertOption = d.prepare(
        "INSERT INTO options (poll_id, label, position) VALUES (?, ?, ?)"
      );
      labels.forEach((label, index) => {
        insertOption.run(pollId, label.slice(0, 200), index);
      });

      return pollId;
    });

    create();
    const found = loadPoll(slug);
    return NextResponse.json(found, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

/** Close or reopen a poll. A closed poll keeps its results and refuses new ballots. */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{ slug?: string; closed?: boolean }>(req);

    const slug = String(body.slug ?? "").trim();
    if (!slug) return badRequest("slug is required");

    const d = db();
    if (!d.prepare("SELECT id FROM polls WHERE slug = ?").get(slug)) {
      return notFound("poll not found");
    }

    d.prepare("UPDATE polls SET closed = ? WHERE slug = ?").run(
      body.closed ? 1 : 0,
      slug
    );

    const found = loadPoll(slug);
    return NextResponse.json(found);
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = (url.searchParams.get("slug") ?? "").trim();
    if (!slug) return badRequest("slug is required");

    const d = db();
    const poll = d.prepare("SELECT id FROM polls WHERE slug = ?").get(slug) as
      | { id: number }
      | undefined;
    if (!poll) return notFound("poll not found");

    // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
    // PRAGMA foreign_keys on, which this connection does not set.
    d.prepare(
      "DELETE FROM votes WHERE ballot_id IN (SELECT id FROM ballots WHERE poll_id = ?)"
    ).run(poll.id);
    d.prepare("DELETE FROM ballots WHERE poll_id = ?").run(poll.id);
    d.prepare("DELETE FROM votes WHERE option_id IN (SELECT id FROM options WHERE poll_id = ?)").run(
      poll.id
    );
    d.prepare("DELETE FROM options WHERE poll_id = ?").run(poll.id);
    d.prepare("DELETE FROM polls WHERE id = ?").run(poll.id);

    return NextResponse.json({ deleted: slug });
  } catch (err) {
    return handle(err);
  }
}
