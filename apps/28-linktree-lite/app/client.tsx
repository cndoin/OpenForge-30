"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Link2,
  Plus,
  Trash2,
  AlertTriangle,
  MousePointerClick,
  ExternalLink,
  Eye,
  EyeOff,
  Palette,
  ArrowUp,
  ArrowDown,
  Share2,
  BarChart3,
} from "lucide-react";

interface PageSummary {
  id: number;
  slug: string;
  title: string;
  published: number;
  link_count: number;
  clicks: number;
}

interface LinkRow {
  id: number;
  page_id: number;
  label: string;
  url: string;
  icon: string;
  position: number;
  clicks: number;
  click_count: number;
}

interface Social {
  id: number;
  network: string;
  url: string;
}

interface PageDetail {
  page: {
    id: number;
    slug: string;
    title: string;
    bio: string;
    theme: string;
    avatar_url: string;
    published: number;
  };
  links: LinkRow[];
  socials: Social[];
  stats: {
    total_clicks: number;
    referrers: { referrer: string; n: number }[];
  };
}

const THEMES = ["midnight", "paper", "sunset", "forest"];
const ICONS = ["link", "github", "twitter", "youtube", "linkedin", "mail", "shop", "book", "music", "podcast", "code", "rss"];
const NETWORKS = ["github", "twitter", "youtube", "linkedin", "mastodon", "bluesky", "instagram", "tiktok"];

const THEME_PREVIEW: Record<string, string> = {
  midnight: "#0b0e13",
  paper: "#faf8f5",
  sunset: "#1a1020",
  forest: "#0c1410",
};

