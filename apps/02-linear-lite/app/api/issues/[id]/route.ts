import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import type { IssueRow, Priority, State } from "../route";

export const dynamic = "force-dynamic";

const STATES = ["backlog", "todo", "in_progress", "done", "cancelled"];
const PRIORITIES = ["none", "low", "medium", "high", "urgent"];

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const issueId = Number(id);
    if (!Number.isInteger(issueId)) return badRequest("bad issue id");

    const d = db();
    const issue = d
      .prepare("SELECT * FROM issues WHERE id = ?")
      .get(issueId) as IssueRow | undefined;
    if (!issue) return notFound("issue not found");

    const comments = d
      .prepare(
        "SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at ASC, id ASC"
      )
      .all(issueId);

    return NextResponse.json({ issue, comments });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const issueId = Number(id);
    if (!Number.isInteger(issueId)) return badRequest("bad issue id");

    const body = await readJson<{
      title?: string;
      description?: string;
      state?: string;
      priority?: string;
      assignee?: string;
      position?: number;
    }>(req);

    const d = db();
    const existing = d
      .prepare("SELECT * FROM issues WHERE id = ?")
      .get(issueId) as IssueRow | undefined;
    if (!existing) return notFound("issue not found");

    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) return badRequest("title cannot be empty");
      d.prepare("UPDATE issues SET title = ? WHERE id = ?").run(t, issueId);
    }
    if (body.description !== undefined) {
      d.prepare("UPDATE issues SET description = ? WHERE id = ?").run(
        String(body.description),
        issueId
      );
    }
    if (body.state !== undefined) {
      if (!STATES.includes(body.state)) {
        return badRequest(`unknown state: ${body.state}`);
      }
      d.prepare("UPDATE issues SET state = ? WHERE id = ?").run(
        body.state,
        issueId
      );
    }
    if (body.priority !== undefined) {
      if (!PRIORITIES.includes(body.priority)) {
        return badRequest(`unknown priority: ${body.priority}`);
      }
      d.prepare("UPDATE issues SET priority = ? WHERE id = ?").run(
        body.priority,
        issueId
      );
    }
    if (body.assignee !== undefined) {
      d.prepare("UPDATE issues SET assignee = ? WHERE id = ?").run(
        String(body.assignee),
        issueId
      );
    }
    if (body.position !== undefined) {
      d.prepare("UPDATE issues SET position = ? WHERE id = ?").run(
        Number(body.position),
        issueId
      );
    }

    d.prepare("UPDATE issues SET updated_at = datetime('now') WHERE id = ?").run(
      issueId
    );

    const issue = d.prepare("SELECT * FROM issues WHERE id = ?").get(issueId);
    return NextResponse.json({ issue });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const issueId = Number(id);
    if (!Number.isInteger(issueId)) return badRequest("bad issue id");

    const d = db();
    const existing = d.prepare("SELECT id FROM issues WHERE id = ?").get(issueId);
    if (!existing) return notFound("issue not found");

    d.prepare("DELETE FROM comments WHERE issue_id = ?").run(issueId);
    d.prepare("DELETE FROM issues WHERE id = ?").run(issueId);
    return NextResponse.json({ deleted: issueId });
  } catch (err) {
    return handle(err);
  }
}
