"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Plus,
  Trash2,
  AlertTriangle,
  Check,
  Clock,
  Pause,
  Play,
  Copy,
  RefreshCw,
  Timer,
  XCircle,
  Loader,
  CircleDashed,
} from "lucide-react";

type MonitorState = "pending" | "up" | "late" | "down" | "paused" | "running";

interface Evaluation {
  state: MonitorState;
  minutes_since: number | null;
  minutes_late: number;
  reason: string;
}

interface MonitorSummary {
  id: number;
  name: string;
  slug: string;
  period_minutes: number;
  grace_minutes: number;
  paused: number;
  evaluation: Evaluation;
  last_ping_at: string | null;
  ping_count: number;
}

interface Ping {
  id: number;
  kind: string;
  duration_ms: number | null;
  exit_code: number | null;
  message: string;
  created_at: string;
}

interface MonitorDetail {
  monitor: MonitorSummary & { token: string; check_in: string; fail: string };
  evaluation: Evaluation;
  uptime: { day: number | null; week: number | null };
  pings: Ping[];
}

const STATE_STYLE: Record<
  MonitorState,
  { bg: string; text: string; label: string; icon: typeof Check }
> = {
  up: { bg: "bg-emerald-950", text: "text-emerald-400", label: "up", icon: Check },
  pending: { bg: "bg-slate-800", text: "text-slate-400", label: "pending", icon: CircleDashed },
  running: { bg: "bg-blue-950", text: "text-blue-400", label: "running", icon: Loader },
  late: { bg: "bg-amber-950", text: "text-amber-400", label: "late", icon: Clock },
  down: { bg: "bg-red-950", text: "text-red-400", label: "down", icon: XCircle },
  paused: { bg: "bg-slate-800", text: "text-slate-500", label: "paused", icon: Pause },
};

const PING_STYLE: Record<string, string> = {
  success: "text-emerald-400",
  fail: "text-red-400",
  start: "text-blue-400",
};

