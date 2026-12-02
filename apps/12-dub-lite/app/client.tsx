"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Copy,
  Check,
  Trash2,
  Link2,
  MousePointerClick,
  AlertTriangle,
  Clock,
  Power,
  ArrowLeft,
  Globe,
  Monitor,
} from "lucide-react";

interface LinkRow {
  id: number;
  slug: string;
  target: string;
  title: string;
  clicks: number;
  expires_at: string | null;
  max_clicks: number | null;
  active: number;
  created_at: string;
  click_count?: number;
  last_click?: string | null;
}

interface Detail {
  link: LinkRow;
  available: boolean;
  unavailableReason: string | null;
  recent: { id: number; referrer: string; device: string; clicked_at: string }[];
  byReferrer: { referrer: string; n: number }[];
  byDevice: { device: string; n: number }[];
  byDay: { day: string; n: number }[];
}

export default function Client() {
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  const [draft, setDraft] = useState({
    target: "",
    slug: "",
    title: "",
    maxClicks: "",
    expiresHours: "",
  });

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const loadLinks = useCallback(async () => {
    const r = await fetch("/api/links", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setLinks(data.links ?? []);
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/links/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
  }, []);

  useEffect(() => {
    loadLinks();
  }, [loadLinks]);

  async function createLink() {
    setError(null);
    const r = await fetch("/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: draft.target,
        slug: draft.slug || undefined,
        title: draft.title,
        max_clicks: draft.maxClicks ? Number(draft.maxClicks) : null,
        expires_in_hours: draft.expiresHours ? Number(draft.expiresHours) : null,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the link");
      return;
    }
    setDraft({ target: "", slug: "", title: "", maxClicks: "", expiresHours: "" });
    await loadLinks();
    await loadDetail(data.link.id);
  }

  async function toggleActive(link: LinkRow) {
    await fetch(`/api/links/${link.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !link.active }),
    });
    await loadLinks();
    if (detail?.link.id === link.id) await loadDetail(link.id);
  }

  async function deleteLink(id: number) {
    if (!confirm("Delete this link and its click history?")) return;
    await fetch(`/api/links/${id}`, { method: "DELETE" });
    if (detail?.link.id === id) setDetail(null);
    await loadLinks();
  }

  function copy(slug: string) {
    const url = `${origin}/${slug}`;
    navigator.clipboard.writeText(url).then(
      () => {
        setCopied(slug);
        setTimeout(() => setCopied(null), 1400);
      },
      () => setError("clipboard is not available")
    );
  }

  const maxDay = useMemo(
    () => Math.max(1, ...(detail?.byDay.map((d) => d.n) ?? [1])),
    [detail]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Dub Lite
        </span>
        {detail ? (
          <button
            data-testid="back"
            onClick={() => setDetail(null)}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft size={11} /> all links
          </button>
        ) : null}
        <span data-testid="link-count" className="ml-auto text-[10px] text-slate-500">
          {links.length} link{links.length === 1 ? "" : "s"} ·{" "}
          {links.reduce((n, l) => n + (l.click_count ?? 0), 0)} clicks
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
        <aside className="w-72 shrink-0 overflow-y-auto border-r border-line bg-panel p-2">
          <div className="mb-3 space-y-1">
            <input
              data-testid="new-target"
              value={draft.target}
              onChange={(e) => setDraft({ ...draft, target: e.target.value })}
              placeholder="https://example.com/a/long/path"
              className="w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <div className="flex gap-1">
              <input
                data-testid="new-slug"
                value={draft.slug}
                onChange={(e) => setDraft({ ...draft, slug: e.target.value })}
                placeholder="custom-slug"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-title"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="title"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
            </div>
            <div className="flex gap-1">
              <input
                data-testid="new-max-clicks"
                type="number"
                value={draft.maxClicks}
                onChange={(e) => setDraft({ ...draft, maxClicks: e.target.value })}
                placeholder="max clicks"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-expiry"
                type="number"
                value={draft.expiresHours}
                onChange={(e) =>
                  setDraft({ ...draft, expiresHours: e.target.value })
                }
                placeholder="expires (h)"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
            </div>
            <button
              data-testid="create-link"
              onClick={createLink}
              className="flex w-full items-center justify-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
            >
              <Plus size={10} /> Shorten
            </button>
          </div>

          <ul data-testid="link-list" className="space-y-1">
            {links.map((l) => (
              <li
                key={l.id}
                data-testid={`link-${l.id}`}
                className={`group rounded border px-2 py-1 ${
                  detail?.link.id === l.id
                    ? "border-[#4f9dff] bg-[#161c28]"
                    : "border-line bg-[#0f131a]"
                }`}
              >
                <div className="flex items-center gap-1">
                  <button
                    data-testid={`open-link-${l.id}`}
                    onClick={() => loadDetail(l.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-[11px] text-slate-200">
                      /{l.slug}
                      {!l.active ? (
                        <span className="ml-1 text-[9px] text-slate-600">
                          disabled
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-[9px] text-slate-600">
                      {l.target}
                    </div>
                  </button>
                  <span className="text-[9px] text-slate-500">
                    {l.click_count ?? 0}
                  </span>
                  <button
                    aria-label="Copy"
                    onClick={() => copy(l.slug)}
                    className="text-slate-600 hover:text-slate-300"
                  >
                    {copied === l.slug ? (
                      <Check size={9} className="text-emerald-400" />
                    ) : (
                      <Copy size={9} />
                    )}
                  </button>
                </div>
              </li>
            ))}
            {links.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">
                No links yet.
              </li>
            ) : null}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {!detail ? (
            <div className="mx-auto max-w-md text-center text-slate-500">
              <Link2 size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-sm">Shorten a URL, then click it to see live stats.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              <div className="mb-3 flex items-center gap-2">
                <h2 className="text-lg font-semibold text-white">
                  /{detail.link.slug}
                </h2>
                <button
                  data-testid="copy-detail"
                  onClick={() => copy(detail.link.slug)}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                >
                  {copied === detail.link.slug ? (
                    <Check size={9} />
                  ) : (
                    <Copy size={9} />
                  )}
                  {copied === detail.link.slug ? "copied" : "copy"}
                </button>
                <button
                  data-testid="toggle-active"
                  onClick={() => toggleActive(detail.link)}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                >
                  <Power size={9} />
                  {detail.link.active ? "disable" : "enable"}
                </button>
                <button
                  aria-label="Delete link"
                  data-testid="delete-link"
                  onClick={() => deleteLink(detail.link.id)}
                  className="ml-auto text-slate-600 hover:text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>

              <div
                data-testid="target-url"
                className="mb-2 truncate rounded border border-line bg-panel px-2 py-1 font-mono text-[11px] text-slate-400"
              >
                → {detail.link.target}
              </div>

              {!detail.available ? (
                <div
                  data-testid="unavailable-banner"
                  className="mb-2 rounded border border-amber-900 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-300"
                >
                  Not currently reachable: {detail.unavailableReason}
                </div>
              ) : null}

              <div className="mb-3 grid grid-cols-3 gap-2">
                <Stat
                  testId="stat-clicks"
                  icon={<MousePointerClick size={12} />}
                  label="Clicks"
                  value={String(detail.link.clicks)}
                />
                <Stat
                  testId="stat-referrers"
                  icon={<Globe size={12} />}
                  label="Referrers"
                  value={String(detail.byReferrer.length)}
                />
                <Stat
                  testId="stat-days"
                  icon={<Clock size={12} />}
                  label="Days active"
                  value={String(detail.byDay.length)}
                />
              </div>

              {detail.byDay.length > 0 ? (
                <section className="mb-3 rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                    Clicks per day
                  </h3>
                  <div data-testid="chart" className="flex h-20 items-end gap-[2px]">
                    {detail.byDay.map((d) => (
                      <div
                        key={d.day}
                        title={`${d.day}: ${d.n}`}
                        className="flex-1 rounded-t bg-[#3b82f6]"
                        style={{
                          height: Math.max(3, (d.n / maxDay) * 100) + "%",
                          minWidth: 3,
                        }}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                    Referrers
                  </h3>
                  <ul data-testid="referrers" className="space-y-0.5">
                    {detail.byReferrer.length === 0 ? (
                      <li className="text-[10px] text-slate-600">none yet</li>
                    ) : null}
                    {detail.byReferrer.map((r) => (
                      <li
                        key={r.referrer}
                        className="flex items-center gap-2 text-[11px]"
                      >
                        <span className="min-w-0 flex-1 truncate text-slate-300">
                          {r.referrer}
                        </span>
                        <span className="text-slate-500">{r.n}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Monitor size={9} /> Devices
                  </h3>
                  <ul data-testid="devices" className="space-y-0.5">
                    {detail.byDevice.length === 0 ? (
                      <li className="text-[10px] text-slate-600">none yet</li>
                    ) : null}
                    {detail.byDevice.map((d) => (
                      <li key={d.device} className="flex items-center gap-2 text-[11px]">
                        <span className="flex-1 text-slate-300">{d.device}</span>
                        <span className="text-slate-500">{d.n}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>

              <section className="mt-2 rounded border border-line bg-panel p-2">
                <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                  Recent clicks
                </h3>
                <ul data-testid="recent" className="space-y-0.5">
                  {detail.recent.length === 0 ? (
                    <li className="text-[10px] text-slate-600">
                      No clicks recorded yet.
                    </li>
                  ) : null}
                  {detail.recent.slice(0, 12).map((c) => (
                    <li
                      key={c.id}
                      className="flex items-center gap-2 text-[10px] text-slate-500"
                    >
                      <span className="w-24 text-slate-600">
                        {c.clicked_at.slice(5, 19)}
                      </span>
                      <span className="flex-1 truncate">
                        {c.referrer || "direct"}
                      </span>
                      <span>{c.device || "—"}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  testId: string;
}) {
  return (
    <div className="rounded border border-line bg-panel px-3 py-2">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
        {icon} {label}
      </div>
      <div data-testid={testId} className="mt-0.5 text-xl font-semibold text-white">
        {value}
      </div>
    </div>
  );
}
