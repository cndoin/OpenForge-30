"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  Plus,
  Trash2,
  Star,
  Clock,
  Archive,
  Search,
  AlertTriangle,
  Check,
  Hash,
  FolderOpen,
  ExternalLink,
} from "lucide-react";

interface Collection {
  id: number;
  name: string;
  color: string;
  count: number;
}

interface BookmarkRow {
  id: number;
  collection_id: number | null;
  collection_name: string | null;
  collection_color: string | null;
  url: string;
  title: string;
  description: string;
  favicon: string;
  domain: string;
  starred: number;
  read_later: number;
  archived: number;
  created_at: string;
  tags: string[];
}

interface Counts {
  total: number;
  starred: number;
  read_later: number;
  archived: number;
}

export default function Client() {
  const [bookmarks, setBookmarks] = useState<BookmarkRow[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<{ name: string; n: number }[]>([]);
  const [counts, setCounts] = useState<Counts>({
    total: 0,
    starred: 0,
    read_later: 0,
    archived: 0,
  });

  const [collectionFilter, setCollectionFilter] = useState<number | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [view, setView] = useState<"all" | "starred" | "later" | "archived">("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState({
    url: "",
    title: "",
    tags: "",
    collection_id: "",
  });
  const [showAdd, setShowAdd] = useState(false);
  const [newCollection, setNewCollection] = useState("");
  const [showNewCollection, setShowNewCollection] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (collectionFilter !== null) params.set("collection_id", String(collectionFilter));
    if (tagFilter) params.set("tag", tagFilter);
    if (view === "starred") params.set("starred", "1");
    if (view === "later") params.set("read_later", "1");
    if (view === "archived") params.set("archived", "1");
    if (query.trim()) params.set("q", query.trim());

    const r = await fetch(`/api/bookmarks?${params}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setBookmarks(data.bookmarks ?? []);
    setCollections(data.collections ?? []);
    setTags(data.tags ?? []);
    setCounts(data.counts);
  }, [collectionFilter, tagFilter, view, query]);

  useEffect(() => {
    load();
  }, [load]);

  async function addBookmark() {
    setError(null);
    const r = await fetch("/api/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: draft.url,
        title: draft.title,
        tags: draft.tags,
        collection_id: draft.collection_id ? Number(draft.collection_id) : null,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      if (r.status === 409) {
        setError(
          `You already saved that link${data.existing_title ? ` as "${data.existing_title}"` : ""}.`
        );
      } else {
        setError(data.error ?? "could not save the link");
      }
      return;
    }

    setDraft({ url: "", title: "", tags: "", collection_id: "" });
    setShowAdd(false);
    await load();
  }

  async function toggle(id: number, field: "starred" | "read_later" | "archived", current: number) {
    await fetch("/api/bookmarks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, [field]: !current }),
    });
    await load();
  }

  async function remove(id: number) {
    if (!confirm("Delete this bookmark?")) return;
    await fetch(`/api/bookmarks?id=${id}`, { method: "DELETE" });
    await load();
  }

  async function createCollection() {
    if (!newCollection.trim()) return;
    setError(null);
    const r = await fetch("/api/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newCollection.trim() }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the collection");
      return;
    }
    setNewCollection("");
    setShowNewCollection(false);
    await load();
  }

  const activeCollections = useMemo(
    () => collections.filter((c) => c.count > 0 || collectionFilter === c.id),
    [collections, collectionFilter]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Bookmark size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Raindrop Lite
        </span>

        <div className="relative ml-2">
          <Search
            size={10}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            data-testid="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search bookmarks..."
            className="w-48 rounded border border-line bg-[#0e1219] py-1 pl-6 pr-2 text-[11px] text-slate-200 placeholder:text-slate-600"
          />
        </div>

        <span data-testid="bookmark-count" className="ml-auto text-[10px] text-slate-500">
          {bookmarks.length} shown · {counts.total} saved
        </span>

        <button
          data-testid="add-toggle"
          onClick={() => setShowAdd((v) => !v)}
          className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
        >
          <Plus size={10} /> Add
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
        <aside className="flex w-48 shrink-0 flex-col border-r border-line bg-panel p-2">
          <ul className="mb-2 shrink-0 space-y-0.5">
            {(
              [
                ["all", "All bookmarks", Bookmark, counts.total],
                ["starred", "Starred", Star, counts.starred],
                ["later", "Read later", Clock, counts.read_later],
                ["archived", "Archived", Archive, counts.archived],
              ] as const
            ).map(([key, label, Icon, n]) => (
              <li key={key}>
                <button
                  data-testid={`view-${key}`}
                  onClick={() => {
                    setView(key);
                    setCollectionFilter(null);
                    setTagFilter(null);
                  }}
                  className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] ${
                    view === key && collectionFilter === null && tagFilter === null
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <Icon size={10} /> {label}
                  <span className="ml-auto text-[9px] text-slate-600">{n}</span>
                </button>
              </li>
            ))}
          </ul>

          <h3 className="mb-1 flex shrink-0 items-center gap-1 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            <FolderOpen size={8} /> Collections
          </h3>
          <ul className="mb-2 max-h-32 space-y-0.5 overflow-y-auto">
            {activeCollections.map((c) => (
              <li key={c.id} className="group flex items-center gap-0.5">
                <span
                  className="ml-1 h-2 w-2 shrink-0 rounded-sm"
                  style={{ background: c.color }}
                />
                <button
                  data-testid={`collection-${c.id}`}
                  onClick={() => {
                    setCollectionFilter(c.id);
                    setTagFilter(null);
                    setView("all");
                  }}
                  className={`min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left text-[11px] ${
                    collectionFilter === c.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  {c.name}
                </button>
                <span className="text-[9px] text-slate-600">{c.count}</span>
                <button
                  aria-label="Delete collection"
                  data-testid={`delete-collection-${c.id}`}
                  onClick={async () => {
                    if (!confirm("Delete this collection? The bookmarks stay.")) return;
                    await fetch(`/api/collections?id=${c.id}`, { method: "DELETE" });
                    if (collectionFilter === c.id) setCollectionFilter(null);
                    await load();
                  }}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
          </ul>

          {showNewCollection ? (
            <div className="mb-2 shrink-0 flex gap-1">
              <input
                data-testid="collection-name"
                value={newCollection}
                onChange={(e) => setNewCollection(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") createCollection();
                }}
                placeholder="name"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200"
              />
              <button
                data-testid="create-collection"
                onClick={createCollection}
                className="rounded bg-[#2563eb] px-1.5 py-1 text-[10px] text-white"
              >
                +
              </button>
            </div>
          ) : (
            <button
              data-testid="new-collection-toggle"
              onClick={() => setShowNewCollection(true)}
              className="mb-2 shrink-0 rounded px-1 py-0.5 text-left text-[10px] text-slate-600 hover:text-slate-300"
            >
              + new collection
            </button>
          )}

          <h3 className="mb-1 flex shrink-0 items-center gap-1 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            <Hash size={8} /> Tags
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {tags.map((t) => (
              <li key={t.name}>
                <button
                  data-testid={`tag-${t.name}`}
                  onClick={() => {
                    setTagFilter(tagFilter === t.name ? null : t.name);
                    setCollectionFilter(null);
                    setView("all");
                  }}
                  className={`flex w-full items-center rounded px-1.5 py-0.5 text-[11px] ${
                    tagFilter === t.name
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{t.name}</span>
                  <span className="text-[9px] text-slate-600">{t.n}</span>
                </button>
              </li>
            ))}
            {tags.length === 0 ? (
              <li className="py-2 text-center text-[10px] text-slate-600">
                No tags yet.
              </li>
            ) : null}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          <div className="mx-auto max-w-3xl">
            {showAdd ? (
              <div className="mb-3 rounded border border-line bg-panel p-2">
                <input
                  data-testid="add-url"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addBookmark();
                  }}
                  placeholder="https://example.com/article"
                  className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <div className="mb-1 flex gap-1">
                  <input
                    data-testid="add-title"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    placeholder="Title (optional)"
                    className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <input
                    data-testid="add-tags"
                    value={draft.tags}
                    onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                    placeholder="tags, comma separated"
                    className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <select
                    data-testid="add-collection"
                    value={draft.collection_id}
                    onChange={(e) =>
                      setDraft({ ...draft, collection_id: e.target.value })
                    }
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  >
                    <option value="">no collection</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  data-testid="save-bookmark"
                  onClick={addBookmark}
                  className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
                >
                  Save
                </button>
              </div>
            ) : null}

            <ul data-testid="bookmark-list" className="space-y-1">
              {bookmarks.map((b) => (
                <li
                  key={b.id}
                  data-testid={`bookmark-${b.id}`}
                  className="group flex items-start gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <div className="mt-0.5 h-4 w-4 shrink-0 overflow-hidden rounded bg-[#1e2635]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={b.favicon}
                      alt=""
                      width={16}
                      height={16}
                      className="h-4 w-4 object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.visibility = "hidden";
                      }}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <a
                      href={b.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid={`open-${b.id}`}
                      className="block truncate text-[12px] text-slate-100 hover:underline"
                    >
                      {b.title}
                      <ExternalLink size={8} className="ml-1 inline opacity-40" />
                    </a>
                    <div className="truncate text-[9px] text-slate-600">{b.url}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {b.collection_name ? (
                        <span
                          className="rounded px-1 text-[9px]"
                          style={{
                            background: (b.collection_color ?? "#3b82f6") + "22",
                            color: b.collection_color ?? "#3b82f6",
                          }}
                        >
                          {b.collection_name}
                        </span>
                      ) : null}
                      {b.tags.map((t) => (
                        <button
                          key={t}
                          onClick={() => {
                            setTagFilter(t);
                            setCollectionFilter(null);
                            setView("all");
                          }}
                          className="rounded bg-[#1e2635] px-1 text-[9px] text-slate-400 hover:text-slate-200"
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    aria-label="Star"
                    data-testid={`star-${b.id}`}
                    onClick={() => toggle(b.id, "starred", b.starred)}
                    className={`shrink-0 ${
                      b.starred ? "text-amber-400" : "text-slate-600 hover:text-slate-300"
                    }`}
                  >
                    <Star size={11} className={b.starred ? "fill-amber-400" : ""} />
                  </button>
                  <button
                    aria-label="Read later"
                    data-testid={`later-${b.id}`}
                    onClick={() => toggle(b.id, "read_later", b.read_later)}
                    className={`shrink-0 ${
                      b.read_later ? "text-sky-400" : "text-slate-600 hover:text-slate-300"
                    }`}
                  >
                    <Clock size={11} />
                  </button>
                  <button
                    aria-label="Archive"
                    data-testid={`archive-${b.id}`}
                    onClick={() => toggle(b.id, "archived", b.archived)}
                    className={`shrink-0 ${
                      b.archived ? "text-violet-400" : "text-slate-600 hover:text-slate-300"
                    }`}
                  >
                    {b.archived ? <Check size={11} /> : <Archive size={11} />}
                  </button>
                  <button
                    aria-label="Delete"
                    data-testid={`delete-${b.id}`}
                    onClick={() => remove(b.id)}
                    className="shrink-0 text-slate-600 opacity-0 group-hover:opacity-100 hover:text-red-400"
                  >
                    <Trash2 size={10} />
                  </button>
                </li>
              ))}
              {bookmarks.length === 0 ? (
                <li className="py-10 text-center text-[11px] text-slate-600">
                  {counts.total === 0
                    ? "Save your first link."
                    : "Nothing matches this view."}
                </li>
              ) : null}
            </ul>
          </div>
        </main>
      </div>
    </div>
  );
}
