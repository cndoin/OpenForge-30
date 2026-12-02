"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Play,
  Square,
  Plus,
  Trash2,
  Clock,
  DollarSign,
  AlertTriangle,
  Archive,
  RotateCcw,
} from "lucide-react";

interface Project {
  id: number;
  name: string;
  color: string;
  rate_cents: number;
  archived: number;
  entry_count: number;
}

interface Entry {
  id: number;
  project_id: number;
  project_name: string;
  color: string;
  description: string;
  started_at: string;
  stopped_at: string | null;
  billable: number;
  seconds: number;
  earnings_cents: number;
}

interface Totals {
  seconds: number;
  billable_seconds: number;
  earnings_cents: number;
  entry_count: number;
}

function fmt(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function fmtShort(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

function money(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  return `${negative ? "-" : ""}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}

export default function Client() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [running, setRunning] = useState<(Entry & { seconds: number }) | null>(null);
  const [totals, setTotals] = useState<Totals>({
    seconds: 0,
    billable_seconds: 0,
    earnings_cents: 0,
    entry_count: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const [newProject, setNewProject] = useState({ name: "", rate: "", color: "#3b82f6" });
  const [showNewProject, setShowNewProject] = useState(false);

  const [startDraft, setStartDraft] = useState({ project_id: "", description: "" });
  const [manual, setManual] = useState({
    project_id: "",
    description: "",
    date: new Date().toISOString().slice(0, 10),
    start: "09:00",
    end: "10:30",
  });
  const [showManual, setShowManual] = useState(false);

  const load = useCallback(async () => {
    const [p, e] = await Promise.all([
      fetch("/api/projects", { cache: "no-store" }),
      fetch("/api/entries", { cache: "no-store" }),
    ]);
    if (p.ok) setProjects((await p.json()).projects ?? []);
    if (e.ok) {
      const data = await e.json();
      setEntries(data.entries ?? []);
      setRunning(data.running ?? null);
      setTotals(data.totals);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The running timer's display is derived from the start time and the current
  // clock, refreshed here. It is a rendering concern only -- the duration the
  // server reports is what gets stored, so a backgrounded tab cannot drift.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const liveSeconds = useMemo(() => {
    if (!running) return 0;
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    tick;
    return Math.max(0, Math.floor((Date.now() - Date.parse(running.started_at)) / 1000));
  }, [running, tick]);

  async function createProject() {
    setError(null);
    const rateCents = newProject.rate.trim()
      ? Math.round(Number(newProject.rate) * 100)
      : 0;
    if (newProject.rate.trim() && (!Number.isFinite(rateCents) || rateCents < 0)) {
      setError("that rate is not a valid amount");
      return;
    }

    const r = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newProject.name,
        color: newProject.color,
        rate_cents: rateCents,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the project");
      return;
    }
    setNewProject({ name: "", rate: "", color: "#3b82f6" });
    setShowNewProject(false);
    await load();
  }

  async function startTimer() {
    setError(null);
    const r = await fetch("/api/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: Number(startDraft.project_id),
        description: startDraft.description,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not start the timer");
      await load();
      return;
    }
    setStartDraft({ project_id: "", description: "" });
    await load();
  }

  async function stopTimer() {
    setError(null);
    const r = await fetch("/api/entries", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not stop the timer");
      return;
    }
    await load();
  }

  async function addManual() {
    setError(null);

    const startIso = new Date(`${manual.date}T${manual.start}:00`).toISOString();
    const endIso = new Date(`${manual.date}T${manual.end}:00`).toISOString();

    if (Date.parse(endIso) <= Date.parse(startIso)) {
      setError("the end time must be after the start time");
      return;
    }

    const create = await fetch("/api/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: Number(manual.project_id),
        description: manual.description,
        started_at: startIso,
      }),
    });
    const created = await create.json();
    if (!create.ok) {
      setError(created.error ?? "could not create the entry");
      return;
    }

    const stop = await fetch("/api/entries", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: created.entry.id, stopped_at: endIso }),
    });
    if (!stop.ok) {
      setError((await stop.json()).error ?? "could not set the end time");
      // the entry exists but is running; stop it so the state is not confusing
      await fetch("/api/entries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      await load();
      return;
    }

    setShowManual(false);
    await load();
  }

  async function deleteEntry(id: number) {
    if (!confirm("Delete this entry?")) return;
    await fetch(`/api/entries?id=${id}`, { method: "DELETE" });
    await load();
  }

  async function archiveProject(p: Project) {
    const r = await fetch("/api/projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, archived: !p.archived }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not archive");
      return;
    }
    await load();
  }

  const activeProjects = projects.filter((p) => !p.archived);

  const byDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      const day = e.started_at.slice(0, 10);
      map.set(day, (map.get(day) ?? 0) + e.seconds);
    }
    return [...map.entries()]
      .map(([day, seconds]) => ({ day, seconds }))
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, 7);
  }, [entries]);

  const maxDay = useMemo(
    () => Math.max(1, ...byDay.map((d) => d.seconds)),
    [byDay]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Clock size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Toggl Lite
        </span>

        {running ? (
          <div
            data-testid="running-bar"
            className="ml-3 flex items-center gap-2 rounded bg-[#1e2635] px-2 py-0.5"
          >
            <span
              className="h-2 w-2 animate-pulse rounded-full"
              style={{ background: running.color }}
            />
            <span className="text-[11px] text-slate-200">{running.project_name}</span>
            {running.description ? (
              <span className="max-w-40 truncate text-[10px] text-slate-500">
                {running.description}
              </span>
            ) : null}
            <span
              data-testid="running-time"
              className="font-mono text-[11px] text-slate-100"
            >
              {fmt(liveSeconds)}
            </span>
            <button
              data-testid="stop-timer"
              onClick={stopTimer}
              className="flex items-center gap-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] text-white hover:bg-red-500"
            >
              <Square size={8} /> stop
            </button>
          </div>
        ) : (
          <span className="ml-3 text-[10px] text-slate-600">no timer running</span>
        )}

        <span className="ml-auto text-[10px] text-slate-500">
          {fmtShort(totals.seconds)} total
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
        <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            Projects
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.id} className="group flex items-center gap-1">
                <span
                  className="ml-0.5 h-2 w-2 shrink-0 rounded-full"
                  style={{ background: p.color }}
                />
                <span
                  data-testid={`project-${p.id}`}
                  className={`min-w-0 flex-1 truncate px-1 py-0.5 text-[11px] ${
                    p.archived ? "text-slate-600 line-through" : "text-slate-300"
                  }`}
                >
                  {p.name}
                </span>
                <button
                  aria-label="Archive"
                  data-testid={`archive-${p.id}`}
                  onClick={() => archiveProject(p)}
                  className="shrink-0 text-slate-600 opacity-0 group-hover:opacity-100 hover:text-slate-300"
                >
                  {p.archived ? <RotateCcw size={9} /> : <Archive size={9} />}
                </button>
              </li>
            ))}
            {projects.length === 0 ? (
              <li className="py-3 text-center text-[10px] text-slate-600">
                No projects yet.
              </li>
            ) : null}
          </ul>

          {showNewProject ? (
            <div className="mt-2 shrink-0 space-y-1 border-t border-line pt-2">
              <input
                data-testid="new-project-name"
                value={newProject.name}
                onChange={(e) =>
                  setNewProject({ ...newProject, name: e.target.value })
                }
                placeholder="Project name"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <div className="flex gap-1">
                <input
                  data-testid="new-project-rate"
                  value={newProject.rate}
                  onChange={(e) =>
                    setNewProject({ ...newProject, rate: e.target.value })
                  }
                  placeholder="rate/hr"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <input
                  type="color"
                  data-testid="new-project-color"
                  value={newProject.color}
                  onChange={(e) =>
                    setNewProject({ ...newProject, color: e.target.value })
                  }
                  className="h-6 w-8 rounded border border-line bg-[#0e1219]"
                />
              </div>
              <button
                data-testid="create-project"
                onClick={createProject}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-project-toggle"
              onClick={() => setShowNewProject(true)}
              className="mt-2 flex shrink-0 items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> New project
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          <div className="mx-auto max-w-2xl">
            {!running ? (
              <div className="mb-3 flex gap-1 rounded border border-line bg-panel p-2">
                <select
                  data-testid="start-project"
                  value={startDraft.project_id}
                  onChange={(e) =>
                    setStartDraft({ ...startDraft, project_id: e.target.value })
                  }
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                >
                  <option value="">project</option>
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="start-description"
                  value={startDraft.description}
                  onChange={(e) =>
                    setStartDraft({ ...startDraft, description: e.target.value })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") startTimer();
                  }}
                  placeholder="What are you working on?"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="start-timer"
                  onClick={startTimer}
                  className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] text-white hover:bg-emerald-500"
                >
                  <Play size={9} /> Start
                </button>
                <button
                  data-testid="manual-toggle"
                  onClick={() => setShowManual((v) => !v)}
                  className="rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-400"
                >
                  manual
                </button>
              </div>
            ) : null}

            {showManual ? (
              <div className="mb-3 rounded border border-line bg-panel p-2">
                <div className="mb-1 flex flex-wrap gap-1">
                  <select
                    data-testid="manual-project"
                    value={manual.project_id}
                    onChange={(e) =>
                      setManual({ ...manual, project_id: e.target.value })
                    }
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  >
                    <option value="">project</option>
                    {activeProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    data-testid="manual-date"
                    type="date"
                    value={manual.date}
                    onChange={(e) => setManual({ ...manual, date: e.target.value })}
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  />
                  <input
                    data-testid="manual-start"
                    type="time"
                    value={manual.start}
                    onChange={(e) => setManual({ ...manual, start: e.target.value })}
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  />
                  <input
                    data-testid="manual-end"
                    type="time"
                    value={manual.end}
                    onChange={(e) => setManual({ ...manual, end: e.target.value })}
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  />
                </div>
                <input
                  data-testid="manual-description"
                  value={manual.description}
                  onChange={(e) =>
                    setManual({ ...manual, description: e.target.value })
                  }
                  placeholder="description"
                  className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="add-manual"
                  onClick={addManual}
                  className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                >
                  Add entry
                </button>
              </div>
            ) : null}

            <div className="mb-3 grid grid-cols-3 gap-2">
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <Clock size={10} /> Tracked
                </div>
                <div data-testid="kpi-total" className="mt-0.5 text-lg font-semibold text-white">
                  {fmtShort(totals.seconds)}
                </div>
              </div>
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <Clock size={10} /> Billable
                </div>
                <div data-testid="kpi-billable" className="mt-0.5 text-lg font-semibold text-sky-400">
                  {fmtShort(totals.billable_seconds)}
                </div>
              </div>
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <DollarSign size={10} /> Earnings
                </div>
                <div data-testid="kpi-earnings" className="mt-0.5 text-lg font-semibold text-emerald-400">
                  {money(totals.earnings_cents)}
                </div>
              </div>
            </div>

            {byDay.length > 0 ? (
              <section className="mb-3 rounded border border-line bg-panel p-2">
                <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                  Last 7 days
                </h3>
                <div data-testid="day-chart" className="space-y-0.5">
                  {byDay.map((d) => (
                    <div key={d.day} className="flex items-center gap-2">
                      <span className="w-16 text-[10px] text-slate-600">{d.day.slice(5)}</span>
                      <div className="h-2 flex-1 rounded bg-[#1e2635]">
                        <div
                          className="h-2 rounded bg-[#3b82f6]"
                          style={{ width: `${(d.seconds / maxDay) * 100}%` }}
                        />
                      </div>
                      <span className="w-12 text-right text-[10px] text-slate-500">
                        {fmtShort(d.seconds)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <h2 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
              Entries
            </h2>
            <ul data-testid="entry-list" className="space-y-0.5">
              {entries.map((e) => (
                <li
                  key={e.id}
                  data-testid={`entry-${e.id}`}
                  className="group flex items-center gap-2 rounded border border-line bg-panel px-2 py-1"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: e.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] text-slate-200">
                      {e.description || (
                        <span className="text-slate-600">no description</span>
                      )}
                    </div>
                    <div className="text-[9px] text-slate-600">
                      {e.project_name} · {e.started_at.slice(0, 16).replace("T", " ")}
                      {!e.billable ? " · non-billable" : ""}
                    </div>
                  </div>
                  <span
                    data-testid={`entry-time-${e.id}`}
                    className="font-mono text-[11px] text-slate-300"
                  >
                    {fmt(e.seconds)}
                  </span>
                  {e.billable && e.earnings_cents > 0 ? (
                    <span className="w-16 text-right text-[10px] text-emerald-500">
                      {money(e.earnings_cents)}
                    </span>
                  ) : (
                    <span className="w-16" />
                  )}
                  <button
                    aria-label="Delete entry"
                    data-testid={`delete-entry-${e.id}`}
                    onClick={() => deleteEntry(e.id)}
                    className="text-slate-600 opacity-0 group-hover:opacity-100 hover:text-red-400"
                  >
                    <Trash2 size={9} />
                  </button>
                </li>
              ))}
              {entries.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-slate-600">
                  Nothing tracked yet. Start the timer above.
                </li>
              ) : null}
            </ul>
          </div>
        </main>
      </div>
    </div>
  );
}
