"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Globe, Trash2, TrendingUp, Users, Eye, RefreshCw } from "lucide-react";

interface Site {
  id: number;
  domain: string;
  views: number;
}

interface Stats {
  totals: {
    pageviews: number;
    visitors: number;
    newVisitors: number;
    returning: number;
  };
  series: { day: string; views: number; visitors: number }[];
  topPages: { path: string; views: number; visitors: number }[];
  referrers: { referrer: string; views: number }[];
  devices: { device: string; views: number }[];
  countries: { country: string; views: number }[];
  browsers: { browser: string; views: number }[];
}

const RANGES = [7, 30, 90];

export default function Dashboard() {
  const [sites, setSites] = useState<Site[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [days, setDays] = useState(30);
  const [domain, setDomain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  const loadSites = useCallback(async () => {
    const r = await fetch("/api/sites", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setSites(data.sites ?? []);
    return data.sites as Site[];
  }, []);

  const loadStats = useCallback(
    async (id: number, d: number) => {
      const r = await fetch(`/api/sites/${id}/stats?days=${d}`, {
        cache: "no-store",
      });
      if (!r.ok) return;
      setStats(await r.json());
    },
    []
  );

  useEffect(() => {
    loadSites().then((list) => {
      if (list.length && activeId === null) setActiveId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSites]);

  useEffect(() => {
    if (activeId !== null) loadStats(activeId, days);
  }, [activeId, days, loadStats]);

  async function addSite() {
    const value = domain.trim();
    if (!value) return;
    setError(null);
    const r = await fetch("/api/sites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: value }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not add site");
      return;
    }
    setDomain("");
    await loadSites();
    setActiveId(data.site.id);
  }

  /**
   * Generate demo traffic.
   *
   * This calls /api/seed, not /api/event. The first version posted to the ingest
   * endpoint with an extra _at field and hoped it would be honoured; ingest
   * correctly ignores client-supplied timestamps (otherwise anyone reaching a
   * public beacon could fabricate a year of history for someone else's site), so
   * every generated pageview landed at "now" and the 30-day chart showed a single
   * bar at the right edge.
   *
   * The honest fix is to keep ingest strict and put demo history in its own
   * endpoint, which is what /api/seed is. It is not part of the public surface.
   */
  async function seedDemo() {
    if (activeId === null) return;
    setSeeding(true);
    try {
      await fetch("/api/seed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ site_id: activeId, days, count: 420 }),
      });
      await loadStats(activeId, days);
      await loadSites();
    } finally {
      setSeeding(false);
    }
  }

  const maxViews = useMemo(
    () => Math.max(1, ...(stats?.series.map((s) => s.views) ?? [1])),
    [stats]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Plausible Lite
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            data-testid="seed-demo"
            onClick={seedDemo}
            disabled={seeding || activeId === null}
            className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a] disabled:opacity-40"
          >
            <RefreshCw size={11} className={seeding ? "animate-spin" : ""} />
            {seeding ? "generating" : "generate traffic"}
          </button>
          {RANGES.map((r) => (
            <button
              key={r}
              data-testid={`range-${r}`}
              onClick={() => setDays(r)}
              className={`rounded px-2 py-1 text-xs ${
                days === r
                  ? "bg-[#1e2635] text-white"
                  : "text-slate-500 hover:text-slate-200"
              }`}
            >
              {r}d
            </button>
          ))}
        </div>
      </header>

      {error ? (
        <div className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-1.5 text-xs text-red-300">
          {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 border-r border-line bg-panel p-2">
          <div className="mb-2 flex gap-1">
            <input
              data-testid="new-site-input"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addSite();
              }}
              placeholder="example.com"
              className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="add-site"
              onClick={addSite}
              className="rounded bg-[#1e2635] px-2 text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={13} />
            </button>
          </div>
          <ul className="space-y-0.5">
            {sites.map((s) => (
              <li key={s.id}>
                <button
                  data-testid={`site-${s.id}`}
                  onClick={() => setActiveId(s.id)}
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-xs ${
                    activeId === s.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <Globe size={11} />
                  <span className="flex-1 truncate text-left">{s.domain}</span>
                  <span className="text-slate-600">{s.views}</span>
                </button>
              </li>
            ))}
          </ul>
          {sites.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-600">
              Add a domain to start collecting.
            </p>
          ) : null}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {!stats ? (
            <p className="text-sm text-slate-500">
              Add a site, then generate traffic to see the dashboard.
            </p>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-4 gap-2">
                <Metric testId="metric-pageviews" icon={<Eye size={13} />} label="Pageviews" value={stats.totals.pageviews} />
                <Metric testId="metric-visitors" icon={<Users size={13} />} label="Visitors" value={stats.totals.visitors} />
                <Metric testId="metric-new" icon={<TrendingUp size={13} />} label="New" value={stats.totals.newVisitors} />
                <Metric testId="metric-returning" icon={<TrendingUp size={13} />} label="Returning" value={stats.totals.returning} />
              </div>

              <section className="mb-4 rounded border border-line bg-panel p-3">
                <h2 className="mb-2 text-xs uppercase tracking-wider text-slate-500">
                  Last {stats.series.length} days
                </h2>
                <div
                  data-testid="chart"
                  className="flex h-32 items-end gap-[2px]"
                  role="img"
                  aria-label="pageviews per day"
                >
                  {stats.series.map((p) => (
                    <div
                      key={p.day}
                      title={`${p.day}: ${p.views} views`}
                      className="flex-1 rounded-t bg-[#3b82f6]"
                      style={{
                        height: Math.max(2, (p.views / maxViews) * 100) + "%",
                        minWidth: 2,
                      }}
                    />
                  ))}
                </div>
              </section>

              <div className="grid grid-cols-2 gap-3">
                <Table
                  title="Top pages"
                  testId="top-pages"
                  rows={stats.topPages.map((p) => [p.path, String(p.views)])}
                />
                <Table
                  title="Referrers"
                  testId="referrers"
                  rows={stats.referrers.map((p) => [
                    p.referrer,
                    String(p.views),
                  ])}
                />
                <Table
                  title="Devices"
                  testId="devices"
                  rows={stats.devices.map((p) => [p.device, String(p.views)])}
                />
                <Table
                  title="Countries"
                  testId="countries"
                  rows={stats.countries.map((p) => [p.country, String(p.views)])}
                />
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  testId: string;
}) {
  return (
    <div className="rounded border border-line bg-panel px-3 py-2">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
        {icon} {label}
      </div>
      <div data-testid={testId} className="mt-0.5 text-2xl font-semibold text-white">
        {value.toLocaleString()}
      </div>
    </div>
  );
}

function Table({
  title,
  rows,
  testId,
}: {
  title: string;
  rows: [string, string][];
  testId: string;
}) {
  return (
    <section className="rounded border border-line bg-panel p-3">
      <h3 className="mb-1.5 text-xs uppercase tracking-wider text-slate-500">
        {title}
      </h3>
      <table data-testid={testId} className="w-full text-xs">
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="py-1 text-slate-600">no data</td>
            </tr>
          ) : null}
          {rows.map(([name, n], i) => (
            <tr key={i} className="border-t border-line/50">
              <td className="max-w-0 truncate py-1 pr-2 text-slate-300">{name}</td>
              <td className="w-12 py-1 text-right font-mono text-slate-400">{n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
