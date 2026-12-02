"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronUp,
  MessageSquare,
  Plus,
  ArrowLeft,
  AlertTriangle,
  Check,
  LayoutList,
  Trash2,
} from "lucide-react";

type Status = "open" | "planned" | "in_progress" | "done" | "declined";

interface Board {
  id: number;
  slug: string;
  name: string;
  description: string;
  post_count: number;
}

interface Post {
  id: number;
  board_id: number;
  title: string;
  body: string;
  status: Status;
  author: string;
  votes: number;
  created_at: string;
  comment_count: number;
  board_name: string;
  board_slug: string;
}

interface Comment {
  id: number;
  author: string;
  body: string;
  created_at: string;
}

const STATUSES: Status[] = ["open", "planned", "in_progress", "done", "declined"];

const STATUS_STYLE: Record<Status, string> = {
  open: "bg-slate-800 text-slate-300",
  planned: "bg-violet-950 text-violet-300",
  in_progress: "bg-amber-950 text-amber-300",
  done: "bg-emerald-950 text-emerald-300",
  declined: "bg-red-950 text-red-300",
};

const STATUS_LABEL: Record<Status, string> = {
  open: "Open",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  declined: "Declined",
};

export default function Client() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [activeBoard, setActiveBoard] = useState<number | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [voted, setVoted] = useState<number[]>([]);
  const [statusFilter, setStatusFilter] = useState<Status | "all">("all");
  const [sort, setSort] = useState<"top" | "new">("top");
  const [detail, setDetail] = useState<{ post: Post; comments: Comment[] } | null>(
    null
  );
  const [commentDraft, setCommentDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [newPost, setNewPost] = useState({ title: "", body: "", author: "" });
  const [showNew, setShowNew] = useState(false);

  /**
   * The voter id is generated once per browser and kept in localStorage.
   *
   * There is no login, so this is not an identity and the README says so plainly:
   * it stops one browser from voting twice by accident, it does not stop somebody
   * determined to stuff a ballot. Pretending otherwise would be worse than being
   * clear about it.
   */
  const [voter, setVoter] = useState("");

  useEffect(() => {
    let id = "";
    try {
      id = localStorage.getItem("canny-voter") ?? "";
      if (!id) {
        id = "v-" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
        localStorage.setItem("canny-voter", id);
      }
    } catch {
      // storage disabled: fall back to a per-session id, which still stops
      // double clicks within the session
      id = "s-" + Math.random().toString(36).slice(2, 12);
    }
    setVoter(id);
  }, []);

  const loadBoards = useCallback(async () => {
    const r = await fetch("/api/boards", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setBoards(data.boards ?? []);
    return data.boards as Board[];
  }, []);

  const loadPosts = useCallback(
    async (boardId: number | null) => {
      const params = new URLSearchParams();
      if (boardId !== null) params.set("board_id", String(boardId));
      if (statusFilter !== "all") params.set("status", statusFilter);
      params.set("sort", sort);
      if (voter) params.set("voter", voter);

      const r = await fetch(`/api/posts?${params}`, { cache: "no-store" });
      if (!r.ok) return;
      const data = await r.json();
      setPosts(data.posts ?? []);
      setVoted(data.voted ?? []);
    },
    [statusFilter, sort, voter]
  );

  useEffect(() => {
    loadBoards().then((list) => {
      if (list.length && activeBoard === null) setActiveBoard(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadBoards]);

  useEffect(() => {
    loadPosts(activeBoard);
  }, [activeBoard, loadPosts]);

  async function toggleVote(post: Post) {
    if (!voter) return;
    const hasVoted = voted.includes(post.id);

    // Optimistic: a vote button that waits for a round trip feels broken.
    const nextVotes = post.votes + (hasVoted ? -1 : 1);
    setPosts((ps) =>
      ps.map((p) => (p.id === post.id ? { ...p, votes: nextVotes } : p))
    );
    setVoted((v) =>
      hasVoted ? v.filter((x) => x !== post.id) : [...v, post.id]
    );

    const r = await fetch(`/api/posts/${post.id}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        voter,
        direction: hasVoted ? "down" : "up",
      }),
    });

    if (!r.ok) {
      // put it back rather than leave the UI claiming something that did not happen
      setPosts((ps) =>
        ps.map((p) => (p.id === post.id ? { ...p, votes: post.votes } : p))
      );
      setVoted((v) =>
        hasVoted ? [...v, post.id] : v.filter((x) => x !== post.id)
      );
      setError((await r.json()).error ?? "could not record the vote");
      return;
    }

    const data = await r.json();
    // the server's recount is authoritative, so adopt it
    setPosts((ps) =>
      ps.map((p) => (p.id === post.id ? { ...p, votes: data.votes } : p))
    );
  }

  async function createPost() {
    if (activeBoard === null) return;
    setError(null);
    const r = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ board_id: activeBoard, ...newPost }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the post");
      return;
    }
    setNewPost({ title: "", body: "", author: "" });
    setShowNew(false);
    await loadPosts(activeBoard);
    await loadBoards();
  }

  async function deleteBoard(id: number) {
    if (!confirm("Delete this board and every post on it?")) return;
    const r = await fetch(`/api/boards/${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not delete the board");
      return;
    }
    const list = await loadBoards();
    if (activeBoard === id) {
      setActiveBoard(list.length ? list[0].id : null);
      setDetail(null);
    }
  }

  async function openPost(id: number) {
    const r = await fetch(`/api/posts/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
    setCommentDraft("");
  }

  async function addComment() {
    if (!detail || !commentDraft.trim()) return;
    const r = await fetch(`/api/posts/${detail.post.id}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: commentDraft.trim() }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add the comment");
      return;
    }
    setCommentDraft("");
    await openPost(detail.post.id);
    await loadPosts(activeBoard);
  }

  async function setStatus(postId: number, status: Status) {
    const r = await fetch(`/api/posts/${postId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not change the status");
      return;
    }
    await loadPosts(activeBoard);
    if (detail?.post.id === postId) await openPost(postId);
  }

  const counts = useMemo(() => {
    const map = new Map<Status, number>();
    for (const s of STATUSES) map.set(s, 0);
    for (const p of posts) map.set(p.status, (map.get(p.status) ?? 0) + 1);
    return map;
  }, [posts]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Canny Lite
        </span>
        {detail ? (
          <button
            data-testid="back"
            onClick={() => setDetail(null)}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft size={11} /> all posts
          </button>
        ) : null}
        <span data-testid="post-count" className="ml-auto text-[10px] text-slate-500">
          {posts.length} post{posts.length === 1 ? "" : "s"}
        </span>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            Boards
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {boards.map((b) => (
              <li key={b.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`board-${b.id}`}
                  onClick={() => {
                    setActiveBoard(b.id);
                    setDetail(null);
                  }}
                  className={`min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-[11px] ${
                    activeBoard === b.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <LayoutList size={9} className="mr-1 inline" />
                  {b.name}
                  <span className="ml-1 text-[9px] text-slate-600">
                    {b.post_count}
                  </span>
                </button>
                <button
                  aria-label="Delete board"
                  data-testid={`delete-board-${b.id}`}
                  onClick={() => deleteBoard(b.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={9} />
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {detail ? (
            <div className="mx-auto max-w-2xl">
              <div className="mb-2 flex items-start gap-2">
                <button
                  data-testid="detail-vote"
                  onClick={() => toggleVote(detail.post)}
                  className={`flex w-12 shrink-0 flex-col items-center rounded border px-1 py-1 ${
                    voted.includes(detail.post.id)
                      ? "border-[#4f9dff] bg-[#1e3a5f] text-white"
                      : "border-line text-slate-400 hover:border-slate-500"
                  }`}
                >
                  <ChevronUp size={14} />
                  <span data-testid="detail-votes" className="text-sm font-semibold">
                    {detail.post.votes}
                  </span>
                </button>

                <div className="min-w-0 flex-1">
                  <h2
                    data-testid="detail-title"
                    className="text-lg font-semibold text-white"
                  >
                    {detail.post.title}
                  </h2>
                  <div className="flex items-center gap-2 text-[10px] text-slate-500">
                    <span
                      data-testid="detail-status"
                      className={`rounded px-1.5 py-0.5 ${STATUS_STYLE[detail.post.status]}`}
                    >
                      {STATUS_LABEL[detail.post.status]}
                    </span>
                    <span>{detail.post.board_name}</span>
                    {detail.post.author ? <span>by {detail.post.author}</span> : null}
                    <span>{detail.post.created_at.slice(0, 16)}</span>
                  </div>
                </div>
              </div>

              {detail.post.body ? (
                <p className="mb-3 whitespace-pre-wrap text-sm text-slate-300">
                  {detail.post.body}
                </p>
              ) : null}

              <div className="mb-3 flex items-center gap-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-600">
                  status
                </span>
                {STATUSES.map((s) => (
                  <button
                    key={s}
                    data-testid={`set-status-${s}`}
                    onClick={() => setStatus(detail.post.id, s)}
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      detail.post.status === s
                        ? STATUS_STYLE[s]
                        : "text-slate-600 hover:text-slate-300"
                    }`}
                  >
                    {STATUS_LABEL[s]}
                  </button>
                ))}
              </div>

              <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                <MessageSquare size={9} /> {detail.comments.length} comments
              </h3>
              <ul data-testid="comments" className="mb-2 space-y-1">
                {detail.comments.map((c) => (
                  <li
                    key={c.id}
                    className="rounded border border-line bg-panel px-2 py-1 text-[11px] text-slate-300"
                  >
                    <div className="text-[9px] text-slate-600">
                      {c.author} · {c.created_at.slice(0, 16)}
                    </div>
                    {c.body}
                  </li>
                ))}
                {detail.comments.length === 0 ? (
                  <li className="text-[10px] text-slate-600">No comments yet.</li>
                ) : null}
              </ul>

              <div className="flex gap-1">
                <input
                  data-testid="comment-input"
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addComment();
                  }}
                  placeholder="Add a comment"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="comment-submit"
                  onClick={addComment}
                  className="rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
                >
                  Post
                </button>
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl">
              <div className="mb-2 flex flex-wrap items-center gap-1">
                <button
                  data-testid="filter-all"
                  onClick={() => setStatusFilter("all")}
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    statusFilter === "all"
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  All
                </button>
                {STATUSES.map((s) => (
                  <button
                    key={s}
                    data-testid={`filter-${s}`}
                    onClick={() => setStatusFilter(s)}
                    className={`rounded px-2 py-0.5 text-[11px] ${
                      statusFilter === s
                        ? STATUS_STYLE[s]
                        : "text-slate-500 hover:text-slate-300"
                    }`}
                  >
                    {STATUS_LABEL[s]}
                    <span className="ml-1 text-[9px] text-slate-600">
                      {counts.get(s) ?? 0}
                    </span>
                  </button>
                ))}

                <select
                  data-testid="sort"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as "top" | "new")}
                  className="ml-auto rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-300"
                >
                  <option value="top">top voted</option>
                  <option value="new">newest</option>
                </select>

                <button
                  data-testid="new-post"
                  onClick={() => setShowNew((v) => !v)}
                  className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
                >
                  <Plus size={10} /> New post
                </button>
              </div>

              {showNew ? (
                <div className="mb-2 rounded border border-line bg-panel p-2">
                  <input
                    data-testid="new-title"
                    value={newPost.title}
                    onChange={(e) => setNewPost({ ...newPost, title: e.target.value })}
                    placeholder="What would you like to see?"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                  />
                  <textarea
                    data-testid="new-body"
                    value={newPost.body}
                    onChange={(e) => setNewPost({ ...newPost, body: e.target.value })}
                    placeholder="More detail (optional)"
                    rows={2}
                    className="mb-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                  />
                  <input
                    data-testid="new-author"
                    value={newPost.author}
                    onChange={(e) => setNewPost({ ...newPost, author: e.target.value })}
                    placeholder="Your name (optional)"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                  />
                  <button
                    data-testid="submit-post"
                    onClick={createPost}
                    className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
                  >
                    Submit
                  </button>
                </div>
              ) : null}

              <ul data-testid="post-list" className="space-y-1">
                {posts.map((p) => (
                  <li
                    key={p.id}
                    data-testid={`post-${p.id}`}
                    className="flex items-start gap-2 rounded border border-line bg-panel px-2 py-1.5"
                  >
                    <button
                      data-testid={`vote-${p.id}`}
                      onClick={() => toggleVote(p)}
                      className={`flex w-10 shrink-0 flex-col items-center rounded border px-1 py-0.5 ${
                        voted.includes(p.id)
                          ? "border-[#4f9dff] bg-[#1e3a5f] text-white"
                          : "border-line text-slate-400 hover:border-slate-500"
                      }`}
                    >
                      {voted.includes(p.id) ? (
                        <Check size={12} />
                      ) : (
                        <ChevronUp size={12} />
                      )}
                      <span
                        data-testid={`votes-${p.id}`}
                        className="text-[11px] font-semibold"
                      >
                        {p.votes}
                      </span>
                    </button>

                    <button
                      data-testid={`open-post-${p.id}`}
                      onClick={() => openPost(p.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-sm text-slate-100">{p.title}</div>
                      <div className="flex items-center gap-2 text-[10px] text-slate-600">
                        <span
                          className={`rounded px-1 ${STATUS_STYLE[p.status]}`}
                        >
                          {STATUS_LABEL[p.status]}
                        </span>
                        <span>
                          <MessageSquare size={8} className="mr-0.5 inline" />
                          {p.comment_count}
                        </span>
                        {p.author ? <span>by {p.author}</span> : null}
                      </div>
                    </button>
                  </li>
                ))}
                {posts.length === 0 ? (
                  <li className="py-8 text-center text-[11px] text-slate-600">
                    No posts in this view yet.
                  </li>
                ) : null}
              </ul>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
