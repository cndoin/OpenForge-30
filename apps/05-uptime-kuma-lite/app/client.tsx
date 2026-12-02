"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  XCircle,
  Pause,
  Play,
  Plus,
  Trash2,
  RefreshCw,
  Activity,
  Clock,
  AlertTriangle,
  X,
} from "lucide-react";

interface Monitor {
  id: number;
  name: string;
  url: string;
  method: string;
  interval_seconds: number;
  expected_status: number;
  paused: number;
  last_ok: number | null;
  last_status: number | null;
  last_ms: number | null;
  last_checked: string | null;
  checks_24h: number;
  ok_24h: number;
}

interface Check {
  id: number;
  ok: number;
  status: number;
  response_ms: number;
  error: string;
  checked_at: string;
}

interface Incident {
  id: number;
  started_at: string;
  ended_at: string | null;
  cause: string;
}

export default function Client() {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [intervalSec, setIntervalSec] = useState(60);
  const [expected, setExpected] = useState(200);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadMonitors = useCallback(async () => {
    const r = await fetch("/api/monitors", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setMonitors(data.monitors ?? []);
    return data.monitors as Monitor[];
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/monitors/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setChecks(data.checks ?? []);
    setIncidents(data.incidents ?? []);
  }, []);

  useEffect(() => {
    loadMonitors().then((list) => {
      if (list.length && selected === null) setSelected(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadMonitors]);

  useEffect(() => {
    if (selected !== null) loadDetail(selected);
  }, [selected, loadDetail]);

  async function runCheck(id: number) {
    setBusy(id);
    setError(null);
    try {
      const r = await fetch(`/api/monitors/${id}/check`, { method: "POST" });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        setError(data.error ?? "check failed");
      }
      await loadMonitors();
      if (id === selected) await loadDetail(id);
    } finally {
      setBusy(null);
    }
  }

  /**
   * Poll for due monitors and run them.
   *
   * A dashboard that only checks when a human presses a button is a dashboard
   * that reports whether the site was up when you last looked. Polling /api/checks/due
   * makes the app actually monitor while the tab is open, and the endpoint is
   * idempotent so polling faster than a monitor's interval does nothing extra.
   */
  useEffect(() => {
    async function tick() {
      try {
        const r = await fetch("/api/checks/due", { method: "POST" });
        if (!r.ok) return;
        const { due } = await r.json();
        if (!Array.isArray(due) || due.length === 0) return;
        for (const id of due.slice(0, 10)) {
          await fetch(`/api/monitors/${id}/check`, { method: "POST" });
        }
        await loadMonitors();
        if (selected !== null) await loadDetail(selected);
      } catch {
        /* polling must never crash the page */
      }
    }

    tick();
    pollRef.current = setInterval(tick, 15000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, loadMonitors, loadDetail]);

  async function createMonitor() {
    setError(null);
    const r = await fetch("/api/monitors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        url,
        interval_seconds: intervalSec,
        expected_status: expected,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create monitor");
      return;
    }
    setName("");
    setUrl("");
    setShowForm(false);
    await loadMonitors();
    setSelected(data.monitor.id);
  }

  async function togglePause(m: Monitor) {
    await fetch(`/api/monitors/${m.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: !m.paused }),
    });
    await loadMonitors();
  }

  async function remove(m: Monitor) {
    if (!confirm(`Delete "${m.name}" and its history?`)) return;
    await fetch(`/api/monitors/${m.id}`, { method: "DELETE" });
    if (selected === m.id) setSelected(null);
    await loadMonitors();
  }

  const detail = useMemo(
    () => monitors.find((m) => m.id === selected) ?? null,
    [monitors, selected]
  );

  const uptime = useMemo(() => {
    const rows = monitors.filter((m) => m.checks_24h > 0);
    if (!rows.length) return null;
    const total = rows.reduce((n, m) => n + m.checks_24h, 0);
    const ok = rows.reduce((n, m) => n + m.ok_24h, 0);
    return total ? (ok / total) * 100 : null;
  }, [monitors]);

  const down = monitors.filter((m) => m.last_ok === 0).length;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Uptime Kuma Lite
        </span>

        <span data-testid="overall-uptime" className="text-xs text-slate-400">
          24h uptime:{" "}
          <strong className="text-white">
            {uptime === null ? "—" : uptime.toFixed(1) + "%"}
          </strong>
        </span>

        <span
          data-testid="down-count"
          className={`text-xs ${down > 0 ? "text-red-400" : "text-emerald-400"}`}
        >
          {down > 0 ? `${down} down` : "all up"}
        </span>

        <button
          data-testid="new-monitor"
          onClick={() => setShowForm((v) => !v)}
          className="ml-auto rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-200 hover:bg-[#27334a]"
        >
          <Plus size={13} className="inline" /> Add monitor
        </button>
      </header>

      {error ? (
        <div className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-1.5 text-xs text-red-300">
          <AlertTriangle size={12} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      {showForm ? (
        <div
          data-testid="monitor-form"
          className="flex shrink-0 flex-wrap items-end gap-2 border-b border-line bg-panel px-4 py-2"
        >
          <label className="text-[10px] uppercase tracking-wider text-slate-500">
            Name
            <input
              data-testid="form-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-0.5 block w-40 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200"
            />
          </label>
          <label className="text-[10px] uppercase tracking-wider text-slate-500">
            URL
            <input
              data-testid="form-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com"
              className="mt-0.5 block w-64 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
            />
          </label>
          <label className="text-[10px] uppercase tracking-wider text-slate-500">
            Every (s)
            <input
              data-testid="form-interval"
              type="number"
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
              className="mt-0.5 block w-20 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200"
            />
          </label>
          <label className="text-[10px] uppercase tracking-wider text-slate-500">
            Expect
            <input
              data-testid="form-expected"
              type="number"
              value={expected}
              onChange={(e) => setExpected(Number(e.target.value))}
              className="mt-0.5 block w-20 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200"
            />
          </label>
          <button
            data-testid="form-submit"
            onClick={createMonitor}
            className="rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
          >
            Create
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {monitors.length === 0 ? (
            <div className="mt-16 text-center text-sm text-slate-500">
              <Activity size={28} className="mx-auto mb-2 opacity-40" />
              No monitors yet. Add one to start checking.
            </div>
          ) : (
            <ul data-testid="monitor-list" className="space-y-1.5">
              {monitors.map((m) => {
                const pct = m.checks_24h ? (m.ok_24h / m.checks_24h) * 100 : null;
                const isDown = m.last_ok === 0;
                return (
                  <li
                    key={m.id}
                    data-testid={`monitor-${m.id}`}
                    className={`flex items-center gap-2 rounded border px-3 py-2 ${
                      selected === m.id
                        ? "border-[#4f9dff] bg-[#161c28]"
                        : "border-line bg-panel"
                    }`}
                  >
                    {m.last_ok === null ? (
                      <Clock size={15} className="text-slate-500" />
                    ) : isDown ? (
                      <XCircle size={15} className="text-red-400" />
                    ) : (
                      <CheckCircle2 size={15} className="text-emerald-400" />
                    )}

                    <button
                      data-testid={`open-monitor-${m.id}`}
                      onClick={() => setSelected(m.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-sm text-slate-100">
                        {m.name}
                        {m.paused ? (
                          <span className="ml-2 rounded bg-[#1e2635] px-1 text-[10px] text-slate-400">
                            paused
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[10px] text-slate-500">
                        {m.url}
                      </div>
                    </button>

                    <div className="hidden text-right text-[10px] text-slate-500 sm:block">
                      <div>every {m.interval_seconds}s</div>
                      <div>
                        {m.last_ms !== null ? `${m.last_ms} ms` : "never checked"}
                      </div>
                    </div>

                    <div className="w-16 text-right">
                      <div
                        data-testid={`uptime-${m.id}`}
                        className={`text-xs ${
                          pct === null
                            ? "text-slate-600"
                            : pct >= 99
                              ? "text-emerald-400"
                              : pct >= 90
                                ? "text-amber-400"
                                : "text-red-400"
                        }`}
                      >
                        {pct === null ? "—" : pct.toFixed(1) + "%"}
                      </div>
                      <div className="text-[9px] text-slate-600">
                        {m.checks_24h} checks
                      </div>
                    </div>

                    <button
                      aria-label="Check now"
                      data-testid={`check-${m.id}`}
                      onClick={() => runCheck(m.id)}
                      disabled={busy === m.id}
                      className="text-slate-500 hover:text-white disabled:opacity-40"
                    >
                      <RefreshCw
                        size={13}
                        className={busy === m.id ? "animate-spin" : ""}
                      />
                    </button>
                    <button
                      aria-label={m.paused ? "Resume" : "Pause"}
                      data-testid={`pause-${m.id}`}
                      onClick={() => togglePause(m)}
                      className="text-slate-500 hover:text-amber-400"
                    >
                      {m.paused ? <Play size={13} /> : <Pause size={13} />}
                    </button>
                    <button
                      aria-label="Delete monitor"
                      data-testid={`delete-${m.id}`}
                      onClick={() => remove(m)}
                      className="text-slate-500 hover:text-red-400"
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </main>

        {detail ? (
          <aside className="flex w-80 shrink-0 flex-col border-l border-line bg-panel">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs text-slate-400">
              <span className="truncate">{detail.name}</span>
              <button
                aria-label="Close"
                className="ml-auto text-slate-600 hover:text-slate-300"
                onClick={() => setSelected(null)}
              >
                <X size={13} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Recent checks
              </h3>
              <ul data-testid="check-list" className="mb-4 space-y-0.5">
                {checks.length === 0 ? (
                  <li className="text-xs text-slate-600">No checks yet.</li>
                ) : null}
                {checks.slice(0, 30).map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center gap-1.5 rounded bg-[#0f131a] px-2 py-0.5 text-[11px]"
                  >
                    {c.ok ? (
                      <CheckCircle2 size={10} className="text-emerald-400" />
                    ) : (
                      <XCircle size={10} className="text-red-400" />
                    )}
                    <span className="font-mono text-slate-400">{c.status || "—"}</span>
                    <span className="text-slate-500">{c.response_ms}ms</span>
                    {c.error ? (
                      <span className="truncate text-red-400/80">{c.error}</span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-slate-600">
                      {c.checked_at.slice(11, 19)}
                    </span>
                  </li>
                ))}
              </ul>

              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Incidents
              </h3>
              <ul data-testid="incident-list" className="space-y-1">
                {incidents.length === 0 ? (
                  <li className="text-xs text-slate-600">None recorded.</li>
                ) : null}
                {incidents.map((i) => (
                  <li
                    key={i.id}
                    className={`rounded border px-2 py-1 text-[11px] ${
                      i.ended_at
                        ? "border-line text-slate-400"
                        : "border-red-900 bg-red-950/30 text-red-300"
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <AlertTriangle size={10} />
                      {i.ended_at ? "resolved" : "ongoing"}
                      <span className="ml-auto text-slate-600">
                        {i.started_at.slice(5, 16)}
                      </span>
                    </div>
                    <div className="truncate text-slate-500">{i.cause}</div>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
