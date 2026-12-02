"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Circle,
  CircleDot,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowUp,
  ChevronsUp,
  Minus,
  Plus,
  Search,
  Trash2,
  MessageSquare,
  X,
} from "lucide-react";

type State = "backlog" | "todo" | "in_progress" | "done" | "cancelled";
type Priority = "none" | "low" | "medium" | "high" | "urgent";

interface Issue {
  id: number;
  identifier: string;
  title: string;
  description: string;
  state: State;
  priority: Priority;
  assignee: string;
  position: number;
  updated_at: string;
}

interface Comment {
  id: number;
  issue_id: number;
  author: string;
  body: string;
  created_at: string;
}

const COLUMNS: { key: State; label: string; icon: React.ReactNode }[] = [
  { key: "backlog", label: "Backlog", icon: <Circle size={13} /> },
  { key: "todo", label: "Todo", icon: <CircleDot size={13} /> },
  { key: "in_progress", label: "In Progress", icon: <AlertTriangle size={13} /> },
  { key: "done", label: "Done", icon: <CheckCircle2 size={13} /> },
  { key: "cancelled", label: "Cancelled", icon: <XCircle size={13} /> },
];

const PRIORITY_META: Record<
  Priority,
  { label: string; icon: React.ReactNode; className: string }
> = {
  none: { label: "No priority", icon: <Minus size={12} />, className: "text-slate-600" },
  low: { label: "Low", icon: <ArrowUp size={12} className="rotate-180" />, className: "text-slate-400" },
  medium: { label: "Medium", icon: <Minus size={12} />, className: "text-sky-400" },
  high: { label: "High", icon: <ArrowUp size={12} />, className: "text-amber-400" },
  urgent: { label: "Urgent", icon: <ChevronsUp size={12} />, className: "text-red-400" },
};

