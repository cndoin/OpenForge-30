"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Plus,
  Trash2,
  Users,
  AlertTriangle,
  Check,
  Lock,
  Unlock,
  Vote,
  ClipboardList,
} from "lucide-react";

interface PollSummary {
  id: number;
  slug: string;
  question: string;
  closed: number;
  ballot_count: number;
  option_count: number;
}

interface Tally {
  option_id: number;
  label: string;
  votes: number;
  percent: number;
}

interface PollDetail {
  poll: {
    id: number;
    slug: string;
    question: string;
    description: string;
    multi: number;
    closed: number;
    created_at: string;
  };
  options: { id: number; label: string; position: number }[];
  result: {
    options: Tally[];
    ballots: number;
    total_votes: number;
    has_votes: boolean;
  };
}

const COLORS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#10b981",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
];

/** A stable per-browser voter id. Not authentication -- see the note in the UI. */
function voterId(): string {
  const key = "openforge-poll-voter";
  let id = typeof window === "undefined" ? "" : window.localStorage.getItem(key);
  if (!id) {
    id =
      "v-" +
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36).slice(-4);
    if (typeof window !== "undefined") window.localStorage.setItem(key, id);
  }
  return id;
}

export default function Client() {
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [slug, setSlug] = useState<string | null>(null);
  const [detail, setDetail] = useState<PollDetail | null>(null);

  const [choice, setChoice] = useState<number[]>([]);
  const [voted, setVoted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState({
    question: "",
    description: "",
    multi: false,
    options: ["", ""],
  });

  const loadPolls = useCallback(async () => {
    const r = await fetch("/api/polls", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setPolls(data.polls ?? []);
    return data.polls as PollSummary[];
  }, []);

  const loadPoll = useCallback(async (target: string) => {
    const r = await fetch(`/api/polls?slug=${encodeURIComponent(target)}`, {
      cache: "no-store",
    });
    if (!r.ok) return;
    const data: PollDetail = await r.json();
    setDetail(data);
  }, []);

  useEffect(() => {
    loadPolls().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("poll");
      const match = list.find((p) => p.slug === fromUrl);
      setSlug(match ? match.slug : list[0].slug);
    });
  }, [loadPolls]);

  useEffect(() => {
    if (!slug) return;
    loadPoll(slug);
    setChoice([]);
    setVoted(false);

    // Remember locally that this browser voted. This is a convenience, NOT the
    // integrity check -- the server's UNIQUE index is. Local storage can be cleared,
    // and that is fine: the server still refuses the second ballot.
    const key = `openforge-poll-voted-${slug}`;
    setVoted(window.localStorage.getItem(key) === "1");

    const url = new URL(window.location.href);
    url.searchParams.set("poll", slug);
    window.history.replaceState(null, "", url.toString());
  }, [slug, loadPoll]);

  async function submitVote() {
    if (!detail || !slug) return;
    setError(null);

    const r = await fetch("/api/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        voter: voterId(),
        option_ids: choice,
      }),
    });

    const data = await r.json();

    if (!r.ok) {
      if (data.duplicate) {
        // Not an error the voter should be alarmed by; the result is already shown.
        setVoted(true);
        window.localStorage.setItem(`openforge-poll-voted-${slug}`, "1");
        await loadPoll(slug);
        return;
      }
      setError(data.error ?? "could not record the vote");
      return;
    }

    setVoted(true);
    window.localStorage.setItem(`openforge-poll-voted-${slug}`, "1");
    await loadPoll(slug);
    await loadPolls();
  }

  async function createPoll() {
    setError(null);
    const options = draft.options.map((o) => o.trim()).filter(Boolean);

    const r = await fetch("/api/polls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: draft.question,
        description: draft.description,
        options,
        multi: draft.multi,
      }),
    });

    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the poll");
      return;
    }

    setDraft({ question: "", description: "", multi: false, options: ["", ""] });
    setShowCreate(false);
    await loadPolls();
    setSlug(data.poll.slug);
  }

  async function toggleClosed() {
    if (!detail || !slug) return;
    await fetch("/api/polls", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, closed: !detail.poll.closed }),
    });
    await loadPoll(slug);
    await loadPolls();
  }

  async function removePoll(target: string) {
    if (!confirm("Delete this poll and its votes?")) return;
    await fetch(`/api/polls?slug=${encodeURIComponent(target)}`, {
      method: "DELETE",
    });
    const list = await loadPolls();
    setSlug(list.length ? list[0].slug : null);
    if (!list.length) setDetail(null);
  }

  function toggleChoice(optionId: number) {
    if (!detail) return;
    if (detail.poll.multi === 1) {
      setChoice((prev) =>
        prev.includes(optionId)
          ? prev.filter((x) => x !== optionId)
          : [...prev, optionId]
      );
    } else {
      setChoice([optionId]);
    }
  }

  const leading = useMemo(() => {
    if (!detail || !detail.result.has_votes) return null;
    const max = Math.max(...detail.result.options.map((o) => o.votes));
    if (max === 0) return null;
    const top = detail.result.options.filter((o) => o.votes === max);
    // A tie is a real outcome and must not be presented as a winner.
    return top.length === 1 ? top[0] : null;
  }, [detail]);

  const isTie = useMemo(() => {
    if (!detail || !detail.result.has_votes) return false;
    const max = Math.max(...detail.result.options.map((o) => o.votes));
    if (max === 0) return false;
    return detail.result.options.filter((o) => o.votes === max).length > 1;
  }, [detail]);

  const showResults = voted || (detail?.poll.closed === 1);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <BarChart3 size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Strawpoll Lite
        </span>

        <span data-testid="poll-count" className="ml-2 text-[10px] text-slate-600">
          {polls.length} poll{polls.length === 1 ? "" : "s"}
        </span>

        <button
          data-testid="create-toggle"
          onClick={() => setShowCreate((v) => !v)}
          className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
        >
          <Plus size={10} /> New poll
        </button>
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
        <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Polls
          </h3>
          <ul
            data-testid="poll-list"
            className="min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {polls.map((p) => (
              <li key={p.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`poll-${p.slug}`}
                  onClick={() => setSlug(p.slug)}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    slug === p.slug
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{p.question}</span>
                  <span className="flex items-center gap-1 text-[9px] text-slate-600">
                    {p.closed ? <Lock size={7} /> : null}
                    {p.ballot_count} vote{p.ballot_count === 1 ? "" : "s"}
                  </span>
                </button>
                <button
                  aria-label="Delete poll"
                  data-testid={`delete-poll-${p.slug}`}
                  onClick={() => removePoll(p.slug)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {polls.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">
                No polls yet.
              </li>
            ) : null}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto max-w-xl">
            {showCreate ? (
              <div className="mb-4 rounded border border-line bg-panel p-3">
                <input
                  data-testid="new-question"
                  value={draft.question}
                  onChange={(e) => setDraft({ ...draft, question: e.target.value })}
                  placeholder="What should we build next?"
                  className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 placeholder:text-slate-600"
                />
                <textarea
                  data-testid="new-description"
                  value={draft.description}
                  onChange={(e) =>
                    setDraft({ ...draft, description: e.target.value })
                  }
                  placeholder="Optional context"
                  rows={2}
                  className="mb-2 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-300 placeholder:text-slate-600"
                />

                {draft.options.map((option, index) => (
                  <div key={index} className="mb-1 flex gap-1">
                    <input
                      data-testid={`new-option-${index}`}
                      value={option}
                      onChange={(e) => {
                        const next = [...draft.options];
                        next[index] = e.target.value;
                        setDraft({ ...draft, options: next });
                      }}
                      placeholder={`Option ${index + 1}`}
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                    />
                    {draft.options.length > 2 ? (
                      <button
                        aria-label="Remove option"
                        data-testid={`remove-option-${index}`}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            options: draft.options.filter((_, i) => i !== index),
                          })
                        }
                        className="text-slate-600 hover:text-red-400"
                      >
                        <Trash2 size={10} />
                      </button>
                    ) : null}
                  </div>
                ))}

                <button
                  data-testid="add-option"
                  onClick={() =>
                    setDraft({ ...draft, options: [...draft.options, ""] })
                  }
                  className="mb-2 text-[10px] text-slate-500 hover:text-slate-300"
                >
                  + another option
                </button>

                <label className="mb-2 flex items-center gap-1 text-[10px] text-slate-400">
                  <input
                    type="checkbox"
                    data-testid="new-multi"
                    checked={draft.multi}
                    onChange={(e) => setDraft({ ...draft, multi: e.target.checked })}
                    className="accent-[#4f9dff]"
                  />
                  allow multiple choices
                </label>

                <button
                  data-testid="create-poll"
                  onClick={createPoll}
                  className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                >
                  Create poll
                </button>
              </div>
            ) : null}

            {!detail ? (
              <div className="mt-16 text-center text-slate-600">
                <ClipboardList size={28} className="mx-auto mb-2 opacity-40" />
                <p className="text-xs">Create a poll to get started.</p>
              </div>
            ) : (
              <>
                <div className="mb-1 flex items-start gap-2">
                  <h2
                    data-testid="poll-question"
                    className="text-lg font-semibold text-white"
                  >
                    {detail.poll.question}
                  </h2>
                  <button
                    data-testid="toggle-closed"
                    onClick={toggleClosed}
                    className="ml-auto flex shrink-0 items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
                  >
                    {detail.poll.closed ? <Unlock size={9} /> : <Lock size={9} />}
                    {detail.poll.closed ? "reopen" : "close"}
                  </button>
                </div>

                {detail.poll.description ? (
                  <p className="mb-2 text-[11px] text-slate-500">
                    {detail.poll.description}
                  </p>
                ) : null}

                <div
                  data-testid="poll-meta"
                  className="mb-3 flex items-center gap-3 text-[10px] text-slate-600"
                >
                  <span className="flex items-center gap-1">
                    <Users size={9} />
                    <span data-testid="ballot-count">{detail.result.ballots}</span>{" "}
                    voter{detail.result.ballots === 1 ? "" : "s"}
                  </span>
                  {detail.poll.multi === 1 ? (
                    <span data-testid="total-votes">
                      {detail.result.total_votes} total selections
                    </span>
                  ) : null}
                  {detail.poll.multi === 1 ? (
                    <span className="rounded bg-[#1e2635] px-1 text-[9px]">
                      multiple choice
                    </span>
                  ) : null}
                </div>

                {!detail.result.has_votes ? (
                  <p
                    data-testid="no-results"
                    className="mb-3 rounded border border-line bg-panel px-3 py-2 text-[11px] text-slate-500"
                  >
                    No votes yet, so there is no result to show.
                  </p>
                ) : null}

                <ul data-testid="options" className="space-y-1">
                  {detail.result.options.map((option, index) => {
                    const selected = choice.includes(option.option_id);
                    return (
                      <li key={option.option_id}>
                        <button
                          data-testid={`option-${option.option_id}`}
                          onClick={() => toggleChoice(option.option_id)}
                          disabled={showResults || detail.poll.closed === 1}
                          className={`w-full rounded border px-2 py-1.5 text-left disabled:cursor-default ${
                            selected
                              ? "border-[#4f9dff] bg-[#16202e]"
                              : "border-line bg-panel"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-3 w-3 shrink-0 items-center justify-center rounded-sm border ${
                                selected
                                  ? "border-[#4f9dff] bg-[#4f9dff]"
                                  : "border-slate-600"
                              }`}
                            >
                              {selected ? (
                                <Check size={8} className="text-white" />
                              ) : null}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-200">
                              {option.label}
                            </span>

                            {showResults ? (
                              <>
                                <span
                                  data-testid={`percent-${option.option_id}`}
                                  className="shrink-0 text-[11px] tabular-nums text-slate-300"
                                >
                                  {option.percent}%
                                </span>
                                <span className="w-10 shrink-0 text-right text-[10px] tabular-nums text-slate-600">
                                  {option.votes}
                                </span>
                              </>
                            ) : null}
                          </div>

                          {showResults ? (
                            <div className="mt-1 h-1.5 rounded bg-[#1e2635]">
                              <div
                                className="h-1.5 rounded transition-all"
                                style={{
                                  width: `${option.percent}%`,
                                  background: COLORS[index % COLORS.length],
                                }}
                              />
                            </div>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {detail.result.has_votes ? (
                  <p
                    data-testid="percent-sum"
                    className="mt-2 text-[9px] text-slate-600"
                  >
                    percentages total{" "}
                    {detail.result.options.reduce((n, o) => n + o.percent, 0).toFixed(1)}%
                  </p>
                ) : null}

                {isTie ? (
                  <p
                    data-testid="tie-notice"
                    className="mt-2 rounded border border-amber-900/50 bg-amber-950/30 px-2 py-1 text-[10px] text-amber-300"
                  >
                    Tied: no single option is ahead.
                  </p>
                ) : leading ? (
                  <p
                    data-testid="leader"
                    className="mt-2 text-[10px] text-slate-500"
                  >
                    Leading: <span className="text-slate-300">{leading.label}</span>
                  </p>
                ) : null}

                {!showResults ? (
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      data-testid="submit-vote"
                      onClick={submitVote}
                      disabled={choice.length === 0}
                      className="flex items-center gap-1 rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white disabled:opacity-40"
                    >
                      <Vote size={10} /> Vote
                    </button>
                    <span className="text-[10px] text-slate-600">
                      {detail.poll.multi === 1
                        ? "choose any number"
                        : "choose one"}
                    </span>
                  </div>
                ) : (
                  <p
                    data-testid="already-voted"
                    className="mt-3 text-[10px] text-slate-500"
                  >
                    {detail.poll.closed === 1
                      ? "This poll is closed. Results are final."
                      : "Your vote is recorded. Thank you."}
                  </p>
                )}

                <p className="mt-4 text-[9px] leading-4 text-slate-700">
                  One ballot per browser is enforced by a unique index on the server,
                  not by this page. Clearing site data would let a determined person
                  vote again; this is a poll, not an election.
                </p>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
