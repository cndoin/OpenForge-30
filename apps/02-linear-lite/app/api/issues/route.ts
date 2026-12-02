import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const STATES = ["backlog", "todo", "in_progress", "done", "cancelled"] as const;
const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;

export type State = (typeof STATES)[number];
export type Priority = (typeof PRIORITIES)[number];

export interface IssueRow {
  id: number;
  identifier: string;
  title: string;
  description: string;
  state: State;
  priority: Priority;
  assignee: string;
  project_id: number | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const state = url.searchParams.get("state");
    const q = (url.searchParams.get("q") ?? "").trim();
    const priority = url.searchParams.get("priority");

    const where: string[] = [];
    const params: unknown[] = [];

    if (state && (STATES as readonly string[]).includes(state)) {
      where.push("state = ?");
      params.push(state);
    }
    if (priority && (PRIORITIES as readonly string[]).includes(priority)) {
      where.push("priority = ?");
      params.push(priority);
    }
    if (q) {
      // identifier and title are searched together because a user pastes either
      where.push("(title LIKE ? OR identifier LIKE ? OR description LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    const sql =
      "SELECT * FROM issues" +
      (where.length ? " WHERE " + where.join(" AND ") : "") +
      " ORDER BY position ASC, id ASC";

    const issues = db().prepare(sql).all(...params) as IssueRow[];
    return NextResponse.json({ issues, states: STATES, priorities: PRIORITIES });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      title?: string;
      description?: string;
      state?: State;
      priority?: Priority;
      assignee?: string;
      project_id?: number | null;
    }>(req);

    const title = (body.title ?? "").trim();
    if (!title) return badRequest("title is required");
    if (title.length > 200) return badRequest("title too long");

    const state: State = (STATES as readonly string[]).includes(
      body.state as string
    )
      ? (body.state as State)
      : "backlog";
    const priority: Priority = (PRIORITIES as readonly string[]).includes(
      body.priority as string
    )
      ? (body.priority as Priority)
      : "none";

    const d = db();

    // The identifier is derived from the row id, not from a separate counter.
    // A counter column would need to be incremented in the same transaction and
    // is the classic place to get duplicate keys under concurrency; the id is
    // already unique and monotonic.
    const maxPos = d
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM issues")
      .get() as { m: number };

    const info = d
      .prepare(
        `INSERT INTO issues (identifier, title, description, state, priority, assignee, project_id, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        "TMP",
        title,
        String(body.description ?? ""),
        state,
        priority,
        String(body.assignee ?? ""),
        body.project_id ?? null,
        maxPos.m + 1
      );

    const id = Number(info.lastInsertRowid);
    const identifier = `ENG-${id}`;
    d.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(identifier, id);

    const issue = d
      .prepare("SELECT * FROM issues WHERE id = ?")
      .get(id) as IssueRow;
    return NextResponse.json({ issue }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