export default function Board() {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [query, setQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<Priority | "all">("all");
  const [selected, setSelected] = useState<number | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [draft, setDraft] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (priorityFilter !== "all") params.set("priority", priorityFilter);
    const r = await fetch(`/api/issues?${params}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setIssues(data.issues ?? []);
  }, [query, priorityFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const active = useMemo(
    () => issues.find((i) => i.id === selected) ?? null,
    [issues, selected]
  );

  useEffect(() => {
    if (selected === null) {
      setComments([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const r = await fetch(`/api/issues/${selected}/comments`, {
        cache: "no-store",
      });
      if (!r.ok || cancelled) return;
      const data = await r.json();
      setComments(data.comments ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [selected]);

  async function createIssue(state: State) {
    const title = newTitle.trim();
    if (!title) return;
    setError(null);
    const r = await fetch("/api/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, state }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not create issue");
      return;
    }
    const data = await r.json();
    setNewTitle("");
    setCreating(null);
    await load();
    setSelected(data.issue.id);
  }

  async function patchIssue(id: number, patch: Record<string, unknown>) {
    // optimistic: the board is a live surface, and waiting for a round trip to
    // move a card makes dragging feel broken
    setIssues((prev) =>
      prev.map((i) => (i.id === id ? ({ ...i, ...patch } as Issue) : i))
    );
    const r = await fetch(`/api/issues/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "update failed");
      await load();
    }
  }

  async function deleteIssue(id: number) {
    if (!confirm("Delete this issue and its comments?")) return;
    await fetch(`/api/issues/${id}`, { method: "DELETE" });
    if (selected === id) setSelected(null);
    await load();
  }

  async function addComment() {
    if (selected === null || !draft.trim()) return;
    const r = await fetch(`/api/issues/${selected}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: draft.trim() }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "comment failed");
      return;
    }
    const data = await r.json();
    setComments((c) => [...c, data.comment]);
    setDraft("");
  }

  function onDrop(state: State) {
    if (dragId === null) return;
    const issue = issues.find((i) => i.id === dragId);
    setDragId(null);
    if (!issue || issue.state === state) return;
    patchIssue(issue.id, { state });
  }

  const byState = useMemo(() => {
    const map = new Map<State, Issue[]>();
    for (const c of COLUMNS) map.set(c.key, []);
    for (const i of issues) {
      if (!map.has(i.state)) map.set(i.state, []);
      map.get(i.state)!.push(i);
    }
    return map;
  }, [issues]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Linear Lite
        </span>

        <div className="relative">
          <Search
            size={13}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            data-testid="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search issues..."
            className="w-56 rounded border border-line bg-[#0e1219] py-1 pl-7 pr-2 text-xs text-slate-200 placeholder:text-slate-600 focus:border-[#4f9dff] focus:outline-none"
          />
        </div>

        <select
          data-testid="priority-filter"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as Priority | "all")}
          className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-300"
        >
          <option value="all">All priorities</option>
          {(Object.keys(PRIORITY_META) as Priority[]).map((p) => (
            <option key={p} value={p}>
              {PRIORITY_META[p].label}
            </option>
          ))}
        </select>

        <span data-testid="issue-count" className="ml-auto text-xs text-slate-500">
          {issues.length} issue{issues.length === 1 ? "" : "s"}
        </span>
      </header>

      {error ? (
        <div className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-1.5 text-xs text-red-300">
          <X size={12} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 gap-3 overflow-x-auto p-3">
          {COLUMNS.map((col) => {
            const list = byState.get(col.key) ?? [];
            return (
              <section
                key={col.key}
                data-testid={`column-${col.key}`}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => onDrop(col.key)}
                className="flex w-64 shrink-0 flex-col rounded border border-line bg-panel"
              >
                <div className="flex items-center gap-1.5 border-b border-line px-2.5 py-2 text-xs text-slate-400">
                  {col.icon}
                  {col.label}
                  <span className="ml-auto text-slate-600">{list.length}</span>
                </div>

                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
                  {list.map((i) => (
                    <article
                      key={i.id}
                      data-testid={`issue-card-${i.id}`}
                      draggable
                      onDragStart={() => setDragId(i.id)}
                      onClick={() => setSelected(i.id)}
                      className={`cursor-pointer rounded border px-2 py-1.5 text-sm ${
                        selected === i.id
                          ? "border-[#4f9dff] bg-[#161c28]"
                          : "border-line bg-[#0f131a] hover:border-slate-600"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                        <span className={PRIORITY_META[i.priority].className}>
                          {PRIORITY_META[i.priority].icon}
                        </span>
                        {i.identifier}
                        {i.assignee ? (
                          <span className="ml-auto rounded bg-[#1e2635] px-1">
                            {i.assignee}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-slate-200">
                        {i.title}
                      </div>
                    </article>
                  ))}

                  {creating === col.key ? (
                    <input
                      autoFocus
                      data-testid={`new-issue-input-${col.key}`}
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") createIssue(col.key);
                        if (e.key === "Escape") {
                          setCreating(null);
                          setNewTitle("");
                        }
                      }}
                      onBlur={() => {
                        if (!newTitle.trim()) setCreating(null);
                      }}
                      placeholder="Issue title, then Enter"
                      className="w-full rounded border border-[#4f9dff] bg-[#0e1219] px-2 py-1 text-sm text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <button
                      data-testid={`add-issue-${col.key}`}
                      onClick={() => {
                        setCreating(col.key);
                        setNewTitle("");
                      }}
                      className="flex w-full items-center gap-1 rounded px-2 py-1 text-xs text-slate-600 hover:bg-[#171c26] hover:text-slate-300"
                    >
                      <Plus size={12} /> Add
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* detail drawer */}
        {active ? (
          <aside className="flex w-96 shrink-0 flex-col border-l border-line bg-panel">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs text-slate-500">
              <span data-testid="detail-identifier">{active.identifier}</span>
              <button
                aria-label="Delete issue"
                data-testid="delete-issue"
                className="ml-auto text-slate-600 hover:text-red-400"
                onClick={() => deleteIssue(active.id)}
              >
                <Trash2 size={13} />
              </button>
              <button
                aria-label="Close"
                className="text-slate-600 hover:text-slate-300"
                onClick={() => setSelected(null)}
              >
                <X size={13} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              <input
                data-testid="detail-title"
                value={active.title}
                onChange={(e) => patchIssue(active.id, { title: e.target.value })}
                className="mb-3 w-full bg-transparent text-lg font-semibold text-white focus:outline-none"
              />

              <div className="mb-3 flex flex-wrap gap-1.5">
                <select
                  data-testid="detail-state"
                  value={active.state}
                  onChange={(e) =>
                    patchIssue(active.id, { state: e.target.value })
                  }
                  className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-300"
                >
                  {COLUMNS.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>

                <select
                  data-testid="detail-priority"
                  value={active.priority}
                  onChange={(e) =>
                    patchIssue(active.id, { priority: e.target.value })
                  }
                  className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-300"
                >
                  {(Object.keys(PRIORITY_META) as Priority[]).map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_META[p].label}
                    </option>
                  ))}
                </select>

                <input
                  data-testid="detail-assignee"
                  value={active.assignee}
                  placeholder="assignee"
                  onChange={(e) =>
                    patchIssue(active.id, { assignee: e.target.value })
                  }
                  className="w-28 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-300 placeholder:text-slate-600"
                />
              </div>

              <textarea
                data-testid="detail-description"
                value={active.description}
                placeholder="Add a description..."
                rows={4}
                onChange={(e) =>
                  patchIssue(active.id, { description: e.target.value })
                }
                className="mb-4 w-full resize-none rounded border border-line bg-[#0e1219] p-2 text-sm text-slate-200 placeholder:text-slate-600 focus:border-[#4f9dff] focus:outline-none"
              />

              <div className="mb-2 flex items-center gap-1 text-xs text-slate-500">
                <MessageSquare size={12} /> {comments.length} comment
                {comments.length === 1 ? "" : "s"}
              </div>
              <ul data-testid="comments" className="space-y-1.5">
                {comments.map((c) => (
                  <li
                    key={c.id}
                    className="rounded border border-line bg-[#0f131a] px-2 py-1.5 text-sm text-slate-300"
                  >
                    <div className="text-[10px] text-slate-500">
                      {c.author} · {c.created_at}
                    </div>
                    {c.body}
                  </li>
                ))}
              </ul>

              <div className="mt-2 flex gap-1.5">
                <input
                  data-testid="comment-input"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addComment();
                  }}
                  placeholder="Leave a comment"
                  className="flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="comment-submit"
                  onClick={addComment}
                  className="rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-200 hover:bg-[#27334a]"
                >
                  Post
                </button>
              </div>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