export default function Client() {
  const [monitors, setMonitors] = useState<MonitorSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [showNew, setShowNew] = useState(false);
  const [newMonitor, setNewMonitor] = useState({
    name: "",
    period_minutes: "60",
    grace_minutes: "5",
  });

  const loadMonitors = useCallback(async () => {
    const r = await fetch("/api/monitors", { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    setMonitors(d.monitors ?? []);
    return d.monitors as MonitorSummary[];
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/monitors?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
  }, []);

  useEffect(() => {
    loadMonitors().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("monitor");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      const match = list.find((m) => m.id === parsed);
      setActiveId(match ? match.id : list[0].id);
    });
  }, [loadMonitors]);

  useEffect(() => {
    if (activeId === null) return;
    loadDetail(activeId);
    const url = new URL(window.location.href);
    url.searchParams.set("monitor", String(activeId));
    window.history.replaceState(null, "", url.toString());
  }, [activeId, loadDetail]);

  async function createMonitor() {
    setError(null);
    const r = await fetch("/api/monitors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newMonitor.name,
        period_minutes: Number(newMonitor.period_minutes),
        grace_minutes: Number(newMonitor.grace_minutes),
      }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not create the monitor");
      return;
    }
    setNewMonitor({ name: "", period_minutes: "60", grace_minutes: "5" });
    setShowNew(false);
    await loadMonitors();
    setActiveId(d.monitor.id);
  }

  async function patch(patchBody: Record<string, unknown>) {
    if (activeId === null) return;
    setError(null);
    const r = await fetch("/api/monitors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: activeId, ...patchBody }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not save");
      return;
    }
    await loadDetail(activeId);
    await loadMonitors();
  }

  async function remove(id: number) {
    if (!confirm("Delete this monitor and its history?")) return;
    await fetch(`/api/monitors?id=${id}`, { method: "DELETE" });
    const list = await loadMonitors();
    setActiveId(list.length ? list[0].id : null);
    if (!list.length) setDetail(null);
  }

  async function refresh() {
    if (activeId === null) return;
    await loadDetail(activeId);
    await loadMonitors();
  }

  async function copyCommand() {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.monitor.check_in);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("the browser refused clipboard access; select the command and copy it");
    }
  }

  const counts = monitors.reduce(
    (acc, m) => {
      acc[m.evaluation.state] = (acc[m.evaluation.state] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Activity size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Cron Monitor Lite
        </span>

        <span data-testid="header-counts" className="ml-2 flex items-center gap-2 text-[10px]">
          <span className="text-emerald-500">{counts.up ?? 0} up</span>
          <span className="text-amber-500">{counts.late ?? 0} late</span>
          <span className="text-red-500">{counts.down ?? 0} down</span>
          <span className="text-slate-600">{counts.pending ?? 0} pending</span>
        </span>

        <button
          data-testid="refresh"
          onClick={refresh}
          className="ml-auto flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
        >
          <RefreshCw size={9} /> refresh
        </button>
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
        <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Monitors
          </h3>
          <ul
            data-testid="monitor-list"
            className="mb-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {monitors.map((monitor) => {
              const style = STATE_STYLE[monitor.evaluation.state];
              const Icon = style.icon;
              return (
                <li key={monitor.id} className="group flex items-center gap-0.5">
                  <button
                    data-testid={`monitor-${monitor.id}`}
                    onClick={() => setActiveId(monitor.id)}
                    className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left ${
                      activeId === monitor.id ? "bg-[#1e2635]" : "hover:bg-[#171c26]"
                    }`}
                  >
                    <span className="flex items-center gap-1">
                      <Icon size={8} className={style.text} />
                      <span
                        className={`truncate text-[11px] ${
                          activeId === monitor.id ? "text-white" : "text-slate-400"
                        }`}
                      >
                        {monitor.name}
                      </span>
                    </span>
                    <span className="block truncate text-[9px] text-slate-600">
                      every {monitor.period_minutes}m ·{" "}
                      <span data-testid={`state-${monitor.id}`} className={style.text}>
                        {style.label}
                      </span>
                    </span>
                  </button>
                  <button
                    aria-label="Delete monitor"
                    data-testid={`delete-monitor-${monitor.id}`}
                    onClick={() => remove(monitor.id)}
                    className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                  >
                    <Trash2 size={8} />
                  </button>
                </li>
              );
            })}
            {monitors.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">None yet.</li>
            ) : null}
          </ul>

          {showNew ? (
            <div className="mb-2 shrink-0 space-y-1">
              <input
                data-testid="new-monitor-name"
                value={newMonitor.name}
                onChange={(e) => setNewMonitor({ ...newMonitor, name: e.target.value })}
                placeholder="Nightly backup"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <div className="flex gap-1">
                <input
                  data-testid="new-monitor-period"
                  value={newMonitor.period_minutes}
                  onChange={(e) =>
                    setNewMonitor({ ...newMonitor, period_minutes: e.target.value })
                  }
                  placeholder="period"
                  className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
                />
                <input
                  data-testid="new-monitor-grace"
                  value={newMonitor.grace_minutes}
                  onChange={(e) =>
                    setNewMonitor({ ...newMonitor, grace_minutes: e.target.value })
                  }
                  placeholder="grace"
                  className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
                />
              </div>
              <button
                data-testid="create-monitor"
                onClick={createMonitor}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-monitor-toggle"
              onClick={() => setShowNew(true)}
              className="shrink-0 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              + New monitor
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {!detail ? (
            <div className="mt-16 text-center text-slate-600">
              <Activity size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Create a monitor to get started.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">{detail.monitor.name}</h2>
                {(() => {
                  const style = STATE_STYLE[detail.evaluation.state];
                  const Icon = style.icon;
                  return (
                    <span
                      data-testid="detail-state"
                      className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${style.bg} ${style.text}`}
                    >
                      <Icon size={9} /> {style.label}
                    </span>
                  );
                })()}
                <button
                  data-testid="toggle-paused"
                  onClick={() => patch({ paused: !detail.monitor.paused })}
                  className="ml-auto flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
                >
                  {detail.monitor.paused ? <Play size={9} /> : <Pause size={9} />}
                  {detail.monitor.paused ? "resume" : "pause"}
                </button>
                <button
                  data-testid="rotate-token"
                  onClick={() => patch({ rotate_token: true })}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
                >
                  <RefreshCw size={9} /> rotate token
                </button>
              </div>

              <p data-testid="evaluation-reason" className="mb-2 text-[10px] text-slate-500">
                {detail.evaluation.reason}
              </p>

              <div className="mb-3 grid grid-cols-3 gap-2">
                <div className="rounded border border-line bg-panel p-2">
                  <h4 className="text-[9px] uppercase tracking-wider text-slate-600">
                    24h uptime
                  </h4>
                  <p data-testid="uptime-day" className="text-[16px] font-semibold text-slate-200">
                    {detail.uptime.day === null ? "no data" : `${detail.uptime.day.toFixed(2)}%`}
                  </p>
                </div>
                <div className="rounded border border-line bg-panel p-2">
                  <h4 className="text-[9px] uppercase tracking-wider text-slate-600">
                    7d uptime
                  </h4>
                  <p data-testid="uptime-week" className="text-[16px] font-semibold text-slate-200">
                    {detail.uptime.week === null
                      ? "no data"
                      : `${detail.uptime.week.toFixed(2)}%`}
                  </p>
                </div>
                <div className="rounded border border-line bg-panel p-2">
                  <h4 className="text-[9px] uppercase tracking-wider text-slate-600">
                    Schedule
                  </h4>
                  <p className="flex items-center gap-1 text-[16px] font-semibold text-slate-200">
                    <Timer size={11} className="text-slate-600" />
                    {detail.monitor.period_minutes}m
                    <span className="text-[10px] font-normal text-slate-600">
                      +{detail.monitor.grace_minutes}m grace
                    </span>
                  </p>
                </div>
              </div>

              <div className="mb-3 rounded border border-line bg-panel p-2">
                <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                  Check-in command
                </h3>
                <pre
                  data-testid="check-in-command"
                  className="mb-1 overflow-x-auto rounded bg-[#0b0e13] p-2 font-mono text-[9px] text-slate-400"
                >
                  {detail.monitor.check_in}
                </pre>
                <div className="flex items-center gap-2">
                  <button
                    data-testid="copy-command"
                    onClick={copyCommand}
                    className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                  >
                    {copied ? <Check size={8} /> : <Copy size={8} />}
                    {copied ? "copied" : "copy"}
                  </button>
                  <span className="text-[9px] text-slate-700">
                    The token is a write credential. Rotate it if it leaks.
                  </span>
                </div>
              </div>

              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Recent check-ins
              </h3>
              <ul data-testid="ping-list" className="space-y-0.5">
                {detail.pings.map((ping) => (
                  <li
                    key={ping.id}
                    data-testid={`ping-${ping.id}`}
                    className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1 text-[10px]"
                  >
                    <span
                      className={`w-12 shrink-0 font-medium ${PING_STYLE[ping.kind] ?? "text-slate-400"}`}
                    >
                      {ping.kind}
                    </span>
                    <span className="text-slate-600">{ping.created_at}</span>
                    {ping.duration_ms !== null ? (
                      <span className="text-slate-500">{ping.duration_ms} ms</span>
                    ) : null}
                    {ping.exit_code !== null ? (
                      <span
                        className={
                          ping.exit_code === 0 ? "text-slate-500" : "text-red-400"
                        }
                      >
                        exit {ping.exit_code}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-slate-600">
                      {ping.message}
                    </span>
                  </li>
                ))}
                {detail.pings.length === 0 ? (
                  <li
                    data-testid="no-pings"
                    className="py-4 text-center text-[10px] text-slate-600"
                  >
                    No check-ins yet. A new monitor is pending, not down.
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