export default function Client() {
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [detail, setDetail] = useState<PageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showNewPage, setShowNewPage] = useState(false);
  const [newPage, setNewPage] = useState({ title: "", slug: "", bio: "" });

  const [draft, setDraft] = useState({ label: "", url: "", icon: "link" });
  const [showAddLink, setShowAddLink] = useState(false);

  const [social, setSocial] = useState({ network: "github", url: "" });

  const loadPages = useCallback(async () => {
    const r = await fetch("/api/pages", { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    setPages(d.pages ?? []);
    return d.pages as PageSummary[];
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/pages?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
  }, []);

  useEffect(() => {
    loadPages().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("page");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      const match = list.find((p) => p.id === parsed);
      setActiveId(match ? match.id : list[0].id);
    });
  }, [loadPages]);

  useEffect(() => {
    if (activeId === null) return;
    loadDetail(activeId);
    const url = new URL(window.location.href);
    url.searchParams.set("page", String(activeId));
    window.history.replaceState(null, "", url.toString());
  }, [activeId, loadDetail]);

  async function createPage() {
    setError(null);
    const r = await fetch("/api/pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "page", ...newPage }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not create the page");
      return;
    }
    setNewPage({ title: "", slug: "", bio: "" });
    setShowNewPage(false);
    await loadPages();
    setActiveId(d.page.page.id);
  }

  async function patchPage(patch: Record<string, unknown>) {
    if (activeId === null) return;
    setError(null);
    const r = await fetch("/api/pages", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "page", id: activeId, ...patch }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not save");
      return;
    }
    setDetail(d);
    await loadPages();
  }

  async function addLink() {
    if (activeId === null) return;
    setError(null);
    const r = await fetch("/api/pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "link", page_id: activeId, ...draft }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not add the link");
      return;
    }
    setDraft({ label: "", url: "", icon: "link" });
    setShowAddLink(false);
    await loadDetail(activeId);
    await loadPages();
  }

  async function addSocial() {
    if (activeId === null) return;
    setError(null);
    const r = await fetch("/api/pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "social", page_id: activeId, ...social }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not add that");
      return;
    }
    setSocial({ network: "github", url: "" });
    await loadDetail(activeId);
  }

  async function deleteItem(kind: "link" | "social" | "page", id: number) {
    if (!confirm(`Delete this ${kind}?`)) return;
    await fetch(`/api/pages?kind=${kind}&id=${id}`, { method: "DELETE" });
    if (kind === "page") {
      const list = await loadPages();
      setActiveId(list.length ? list[0].id : null);
      if (!list.length) setDetail(null);
    } else if (activeId !== null) {
      await loadDetail(activeId);
      await loadPages();
    }
  }

  async function moveLink(linkId: number, direction: -1 | 1) {
    if (!detail || activeId === null) return;
    const ids = detail.links.map((l) => l.id);
    const index = ids.indexOf(linkId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;

    const next = [...ids];
    [next[index], next[target]] = [next[target], next[index]];

    await fetch("/api/pages", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reorder", page_id: activeId, order: next }),
    });
    await loadDetail(activeId);
  }

  const publicPath = detail ? `/api/public/${detail.page.slug}` : "";

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Link2 size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Linktree Lite
        </span>

        {detail ? (
          <>
            <span className="ml-2 text-[11px] text-slate-400">{detail.page.title}</span>
            <a
              data-testid="view-public"
              href={publicPath}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 rounded bg-[#1e2635] px-1.5 py-0.5 text-[10px] text-slate-300"
            >
              <ExternalLink size={8} /> view
            </a>
          </>
        ) : null}

        <span data-testid="total-clicks" className="ml-auto flex items-center gap-1 text-[10px] text-slate-500">
          <MousePointerClick size={9} />
          {detail?.stats.total_clicks ?? 0} clicks
        </span>

        {detail ? (
          <button
            data-testid="toggle-published"
            onClick={() => patchPage({ published: !detail.page.published })}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[10px] ${
              detail.page.published
                ? "bg-emerald-800 text-emerald-100"
                : "bg-[#1e2635] text-slate-300"
            }`}
          >
            {detail.page.published ? <Eye size={9} /> : <EyeOff size={9} />}
            {detail.page.published ? "published" : "unpublished"}
          </button>
        ) : null}
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} />
          <span data-testid="error-text">{error}</span>
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Pages
          </h3>
          <ul
            data-testid="page-list"
            className="mb-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {pages.map((p) => (
              <li key={p.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`page-${p.id}`}
                  onClick={() => setActiveId(p.id)}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === p.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="flex items-center gap-1 truncate">
                    {!p.published ? <EyeOff size={7} /> : null}
                    {p.title}
                  </span>
                  <span className="text-[9px] text-slate-600">
                    {p.link_count} links · {p.clicks} clicks
                  </span>
                </button>
                <button
                  aria-label="Delete page"
                  data-testid={`delete-page-${p.id}`}
                  onClick={() => deleteItem("page", p.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {pages.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">None yet.</li>
            ) : null}
          </ul>

          {showNewPage ? (
            <div className="mb-2 shrink-0 space-y-1">
              <input
                data-testid="new-page-title"
                value={newPage.title}
                onChange={(e) => setNewPage({ ...newPage, title: e.target.value })}
                placeholder="Ada Lovelace"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-page-slug"
                value={newPage.slug}
                onChange={(e) => setNewPage({ ...newPage, slug: e.target.value })}
                placeholder="ada (optional)"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="create-page"
                onClick={createPage}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-page-toggle"
              onClick={() => setShowNewPage(true)}
              className="shrink-0 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              + New page
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {!detail ? (
            <div className="mt-16 text-center text-slate-600">
              <Link2 size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Create a page to get started.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              <div className="mb-3 rounded border border-line bg-panel p-2">
                <div className="mb-1 flex gap-1">
                  <input
                    data-testid="page-title"
                    value={detail.page.title}
                    onChange={(e) =>
                      setDetail({
                        ...detail,
                        page: { ...detail.page, title: e.target.value },
                      })
                    }
                    onBlur={(e) => patchPage({ title: e.target.value })}
                    className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100"
                  />
                  <span className="flex items-center rounded border border-line bg-[#0e1219] px-2 text-[10px] text-slate-500">
                    /{detail.page.slug}
                  </span>
                </div>
                <textarea
                  data-testid="page-bio"
                  value={detail.page.bio}
                  onChange={(e) =>
                    setDetail({ ...detail, page: { ...detail.page, bio: e.target.value } })
                  }
                  onBlur={(e) => patchPage({ bio: e.target.value })}
                  placeholder="One line about you"
                  rows={2}
                  className="mb-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-300 placeholder:text-slate-600"
                />

                <div className="flex items-center gap-1">
                  <Palette size={9} className="text-slate-600" />
                  {THEMES.map((theme) => (
                    <button
                      key={theme}
                      data-testid={`theme-${theme}`}
                      onClick={() => patchPage({ theme })}
                      className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                        detail.page.theme === theme
                          ? "bg-[#2563eb] text-white"
                          : "bg-[#1e2635] text-slate-400"
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ background: THEME_PREVIEW[theme] }}
                      />
                      {theme}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[10px] uppercase tracking-wider text-slate-500">
                  Links
                </h3>
                <button
                  data-testid="add-link-toggle"
                  onClick={() => setShowAddLink((v) => !v)}
                  className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
                >
                  <Plus size={10} /> Add link
                </button>
              </div>

              {showAddLink ? (
                <div className="mb-2 rounded border border-line bg-panel p-2">
                  <div className="mb-1 flex gap-1">
                    <input
                      data-testid="link-label"
                      value={draft.label}
                      onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                      placeholder="My newsletter"
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                    />
                    <select
                      data-testid="link-icon"
                      value={draft.icon}
                      onChange={(e) => setDraft({ ...draft, icon: e.target.value })}
                      className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-300"
                    >
                      {ICONS.map((icon) => (
                        <option key={icon} value={icon}>
                          {icon}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    data-testid="link-url"
                    value={draft.url}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                    placeholder="https://example.com"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <button
                    data-testid="save-link"
                    onClick={addLink}
                    className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                  >
                    Save link
                  </button>
                </div>
              ) : null}

              <ul data-testid="link-list" className="mb-3 space-y-1">
                {detail.links.map((link, index) => (
                  <li
                    key={link.id}
                    data-testid={`link-${link.id}`}
                    className="group flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                  >
                    <span className="w-4 shrink-0 rounded bg-[#1e2635] text-center text-[9px] uppercase text-slate-500">
                      {link.icon.slice(0, 2)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] text-slate-100">
                        {link.label}
                      </div>
                      <div className="truncate text-[9px] text-slate-600">{link.url}</div>
                    </div>
                    <span
                      data-testid={`clicks-${link.id}`}
                      className="shrink-0 text-[10px] tabular-nums text-slate-500"
                    >
                      {link.click_count}
                    </span>
                    <button
                      aria-label="Move up"
                      data-testid={`up-${link.id}`}
                      onClick={() => moveLink(link.id, -1)}
                      disabled={index === 0}
                      className="text-slate-600 hover:text-slate-300 disabled:opacity-30"
                    >
                      <ArrowUp size={9} />
                    </button>
                    <button
                      aria-label="Move down"
                      data-testid={`down-${link.id}`}
                      onClick={() => moveLink(link.id, 1)}
                      disabled={index === detail.links.length - 1}
                      className="text-slate-600 hover:text-slate-300 disabled:opacity-30"
                    >
                      <ArrowDown size={9} />
                    </button>
                    <button
                      aria-label="Delete link"
                      data-testid={`delete-link-${link.id}`}
                      onClick={() => deleteItem("link", link.id)}
                      className="text-slate-600 hover:text-red-400"
                    >
                      <Trash2 size={9} />
                    </button>
                  </li>
                ))}
                {detail.links.length === 0 ? (
                  <li className="py-6 text-center text-[11px] text-slate-600">
                    No links yet.
                  </li>
                ) : null}
              </ul>

              <div className="grid grid-cols-2 gap-3">
                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Share2 size={8} /> Social icons
                  </h3>
                  <ul data-testid="social-list" className="mb-1 space-y-0.5">
                    {detail.socials.map((entry) => (
                      <li
                        key={entry.id}
                        data-testid={`social-${entry.id}`}
                        className="flex items-center gap-1 text-[10px] text-slate-400"
                      >
                        <span className="w-14 truncate">{entry.network}</span>
                        <span className="min-w-0 flex-1 truncate text-slate-600">
                          {entry.url}
                        </span>
                        <button
                          aria-label="Delete"
                          data-testid={`delete-social-${entry.id}`}
                          onClick={() => deleteItem("social", entry.id)}
                          className="text-slate-600 hover:text-red-400"
                        >
                          <Trash2 size={8} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="flex gap-1">
                    <select
                      data-testid="social-network"
                      value={social.network}
                      onChange={(e) => setSocial({ ...social, network: e.target.value })}
                      className="rounded border border-line bg-[#0e1219] px-1 py-0.5 text-[9px] text-slate-300"
                    >
                      {NETWORKS.map((network) => (
                        <option key={network} value={network}>
                          {network}
                        </option>
                      ))}
                    </select>
                    <input
                      data-testid="social-url"
                      value={social.url}
                      onChange={(e) => setSocial({ ...social, url: e.target.value })}
                      placeholder="https://github.com/you"
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[9px] text-slate-200 placeholder:text-slate-600"
                    />
                    <button
                      data-testid="add-social"
                      onClick={addSocial}
                      className="rounded bg-[#1e2635] px-1.5 py-0.5 text-[9px] text-slate-300"
                    >
                      +
                    </button>
                  </div>
                </section>

                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <BarChart3 size={8} /> Referrers
                  </h3>
                  <ul data-testid="referrers" className="space-y-0.5">
                    {detail.stats.referrers.map((row) => (
                      <li
                        key={row.referrer}
                        className="flex items-center gap-2 text-[10px] text-slate-500"
                      >
                        <span className="min-w-0 flex-1 truncate">{row.referrer}</span>
                        <span className="tabular-nums text-slate-400">{row.n}</span>
                      </li>
                    ))}
                    {detail.stats.referrers.length === 0 ? (
                      <li className="text-[10px] text-slate-600">
                        No clicks recorded yet.
                      </li>
                    ) : null}
                  </ul>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
