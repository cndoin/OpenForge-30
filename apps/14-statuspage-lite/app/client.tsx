"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Wrench,
  Plus,
  Trash2,
  ChevronDown,
  Bell,
  Send,
  Activity,
} from "lucide-react";

type ComponentStatus =
  | "operational"
  | "degraded_performance"
  | "partial_outage"
  | "major_outage"
  | "under_maintenance";

interface Component {
  id: number;
  name: string;
  description: string;
  status: ComponentStatus;
  open_incidents: number;
  uptime_30d: number;
}

interface Incident {
  id: number;
  title: string;
  impact: "minor" | "major" | "critical";
  status: "investigating" | "identified" | "monitoring" | "resolved";
  body: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  components: { id: number; name: string }[];
}

interface DayStatus {
  day: string;
  status: ComponentStatus;
}

const STATUS_COLOR: Record<ComponentStatus, string> = {
  operational: "text-emerald-400",
  degraded_performance: "text-amber-400",
  partial_outage: "text-orange-400",
  major_outage: "text-red-400",
  under_maintenance: "text-sky-400",
};

const STATUS_BG: Record<ComponentStatus, string> = {
  operational: "bg-emerald-500",
  degraded_performance: "bg-amber-500",
  partial_outage: "bg-orange-500",
  major_outage: "bg-red-500",
  under_maintenance: "bg-sky-500",
};

const STATUS_LABEL: Record<ComponentStatus, string> = {
  operational: "Operational",
  degraded_performance: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  under_maintenance: "Under maintenance",
};

const IMPACT_LABEL = { minor: "Minor", major: "Major", critical: "Critical" };
const IMPACT_STYLE = {
  minor: "bg-amber-950 text-amber-300",
  major: "bg-orange-950 text-orange-300",
  critical: "bg-red-950 text-red-300",
};

const INCIDENT_LABEL = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
};

function StatusIcon({ status }: { status: ComponentStatus }) {
  const size = 13;
  if (status === "operational") return <CheckCircle2 size={size} className="text-emerald-400" />;
  if (status === "major_outage") return <XCircle size={size} className="text-red-400" />;
  if (status === "under_maintenance") return <Wrench size={size} className="text-sky-400" />;
  return <AlertTriangle size={size} className="text-amber-400" />;
}

