"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Megaphone,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Code2,
  AlertTriangle,
  Rocket,
  Wrench,
  Sparkles,
  Mail,
  Copy,
  Check,
} from "lucide-react";

interface FeedSummary {
  id: number;
  name: string;
  slug: string;
  description: string;
  accent: string;
  published_count: number;
  draft_count: number;
}

interface Block {
  type: "heading" | "bullet" | "paragraph";
  text: string;
}

interface Entry {
  id: number;
  feed_id: number;
  title: string;
  body: string;
  status: string;
  kind: string;
  published_at: string | null;
  updated_at: string;
  blocks: Block[];
  reactions: { emoji: string; count: number }[];
}

interface FeedDetail {
  feed: FeedSummary;
  entries: Entry[];
  subscriber_count: number;
  embed: { script: string; snippet: string };
}

const KIND_STYLE: Record<string, { bg: string; text: string; icon: typeof Rocket }> = {
  major: { bg: "bg-violet-950", text: "text-violet-300", icon: Rocket },
  minor: { bg: "bg-blue-950", text: "text-blue-300", icon: Sparkles },
  patch: { bg: "bg-emerald-950", text: "text-emerald-300", icon: Check },
  fix: { bg: "bg-amber-950", text: "text-amber-300", icon: Wrench },
};

