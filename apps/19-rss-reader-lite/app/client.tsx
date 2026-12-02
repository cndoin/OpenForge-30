"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Rss,
  Plus,
  Trash2,
  Star,
  RefreshCw,
  AlertTriangle,
  Check,
  Search,
  Inbox,
  Circle,
  ExternalLink,
} from "lucide-react";

interface Feed {
  id: number;
  url: string;
  title: string;
  site_url: string;
  last_error: string;
  item_count: number;
  unread_count: number;
}

interface Item {
  id: number;
  feed_id: number;
  feed_title: string;
  title: string;
  link: string;
  summary: string;
  published_at: string | null;
  read: number;
  starred: number;
}

export default function Client() {
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [counts, setCounts] = useState({ total: 0, unread: 0, starred: 0 });
  const [selected, setSelected] = useState<Item | null>(null);
  const [filter, setFilter] = useState<"all" | "unread" | "starred">("all");
  const [feedFilter, setFeedFilter] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadFeeds = useCallback(async () => {
    const r = await fetch("/api/feeds", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setFeeds(data.feeds ?? []);
    return data.feeds as Feed[];
  }, []);

  const loadItems = useCallback(async () => {
    const params = new URLSearchParams();
    if (feedFilter !== null) params.set("feed_id", String(feedFilter));
    if (filter === "unread") params.set("unread", "1");
    if (filter === "starred") params.set("starred", "1");
    if (query.trim()) params.set("q", query.trim());

    const r = await fetch(`/api/items?${params}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setItems(data.items ?? []);
    setCounts(data.counts);
  }, [filter, feedFilter, query]);

  useEffect(() => {
    loadFeeds();
  }, [loadFeeds]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  async function addFeed() {
    setError(null);
    setBusy(true);
    try {
      const r = await fetch("/api/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: newUrl }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.error ?? "could not add the feed");
        return;
      }
      setNewUrl("");
      setShowAdd(false);
      await loadFeeds();
      await loadItems();
    } finally {
      setBusy(false);
    }
  }

  async function refreshAll() {
    setError(null);
    setBusy(true);
    try {
      const r = await fetch("/api/feeds", { method: "PATCH" });
      const data = await r.json();
      if (!r.ok) {
        setError(data.error ?? "could not refresh");
        return;
      }
      const added = (data.refreshed ?? []).reduce(
        (n: number, x: { added: number }) => n + x.added,
        0
      );
      const failures = (data.refreshed ?? []).filter(
        (x: { error: string | null }) => x.error
      ).length;

      setNotice(
        `${added} new item${added === 1 ? "" : "s"}` +
          (failures ? `, ${failures} feed${failures === 1 ? "" : "s"} failed` : "")
      );
      await loadFeeds();
      await loadItems();
    } finally {
      setBusy(false);
    }
  }

  async function removeFeed(id: number) {
    if (!confirm("Unsubscribe from this feed?")) return;
    await fetch(`/api/feeds?id=${id}`, { method: "DELETE" });
    if (feedFilter === id) setFeedFilter(null);
    await loadFeeds();
    await loadItems();
  }

  async function openItem(item: Item) {
    setSelected(item);
    if (item.read === 0) {
      await fetch("/api/items", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      await loadItems();
      await loadFeeds();
    }
  }

  async function toggleStar(item: Item, e?: React.MouseEvent) {
    e?.stopPropagation();
    await fetch("/api/items", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, action: "star" }),
    });
    await loadItems();
    if (selected?.id === item.id) {
      setSelected({ ...item, starred: item.starred ? 0 : 1 });
    }
  }

  async function markAllRead() {
    await fetch("/api/items", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "read_all" }),
    });
    await loadItems();
    await loadFeeds();
  }

  const unreadTotal = useMemo(
    () => feeds.reduce((n, f) => n + f.unread_count, 0),
    [feeds]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Rss size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          RSS Reader Lite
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
            placeholder="Search items..."
            className="w-44 rounded border border-line bg-[#0e1219] py-1 pl-6 pr-2 text-[11px] text-slate-200 placeholder:text-slate-600"
          />
        </div>

        <span data-testid="unread-count" className="ml-auto text-[10px] text-slate-500">
          {unreadTotal} unread
        </span>

        <button
          data-testid="mark-all-read"
          onClick={markAllRead}
          className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
        >
          <Check size={9} /> all read
        </button>
        <button
          data-testid="refresh"
          onClick={refreshAll}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300 disabled:opacity-50"
        >
          <RefreshCw size={9} className={busy ? "animate-spin" : ""} /> refresh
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

      {notice ? (
        <div
          data-testid="notice-banner"
          className="flex items-center gap-2 border-b border-line bg-[#141a24] px-3 py-1 text-xs text-sky-300"
        >
          <RefreshCw size={11} /> {notice}
          <button className="ml-auto underline" onClick={() => setNotice(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-48 shrink-0 flex-col border-r border-line bg-panel p-2">
          <ul className="mb-2 shrink-0 space-y-0.5">
            <li>
              <button
                data-testid="filter-all"
                onClick={() => {
                  setFilter("all");
                  setFeedFilter(null);
                }}
                className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] ${
                  filter === "all" && feedFilter === null
                    ? "bg-[#1e2635] text-white"
                    : "text-slate-400 hover:bg-[#171c26]"
                }`}
              >
                <Inbox size={10} /> All items
                <span className="ml-auto text-[9px] text-slate-600">
                  {counts.total}
                </span>
              </button>
            </li>
            <li>
              <button
                data-testid="filter-unread"
                onClick={() => setFilter("unread")}
                className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] ${
                  filter === "unread"
                    ? "bg-[#1e2635] text-white"
                    : "text-slate-400 hover:bg-[#171c26]"
                }`}
              >
                <Circle size={10} /> Unread
                <span className="ml-auto text-[9px] text-slate-600">
                  {counts.unread}
                </span>
              </button>
            </li>
            <li>
              <button
                data-testid="filter-starred"
                onClick={() => setFilter("starred")}
                className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] ${
                  filter === "starred"
                    ? "bg-[#1e2635] text-white"
                    : "text-slate-400 hover:bg-[#171c26]"
                }`}
              >
                <Star size={10} /> Starred
                <span className="ml-auto text-[9px] text-slate-600">
                  {counts.starred}
                </span>
              </button>
            </li>
          </ul>

          <h3 className="mb-1 shrink-0 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            Feeds
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {feeds.map((f) => (
              <li key={f.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`feed-${f.id}`}
                  onClick={() => {
                    setFeedFilter(f.id);
                    setFilter("all");
                  }}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    feedFilter === f.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{f.title || f.url}</span>
                  {f.last_error ? (
                    <span className="block truncate text-[9px] text-red-500">
                      {f.last_error}
                    </span>
                  ) : null}
                </button>
                <span className="text-[9px] text-slate-600">{f.unread_count}</span>
                <button
                  aria-label="Unsubscribe"
                  data-testid={`remove-feed-${f.id}`}
                  onClick={() => removeFeed(f.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={9} />
                </button>
              </li>
            ))}
            {feeds.length === 0 ? (
              <li className="py-3 text-center text-[10px] text-slate-600">
                No feeds yet.
              </li>
            ) : null}
          </ul>

          {showAdd ? (
            <div className="mt-2 shrink-0 space-y-1 border-t border-line pt-2">
              <input
                data-testid="feed-url"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addFeed();
                }}
                placeholder="https://example.com/feed.xml"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="submit-feed"
                onClick={addFeed}
                disabled={busy}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white disabled:opacity-50"
              >
                {busy ? "fetching..." : "Subscribe"}
              </button>
            </div>
          ) : (
            <button
              data-testid="add-feed-toggle"
              onClick={() => setShowAdd(true)}
              className="mt-2 flex shrink-0 items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> Add feed
            </button>
          )}
        </aside>

        <div className="flex w-80 shrink-0 flex-col border-r border-line">
          <ul
            data-testid="item-list"
            className="min-h-0 flex-1 divide-y divide-[#151b25] overflow-y-auto"
          >
            {items.map((item) => (
              <li key={item.id}>
                <button
                  data-testid={`item-${item.id}`}
                  onClick={() => openItem(item)}
                  className={`flex w-full flex-col gap-0.5 px-2 py-1.5 text-left hover:bg-[#141a24] ${
                    selected?.id === item.id ? "bg-[#1a2230]" : ""
                  }`}
                >
                  <div className="flex items-start gap-1">
                    {item.read === 0 ? (
                      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
                    ) : (
                      <span className="mt-1 h-1.5 w-1.5 shrink-0" />
                    )}
                    <span
                      className={`min-w-0 flex-1 text-[11px] leading-4 ${
                        item.read === 0 ? "font-medium text-slate-100" : "text-slate-400"
                      }`}
                    >
                      {item.title || "(no title)"}
                    </span>
                    {item.starred ? (
                      <Star size={9} className="mt-1 shrink-0 fill-amber-400 text-amber-400" />
                    ) : null}
                  </div>
                  <div className="pl-2.5 text-[9px] text-slate-600">
                    {item.feed_title} ·{" "}
                    {item.published_at ? item.published_at.slice(0, 10) : "no date"}
                  </div>
                </button>
              </li>
            ))}
            {items.length === 0 ? (
              <li className="py-8 text-center text-[11px] text-slate-600">
                {feeds.length === 0
                  ? "Add a feed to get started."
                  : "Nothing here. Try refreshing."}
              </li>
            ) : null}
          </ul>
        </div>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {!selected ? (
            <div className="mx-auto mt-16 max-w-xs text-center text-slate-600">
              <Rss size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Select an item to read it.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl">
              <h2
                data-testid="reader-title"
                className="mb-1 text-lg font-semibold text-white"
              >
                {selected.title || "(no title)"}
              </h2>
              <div className="mb-3 flex items-center gap-2 text-[10px] text-slate-600">
                <span>{selected.feed_title}</span>
                {selected.published_at ? (
                  <span>{selected.published_at.slice(0, 16).replace("T", " ")}</span>
                ) : null}
                <button
                  data-testid="star-item"
                  onClick={() => toggleStar(selected)}
                  className="ml-auto flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-slate-300"
                >
                  <Star
                    size={9}
                    className={selected.starred ? "fill-amber-400 text-amber-400" : ""}
                  />
                  {selected.starred ? "starred" : "star"}
                </button>
                {selected.link ? (
                  <a
                    data-testid="open-link"
                    href={selected.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-slate-300"
                  >
                    <ExternalLink size={9} /> open
                  </a>
                ) : null}
              </div>

              <p
                data-testid="reader-body"
                className="whitespace-pre-wrap text-[13px] leading-6 text-slate-300"
              >
                {selected.summary || "This item has no summary."}
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