export default function Client() {
  const [components, setComponents] = useState<Component[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [overall, setOverall] = useState<{ status: ComponentStatus; label: string }>({
    status: "operational",
    label: "All systems operational",
  });
  const [days, setDays] = useState<DayStatus[]>([]);
  const [admin, setAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [timeline, setTimeline] = useState<
    Record<number, { id: number; status: string; body: string; created_at: string }[]>
  >({});

  const [newComponent, setNewComponent] = useState("");
  const [showIncident, setShowIncident] = useState(false);
  const [incidentDraft, setIncidentDraft] = useState({
    title: "",
    impact: "minor",
    body: "",
    components: [] as number[],
  });
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);
  const [updateDraft, setUpdateDraft] = useState("");

  const load = useCallback(async () => {
    const r = await fetch("/api/status", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setComponents(data.components ?? []);
    setIncidents(data.incidents ?? []);
    setOverall(data.overall);
    setDays(data.days ?? []);
  }, []);

  useEffect(() => {
    load();
    // A status page is worth nothing if it is stale. Poll while the tab is open.
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  async function addComponent() {
    if (!newComponent.trim()) return;
    setError(null);
    const r = await fetch("/api/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newComponent.trim() }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add the component");
      return;
    }
    setNewComponent("");
    await load();
  }

  async function removeComponent(id: number) {
    if (!confirm("Remove this component?")) return;
    const r = await fetch(`/api/status?id=${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not remove it");
      return;
    }
    await load();
  }

  async function setManualStatus(id: number, status: ComponentStatus) {
    await fetch("/api/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    await load();
  }

  async function createIncident() {
    setError(null);
    const r = await fetch("/api/incidents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(incidentDraft),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the incident");
      return;
    }
    setIncidentDraft({ title: "", impact: "minor", body: "", components: [] });
    setShowIncident(false);
    await load();
  }

  async function postUpdate(incidentId: number, status?: string) {
    if (!updateDraft.trim() && !status) return;
    const body: Record<string, unknown> = { id: incidentId };
    if (updateDraft.trim()) body.body = updateDraft.trim();
    if (status) body.status = status;

    const r = await fetch("/api/incidents", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not post the update");
      return;
    }
    setUpdateDraft("");
    await load();
    await loadTimeline(incidentId);
  }

  async function loadTimeline(incidentId: number) {
    const r = await fetch(`/api/incidents?id=${incidentId}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setTimeline((t) => ({ ...t, [incidentId]: data.updates ?? [] }));
  }

  async function toggleExpand(id: number) {
    if (expanded === id) {
      setExpanded(null);
      return;
    }
    setExpanded(id);
    if (!timeline[id]) await loadTimeline(id);
  }

  async function subscribe() {
    setError(null);
    const r = await fetch("/api/subscribers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not subscribe");
      return;
    }
    setSubscribed(true);
    setEmail("");
  }

  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.resolved_at === null),
    [incidents]
  );
  const pastIncidents = useMemo(
    () => incidents.filter((i) => i.resolved_at !== null),
    [incidents]
  );

  const uptimeAvg = useMemo(() => {
    if (components.length === 0) return 100;
    return (
      components.reduce((n, c) => n + c.uptime_30d, 0) / components.length
    );
  }, [components]);

  return (
    <div className="mx-auto min-h-screen max-w-3xl px-4 py-6">
      <header className="mb-4 flex items-center gap-2">
        <Activity size={16} className="text-slate-500" />
        <span className="text-sm font-semibold text-white">Acme Status</span>
        <button
          data-testid="admin-toggle"
          onClick={() => setAdmin((v) => !v)}
          className={`ml-auto rounded px-2 py-1 text-[11px] ${
            admin ? "bg-[#1e2635] text-white" : "text-slate-500 hover:text-slate-300"
          }`}
        >
          {admin ? "viewing as admin" : "admin"}
        </button>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="mb-3 flex items-center gap-2 rounded border border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      {/* overall banner. The status comes from the API, derived from incidents. */}
      <div
        data-testid="overall-banner"
        data-status={overall.status}
        className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-3 ${
          overall.status === "operational"
            ? "bg-emerald-950/60"
            : overall.status === "major_outage"
              ? "bg-red-950/60"
              : "bg-amber-950/60"
        }`}
      >
        <StatusIcon status={overall.status} />
        <span
          data-testid="overall-label"
          className={`text-sm font-medium ${STATUS_COLOR[overall.status]}`}
        >
          {overall.label}
        </span>
        <span className="ml-auto text-[10px] text-slate-500">
          {uptimeAvg.toFixed(3)}% uptime over 30 days
        </span>
      </div>

      {/* 30-day strip */}
      <div data-testid="day-strip" className="mb-4 flex items-end gap-[2px]">
        {days.map((d) => (
          <div
            key={d.day}
            title={`${d.day}: ${STATUS_LABEL[d.status]}`}
            className={`h-6 flex-1 rounded-sm ${STATUS_BG[d.status]} opacity-80`}
          />
        ))}
      </div>

      {/* components */}
      <section className="mb-5">
        <h2 className="mb-1.5 text-[10px] uppercase tracking-wider text-slate-500">
          Components
        </h2>
        <ul data-testid="component-list" className="divide-y divide-[#1b2230] rounded border border-line bg-panel">
          {components.map((c) => (
            <li
              key={c.id}
              data-testid={`component-${c.id}`}
              className="flex items-center gap-2 px-3 py-2"
            >
              <StatusIcon status={c.status} />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-slate-100">{c.name}</div>
                {c.description ? (
                  <div className="text-[10px] text-slate-600">{c.description}</div>
                ) : null}
              </div>

              {c.open_incidents > 0 && admin ? (
                <span className="rounded bg-red-950 px-1.5 py-0.5 text-[9px] text-red-300">
                  {c.open_incidents} open
                </span>
              ) : null}

              <span className="text-[10px] text-slate-600">{c.uptime_30d.toFixed(3)}%</span>

              {admin ? (
                <>
                  <select
                    data-testid={`component-status-${c.id}`}
                    value={c.status}
                    onChange={(e) =>
                      setManualStatus(c.id, e.target.value as ComponentStatus)
                    }
                    className="rounded border border-line bg-[#0e1219] px-1 py-0.5 text-[10px] text-slate-300"
                  >
                    {Object.entries(STATUS_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <button
                    aria-label="Remove component"
                    data-testid={`remove-component-${c.id}`}
                    onClick={() => removeComponent(c.id)}
                    className="text-slate-600 hover:text-red-400"
                  >
                    <Trash2 size={11} />
                  </button>
                </>
              ) : (
                <span
                  data-testid={`component-status-text-${c.id}`}
                  className={`text-[11px] ${STATUS_COLOR[c.status]}`}
                >
                  {STATUS_LABEL[c.status]}
                </span>
              )}
            </li>
          ))}
          {components.length === 0 ? (
            <li className="px-3 py-4 text-center text-[11px] text-slate-600">
              No components yet.
            </li>
          ) : null}
        </ul>

        {admin ? (
          <div className="mt-1.5 flex gap-1">
            <input
              data-testid="new-component"
              value={newComponent}
              onChange={(e) => setNewComponent(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addComponent();
              }}
              placeholder="Component name"
              className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="add-component"
              onClick={addComponent}
              className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> Add
            </button>
          </div>
        ) : null}
      </section>

      {/* incidents */}
      <section className="mb-5">
        <div className="mb-1.5 flex items-center gap-2">
          <h2 className="text-[10px] uppercase tracking-wider text-slate-500">
            {activeIncidents.length > 0
              ? "Active incidents"
              : "No active incidents"}
          </h2>
          {admin ? (
            <button
              data-testid="new-incident"
              onClick={() => setShowIncident((v) => !v)}
              className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-0.5 text-[10px] text-white"
            >
              <Plus size={9} /> Declare incident
            </button>
          ) : null}
        </div>

        {showIncident ? (
          <div className="mb-2 rounded border border-line bg-panel p-2">
            <input
              data-testid="incident-title"
              value={incidentDraft.title}
              onChange={(e) =>
                setIncidentDraft({ ...incidentDraft, title: e.target.value })
              }
              placeholder="Something is broken"
              className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
            />
            <select
              data-testid="incident-impact"
              value={incidentDraft.impact}
              onChange={(e) =>
                setIncidentDraft({ ...incidentDraft, impact: e.target.value })
              }
              className="mb-1 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-300"
            >
              <option value="minor">Minor</option>
              <option value="major">Major</option>
              <option value="critical">Critical</option>
            </select>
            <textarea
              data-testid="incident-body"
              value={incidentDraft.body}
              onChange={(e) =>
                setIncidentDraft({ ...incidentDraft, body: e.target.value })
              }
              placeholder="What are you seeing?"
              rows={2}
              className="mb-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
            />
            <div className="mb-1 flex flex-wrap gap-1">
              {components.map((c) => (
                <label
                  key={c.id}
                  className="flex items-center gap-1 text-[10px] text-slate-400"
                >
                  <input
                    type="checkbox"
                    data-testid={`incident-component-${c.id}`}
                    checked={incidentDraft.components.includes(c.id)}
                    onChange={(e) =>
                      setIncidentDraft({
                        ...incidentDraft,
                        components: e.target.checked
                          ? [...incidentDraft.components, c.id]
                          : incidentDraft.components.filter((x) => x !== c.id),
                      })
                    }
                    className="accent-[#4f9dff]"
                  />
                  {c.name}
                </label>
              ))}
            </div>
            <button
              data-testid="submit-incident"
              onClick={createIncident}
              className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
            >
              Declare
            </button>
          </div>
        ) : null}

        <ul data-testid="incident-list" className="space-y-1">
          {[...activeIncidents, ...pastIncidents].map((inc) => (
            <li
              key={inc.id}
              data-testid={`incident-${inc.id}`}
              className="rounded border border-line bg-panel"
            >
              <button
                data-testid={`incident-toggle-${inc.id}`}
                onClick={() => toggleExpand(inc.id)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left"
              >
                <span
                  className={`rounded px-1.5 py-0.5 text-[9px] ${IMPACT_STYLE[inc.impact]}`}
                >
                  {IMPACT_LABEL[inc.impact]}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-slate-100">{inc.title}</div>
                  <div className="text-[10px] text-slate-600">
                    {INCIDENT_LABEL[inc.status]} · {inc.created_at.slice(0, 16)}
                    {inc.components.length > 0
                      ? ` · ${inc.components.map((c) => c.name).join(", ")}`
                      : ""}
                  </div>
                </div>
                <ChevronDown
                  size={12}
                  className={`text-slate-600 transition-transform ${
                    expanded === inc.id ? "rotate-180" : ""
                  }`}
                />
              </button>

              {expanded === inc.id ? (
                <div className="border-t border-line px-3 py-2">
                  <ul data-testid={`timeline-${inc.id}`} className="mb-2 space-y-1.5">
                    {(timeline[inc.id] ?? []).map((u) => (
                      <li key={u.id} className="text-[11px]">
                        <div className="flex items-center gap-2 text-[9px] text-slate-600">
                          <span className="rounded bg-[#1e2635] px-1 py-0.5 text-slate-400">
                            {INCIDENT_LABEL[u.status as keyof typeof INCIDENT_LABEL] ??
                              u.status}
                          </span>
                          {u.created_at.slice(0, 16)}
                        </div>
                        <p className="mt-0.5 text-slate-300">{u.body}</p>
                      </li>
                    ))}
                  </ul>

                  {admin && inc.resolved_at === null ? (
                    <div className="space-y-1">
                      <textarea
                        data-testid={`update-body-${inc.id}`}
                        value={updateDraft}
                        onChange={(e) => setUpdateDraft(e.target.value)}
                        placeholder="Post an update"
                        rows={2}
                        className="w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                      />
                      <div className="flex flex-wrap gap-1">
                        {(
                          ["investigating", "identified", "monitoring", "resolved"] as const
                        ).map((s) => (
                          <button
                            key={s}
                            data-testid={`set-${s}-${inc.id}`}
                            onClick={() => postUpdate(inc.id, s)}
                            className="rounded border border-line px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-slate-500 hover:text-slate-200"
                          >
                            {s === "resolved" ? (
                              <Send size={8} className="mr-0.5 inline" />
                            ) : null}
                            {INCIDENT_LABEL[s]}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
          {incidents.length === 0 ? (
            <li className="rounded border border-line bg-panel px-3 py-4 text-center text-[11px] text-slate-600">
              Nothing has gone wrong yet.
            </li>
          ) : null}
        </ul>
      </section>

      {/* subscribe */}
      <section className="rounded border border-line bg-panel p-3">
        <h2 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
          <Bell size={9} /> Subscribe to updates
        </h2>
        {subscribed ? (
          <p data-testid="subscribed" className="text-[11px] text-emerald-400">
            You are subscribed. We will email you when something changes.
          </p>
        ) : (
          <div className="flex gap-1">
            <input
              data-testid="subscribe-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="subscribe"
              onClick={subscribe}
              className="rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
            >
              Subscribe
            </button>
          </div>
        )}
        <p className="mt-1 text-[9px] text-slate-600">
          This demo records the address so the flow is real; it does not send mail.
        </p>
      </section>
    </div>
  );
}