export default function Client() {
  const [feeds, setFeeds] = useState<FeedSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [detail, setDetail] = useState<FeedDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [showNewFeed, setShowNewFeed] = useState(false);
  const [newFeed, setNewFeed] = useState({ name: "", description: "" });

  const [draft, setDraft] = useState({
    title: "",
    body: "",
    kind: "minor",
    status: "draft",
  });
  const [showCompose, setShowCompose] = useState(false);

  const [signupEmail, setSignupEmail] = useState("");
  const [signupMessage, setSignupMessage] = useState<string | null>(null);

  const loadFeeds = useCallback(async () => {
    const r = await fetch("/api/feeds", { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    setFeeds(d.feeds ?? []);
    return d.feeds as FeedSummary[];
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/feeds?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const d: FeedDetail = await r.json();
    setDetail(d);
  }, []);

  useEffect(() => {
    loadFeeds().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("feed");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      const match = list.find((f) => f.id === parsed);
      setActiveId(match ? match.id : list[0].id);
    });
  }, [loadFeeds]);

  useEffect(() => {
    if (activeId === null) return;
    loadDetail(activeId);
    const url = new URL(window.location.href);
    url.searchParams.set("feed", String(activeId));
    window.history.replaceState(null, "", url.toString());
  }, [activeId, loadDetail]);

  async function createFeed() {
    setError(null);
    const r = await fetch("/api/feeds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newFeed),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not create the changelog");
      return;
    }
    setNewFeed({ name: "", description: "" });
    setShowNewFeed(false);
    await loadFeeds();
    setActiveId(d.feed.id);
  }

  async function createEntry() {
    if (activeId === null) return;
    setError(null);

    const r = await fetch("/api/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        feed_id: activeId,
        title: draft.title,
        body: draft.body,
        kind: draft.kind,
        status: draft.status,
      }),
    });

    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not save the entry");
      return;
    }

    setDraft({ title: "", body: "", kind: "minor", status: "draft" });
    setShowCompose(false);
    await loadDetail(activeId);
    await loadFeeds();
  }

  async function togglePublished(entry: Entry) {
    if (activeId === null) return;
    await fetch("/api/entries", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: entry.id,
        status: entry.status === "published" ? "draft" : "published",
      }),
    });
    await loadDetail(activeId);
    await loadFeeds();
  }

  async function deleteEntry(id: number) {
    if (activeId === null) return;
    if (!confirm("Delete this entry?")) return;
    await fetch(`/api/entries?id=${id}`, { method: "DELETE" });
    await loadDetail(activeId);
    await loadFeeds();
  }

  async function removeFeed(id: number) {
    if (!confirm("Delete this changelog and all its entries?")) return;
    await fetch(`/api/feeds?id=${id}`, { method: "DELETE" });
    const list = await loadFeeds();
    setActiveId(list.length ? list[0].id : null);
    if (!list.length) setDetail(null);
  }

  async function subscribe() {
    if (activeId === null) return;
    setSignupMessage(null);
    const r = await fetch("/api/engage", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feed_id: activeId, email: signupEmail }),
    });
    const d = await r.json();
    if (!r.ok) {
      setSignupMessage(d.error ?? "could not subscribe");
      return;
    }
    setSignupEmail("");
    setSignupMessage("Subscribed.");
    await loadDetail(activeId);
  }

  async function copySnippet() {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.embed.snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("the browser refused clipboard access; select the snippet and copy it");
    }
  }

  const published = useMemo(
    () => (detail?.entries ?? []).filter((e) => e.status === "published"),
    [detail]
  );
  const drafts = useMemo(
    () => (detail?.entries ?? []).filter((e) => e.status !== "published"),
    [detail]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Megaphone size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Changelog Lite
        </span>

        {detail ? (
          <span className="ml-2 text-[11px] text-slate-400">{detail.feed.name}</span>
        ) : null}

        <span data-testid="counts" className="ml-auto text-[10px] text-slate-500">
          {published.length} published · {drafts.length} draft
          {detail ? ` · ${detail.subscriber_count} subscribers` : ""}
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
        <aside className="flex w-48 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Changelogs
          </h3>
          <ul
            data-testid="feed-list"
            className="mb-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {feeds.map((f) => (
              <li key={f.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`feed-${f.id}`}
                  onClick={() => setActiveId(f.id)}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === f.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{f.name}</span>
                  <span className="text-[9px] text-slate-600">
                    {f.published_count} live · {f.draft_count} draft
                  </span>
                </button>
                <button
                  aria-label="Delete changelog"
                  data-testid={`delete-feed-${f.id}`}
                  onClick={() => removeFeed(f.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {feeds.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">
                None yet.
              </li>
            ) : null}
          </ul>

          {showNewFeed ? (
            <div className="mb-2 shrink-0 space-y-1">
              <input
                data-testid="new-feed-name"
                value={newFeed.name}
                onChange={(e) => setNewFeed({ ...newFeed, name: e.target.value })}
                placeholder="Product updates"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-feed-description"
                value={newFeed.description}
                onChange={(e) =>
                  setNewFeed({ ...newFeed, description: e.target.value })
                }
                placeholder="Optional description"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="create-feed"
                onClick={createFeed}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-feed-toggle"
              onClick={() => setShowNewFeed(true)}
              className="shrink-0 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              + New changelog
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {!detail ? (
            <div className="mt-16 text-center text-slate-600">
              <Megaphone size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Create a changelog to get started.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">
                  {detail.feed.name}
                </h2>
                <span className="text-[10px] text-slate-600">
                  /api/public/{detail.feed.slug}
                </span>
                <button
                  data-testid="compose-toggle"
                  onClick={() => setShowCompose((v) => !v)}
                  className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
                >
                  <Plus size={10} /> New entry
                </button>
              </div>

              {showCompose ? (
                <div className="mb-3 rounded border border-line bg-panel p-2">
                  <div className="mb-1 flex gap-1">
                    <input
                      data-testid="entry-title"
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      placeholder="What shipped?"
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                    />
                    <select
                      data-testid="entry-kind"
                      value={draft.kind}
                      onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                      className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-300"
                    >
                      <option value="major">major</option>
                      <option value="minor">minor</option>
                      <option value="patch">patch</option>
                      <option value="fix">fix</option>
                    </select>
                  </div>

                  <textarea
                    data-testid="entry-body"
                    value={draft.body}
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                    placeholder={"## Highlights\n- First thing\n- Second thing"}
                    rows={6}
                    className="mb-1 w-full resize-vertical rounded border border-line bg-[#0e1219] px-2 py-1 font-mono text-[11px] leading-4 text-slate-300 placeholder:text-slate-600"
                  />

                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1 text-[10px] text-slate-400">
                      <input
                        type="checkbox"
                        data-testid="entry-publish"
                        checked={draft.status === "published"}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            status: e.target.checked ? "published" : "draft",
                          })
                        }
                        className="accent-[#4f9dff]"
                      />
                      publish now
                    </label>
                    <button
                      data-testid="save-entry"
                      onClick={createEntry}
                      className="ml-auto rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                    >
                      Save entry
                    </button>
                  </div>
                </div>
              ) : null}

              {drafts.length > 0 ? (
                <section className="mb-3">
                  <h3 className="mb-1 text-[10px] uppercase tracking-wider text-amber-600">
                    Drafts — not public
                  </h3>
                  <ul data-testid="draft-list" className="space-y-1">
                    {drafts.map((entry) => (
                      <li
                        key={entry.id}
                        data-testid={`draft-${entry.id}`}
                        className="flex items-center gap-2 rounded border border-amber-900/40 bg-amber-950/20 px-2 py-1"
                      >
                        <span className="min-w-0 flex-1 truncate text-[11px] text-amber-200">
                          {entry.title}
                        </span>
                        <button
                          data-testid={`publish-${entry.id}`}
                          onClick={() => togglePublished(entry)}
                          className="flex items-center gap-1 rounded bg-[#1e2635] px-1.5 py-0.5 text-[10px] text-slate-300"
                        >
                          <Eye size={8} /> publish
                        </button>
                        <button
                          aria-label="Delete entry"
                          data-testid={`delete-entry-${entry.id}`}
                          onClick={() => deleteEntry(entry.id)}
                          className="text-slate-600 hover:text-red-400"
                        >
                          <Trash2 size={9} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section>
                <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                  Published
                </h3>
                <ul data-testid="entry-list" className="space-y-2">
                  {published.map((entry) => {
                    const style = KIND_STYLE[entry.kind] ?? KIND_STYLE.minor;
                    const Icon = style.icon;
                    return (
                      <li
                        key={entry.id}
                        data-testid={`entry-${entry.id}`}
                        className="group rounded border border-line bg-panel p-3"
                      >
                        <div className="mb-1 flex items-center gap-2">
                          <span
                            data-testid={`kind-${entry.id}`}
                            className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] uppercase tracking-wide ${style.bg} ${style.text}`}
                          >
                            <Icon size={8} /> {entry.kind}
                          </span>
                          <span className="text-[9px] text-slate-600">
                            {entry.published_at
                              ? entry.published_at.slice(0, 10)
                              : "no date"}
                          </span>
                          <button
                            data-testid={`unpublish-${entry.id}`}
                            onClick={() => togglePublished(entry)}
                            className="ml-auto flex items-center gap-1 text-[9px] text-slate-600 hover:text-slate-300"
                          >
                            <EyeOff size={8} /> unpublish
                          </button>
                          <button
                            aria-label="Delete entry"
                            data-testid={`delete-published-${entry.id}`}
                            onClick={() => deleteEntry(entry.id)}
                            className="text-slate-600 hover:text-red-400"
                          >
                            <Trash2 size={9} />
                          </button>
                        </div>

                        <h4 className="mb-1 text-[13px] font-semibold text-slate-100">
                          {entry.title}
                        </h4>

                        <div data-testid={`blocks-${entry.id}`}>
                          {entry.blocks.map((block, index) => {
                            if (block.type === "heading") {
                              return (
                                <h5
                                  key={index}
                                  className="mt-1.5 mb-0.5 text-[11px] font-medium text-slate-300"
                                >
                                  {block.text}
                                </h5>
                              );
                            }
                            if (block.type === "bullet") {
                              return (
                                <li
                                  key={index}
                                  className="ml-4 list-disc text-[11px] leading-5 text-slate-400"
                                >
                                  {block.text}
                                </li>
                              );
                            }
                            return (
                              <p
                                key={index}
                                className="my-1 text-[11px] leading-5 text-slate-400"
                              >
                                {block.text}
                              </p>
                            );
                          })}
                        </div>

                        {entry.reactions.length > 0 ? (
                          <div className="mt-1 flex gap-1">
                            {entry.reactions.map((reaction) => (
                              <span
                                key={reaction.emoji}
                                className="rounded bg-[#1e2635] px-1.5 py-0.5 text-[10px] text-slate-400"
                              >
                                {reaction.emoji} {reaction.count}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                  {published.length === 0 ? (
                    <li className="py-6 text-center text-[11px] text-slate-600">
                      Nothing published yet.
                    </li>
                  ) : null}
                </ul>
              </section>

              <section className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Code2 size={8} /> Embed
                  </h3>
                  <pre
                    data-testid="embed-snippet"
                    className="mb-1 overflow-x-auto rounded bg-[#0b0e13] p-2 font-mono text-[9px] leading-4 text-slate-400"
                  >
                    {detail.embed.snippet}
                  </pre>
                  <button
                    data-testid="copy-snippet"
                    onClick={copySnippet}
                    className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                  >
                    {copied ? <Check size={8} /> : <Copy size={8} />}
                    {copied ? "copied" : "copy"}
                  </button>
                  <p className="mt-1 text-[9px] leading-3 text-slate-700">
                    The widget fetches the public JSON and renders it as text. Drafts are
                    never included.
                  </p>
                </div>

                <div className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Mail size={8} /> Subscribe
                  </h3>
                  <input
                    data-testid="signup-email"
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
                  />
                  <button
                    data-testid="signup-submit"
                    onClick={subscribe}
                    className="rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                  >
                    Notify me
                  </button>
                  {signupMessage ? (
                    <p data-testid="signup-message" className="mt-1 text-[9px] text-slate-500">
                      {signupMessage}
                    </p>
                  ) : null}
                  <p className="mt-1 text-[9px] text-slate-600">
                    {detail.subscriber_count} subscriber
                    {detail.subscriber_count === 1 ? "" : "s"}
                  </p>
                </div>
              </section>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
