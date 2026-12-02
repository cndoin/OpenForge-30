"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileSignature,
  Plus,
  Trash2,
  ArrowLeft,
  AlertTriangle,
  Check,
  Circle,
  Send,
  XCircle,
} from "lucide-react";

type FieldType = "signature" | "initials" | "date" | "text";

interface Template {
  id: number;
  name: string;
  body: string;
  field_count: number;
  envelope_count: number;
}

interface EnvelopeSummary {
  id: number;
  title: string;
  status: string;
  template_name: string;
  total: number;
  signed: number;
  created_at: string;
  completed_at: string | null;
}

interface SignField {
  id: number;
  role: string;
  label: string;
  field_type: FieldType;
  value: string;
  signed_at: string | null;
}

interface EnvelopeDetail {
  envelope: {
    id: number;
    title: string;
    status: string;
    template_body: string;
    template_name: string;
    completed_at: string | null;
  };
  fields: SignField[];
  events: { id: number; kind: string; detail: string; created_at: string }[];
  progress: { signed: number; total: number; percent: number };
  roles: string[];
}

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-amber-950 text-amber-300",
  completed: "bg-emerald-950 text-emerald-300",
  declined: "bg-red-950 text-red-300",
};

export default function Client() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [envelopes, setEnvelopes] = useState<EnvelopeSummary[]>([]);
  const [detail, setDetail] = useState<EnvelopeDetail | null>(null);
  const [activeRole, setActiveRole] = useState("");
  const [values, setValues] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"envelopes" | "templates">("envelopes");

  const [draft, setDraft] = useState({
    name: "",
    body: "",
    fields: [
      { role: "Client", label: "Client signature", field_type: "signature" as FieldType },
      { role: "Provider", label: "Provider signature", field_type: "signature" as FieldType },
    ],
  });
  const [showDraft, setShowDraft] = useState(false);

  const load = useCallback(async () => {
    const [t, e] = await Promise.all([
      fetch("/api/templates", { cache: "no-store" }),
      fetch("/api/envelopes", { cache: "no-store" }),
    ]);
    if (t.ok) setTemplates((await t.json()).templates ?? []);
    if (e.ok) setEnvelopes((await e.json()).envelopes ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function openEnvelope(id: number) {
    const r = await fetch(`/api/envelopes?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data: EnvelopeDetail = await r.json();
    setDetail(data);
    setActiveRole(data.roles[0] ?? "");
    setValues({});
  }

  async function createTemplate() {
    setError(null);
    const r = await fetch("/api/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the template");
      return;
    }
    setDraft({
      name: "",
      body: "",
      fields: [
        { role: "Client", label: "Client signature", field_type: "signature" },
        { role: "Provider", label: "Provider signature", field_type: "signature" },
      ],
    });
    setShowDraft(false);
    await load();
  }

  async function startEnvelope(templateId: number) {
    setError(null);
    const r = await fetch("/api/envelopes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template_id: templateId }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not start the envelope");
      return;
    }
    await load();
    await openEnvelope(data.envelope.id);
  }

  async function sign(field: SignField) {
    if (!detail) return;
    setError(null);

    const r = await fetch(`/api/envelopes/${detail.envelope.id}/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        field_id: field.id,
        role: activeRole,
        // a date field gets today's date rather than an empty box, because the
        // whole point of the field is to record when it was signed
        value:
          values[field.id] ??
          (field.field_type === "date"
            ? new Date().toISOString().slice(0, 10)
            : ""),
      }),
    });

    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not sign");
      await openEnvelope(detail.envelope.id);
      return;
    }

    await openEnvelope(detail.envelope.id);
    await load();
  }

  async function decline() {
    if (!detail) return;
    const reason = prompt("Reason for declining?") ?? "";
    const r = await fetch("/api/envelopes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: detail.envelope.id,
        action: "decline",
        reason,
      }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not decline");
      return;
    }
    await openEnvelope(detail.envelope.id);
    await load();
  }

  const myFields = useMemo(
    () => (detail ? detail.fields.filter((f) => f.role === activeRole) : []),
    [detail, activeRole]
  );
  const myRemaining = useMemo(
    () => myFields.filter((f) => !f.signed_at).length,
    [myFields]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <FileSignature size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          DocuSeal Lite
        </span>

        {detail ? (
          <button
            data-testid="back"
            onClick={() => {
              setDetail(null);
              setError(null);
            }}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft size={11} /> all envelopes
          </button>
        ) : (
          <div className="ml-2 flex gap-1">
            {(["envelopes", "templates"] as const).map((t) => (
              <button
                key={t}
                data-testid={`tab-${t}`}
                onClick={() => setTab(t)}
                className={`rounded px-2 py-1 text-xs capitalize ${
                  tab === t ? "bg-[#1e2635] text-white" : "text-slate-500"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        )}

        <span data-testid="envelope-count" className="ml-auto text-[10px] text-slate-500">
          {envelopes.length} envelope{envelopes.length === 1 ? "" : "s"}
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

      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        {detail ? (
          <div className="mx-auto max-w-2xl">
            <div className="mb-2 flex items-center gap-2">
              <h2 data-testid="detail-title" className="text-lg font-semibold text-white">
                {detail.envelope.title}
              </h2>
              <span
                data-testid="detail-status"
                className={`rounded px-2 py-0.5 text-[10px] ${STATUS_STYLE[detail.envelope.status]}`}
              >
                {detail.envelope.status}
              </span>
              <span className="ml-auto text-[10px] text-slate-600">
                {detail.progress.signed}/{detail.progress.total}
              </span>
              {detail.envelope.status === "pending" ? (
                <button
                  data-testid="decline"
                  onClick={decline}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                >
                  <XCircle size={9} /> decline
                </button>
              ) : null}
            </div>

            <div className="mb-3 h-1 rounded bg-[#1e2635]">
              <div
                data-testid="progress-bar"
                className="h-1 rounded bg-emerald-500 transition-all"
                style={{ width: `${detail.progress.percent}%` }}
              />
            </div>

            <div className="mb-3 whitespace-pre-wrap rounded border border-line bg-white p-4 font-serif text-[12px] leading-6 text-slate-900">
              {detail.envelope.template_body}
            </div>

            <div className="mb-2 flex items-center gap-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-600">
                signing as
              </span>
              {detail.roles.map((r) => (
                <button
                  key={r}
                  data-testid={`role-${r}`}
                  onClick={() => {
                    setActiveRole(r);
                    setValues({});
                    setError(null);
                  }}
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    activeRole === r
                      ? "bg-[#2563eb] text-white"
                      : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  {r}
                </button>
              ))}
              <span data-testid="my-remaining" className="ml-auto text-[10px] text-slate-600">
                {myRemaining} left for you
              </span>
            </div>

            <ul data-testid="field-list" className="space-y-1">
              {myFields.map((f) => (
                <li
                  key={f.id}
                  data-testid={`field-${f.id}`}
                  className={`rounded border px-2 py-1.5 ${
                    f.signed_at
                      ? "border-emerald-900/60 bg-emerald-950/20"
                      : "border-line bg-panel"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {f.signed_at ? (
                      <Check size={12} className="text-emerald-400" />
                    ) : (
                      <Circle size={12} className="text-slate-600" />
                    )}
                    <span className="flex-1 text-[11px] text-slate-300">
                      {f.label}
                      <span className="ml-1 text-[9px] text-slate-600">
                        {f.field_type}
                      </span>
                    </span>

                    {f.signed_at ? (
                      <span
                        data-testid={`signed-value-${f.id}`}
                        className="font-mono text-[11px] text-emerald-300"
                      >
                        {f.value}
                        <span className="ml-1 text-[9px] text-slate-600">
                          {f.signed_at.slice(0, 16)}
                        </span>
                      </span>
                    ) : (
                      <div className="flex items-center gap-1">
                        <input
                          data-testid={`field-input-${f.id}`}
                          type={f.field_type === "date" ? "date" : "text"}
                          value={values[f.id] ?? ""}
                          onChange={(e) =>
                            setValues((v) => ({ ...v, [f.id]: e.target.value }))
                          }
                          placeholder={
                            f.field_type === "initials"
                              ? "AB"
                              : f.field_type === "date"
                                ? ""
                                : "type your name"
                          }
                          className="w-32 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-200 placeholder:text-slate-600"
                        />
                        <button
                          data-testid={`sign-${f.id}`}
                          onClick={() => sign(f)}
                          className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-0.5 text-[10px] text-white hover:bg-[#1d4ed8]"
                        >
                          <Send size={8} /> Sign
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>

            {detail.envelope.status === "completed" ? (
              <div
                data-testid="completed-banner"
                className="mt-3 flex items-center gap-2 rounded border border-emerald-900 bg-emerald-950/30 px-2 py-1.5 text-[11px] text-emerald-300"
              >
                <Check size={12} /> All parties have signed. The document is
                complete.
              </div>
            ) : null}

            <section className="mt-3 rounded border border-line bg-panel p-2">
              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Audit trail
              </h3>
              <ul data-testid="events" className="space-y-0.5">
                {detail.events.map((e) => (
                  <li key={e.id} className="flex gap-2 text-[10px] text-slate-500">
                    <span className="w-24 text-slate-600">
                      {e.created_at.slice(0, 19)}
                    </span>
                    <span className="w-16 text-slate-400">{e.kind}</span>
                    <span className="flex-1 truncate">{e.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        ) : tab === "templates" ? (
          <div className="mx-auto max-w-2xl">
            <div className="mb-2 flex items-center gap-2">
              <h1 className="text-sm text-slate-300">Templates</h1>
              <button
                data-testid="new-template"
                onClick={() => setShowDraft((v) => !v)}
                className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
              >
                <Plus size={10} /> New template
              </button>
            </div>

            {showDraft ? (
              <div className="mb-2 rounded border border-line bg-panel p-2">
                <input
                  data-testid="template-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Service agreement"
                  className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                />
                <textarea
                  data-testid="template-body"
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  placeholder="The document text the signer will read"
                  rows={5}
                  className="mb-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                />
                <div className="mb-1 space-y-1">
                  {draft.fields.map((f, i) => (
                    <div key={i} className="flex gap-1">
                      <input
                        data-testid={`field-role-${i}`}
                        value={f.role}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            fields: draft.fields.map((x, j) =>
                              j === i ? { ...x, role: e.target.value } : x
                            ),
                          })
                        }
                        placeholder="Role"
                        className="w-24 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-200"
                      />
                      <input
                        data-testid={`field-label-${i}`}
                        value={f.label}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            fields: draft.fields.map((x, j) =>
                              j === i ? { ...x, label: e.target.value } : x
                            ),
                          })
                        }
                        placeholder="Label"
                        className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-200"
                      />
                      <select
                        data-testid={`field-type-${i}`}
                        value={f.field_type}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            fields: draft.fields.map((x, j) =>
                              j === i
                                ? { ...x, field_type: e.target.value as FieldType }
                                : x
                            ),
                          })
                        }
                        className="rounded border border-line bg-[#0e1219] px-1 py-0.5 text-[10px] text-slate-300"
                      >
                        <option value="signature">signature</option>
                        <option value="initials">initials</option>
                        <option value="date">date</option>
                        <option value="text">text</option>
                      </select>
                    </div>
                  ))}
                </div>
                <div className="flex gap-1">
                  <button
                    onClick={() =>
                      setDraft({
                        ...draft,
                        fields: [
                          ...draft.fields,
                          { role: "Witness", label: "Witness signature", field_type: "signature" },
                        ],
                      })
                    }
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-slate-300"
                  >
                    + field
                  </button>
                  <button
                    data-testid="create-template"
                    onClick={createTemplate}
                    className="ml-auto rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                  >
                    Create
                  </button>
                </div>
              </div>
            ) : null}

            <ul data-testid="template-list" className="space-y-1">
              {templates.map((t) => (
                <li
                  key={t.id}
                  data-testid={`template-${t.id}`}
                  className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <FileSignature size={12} className="text-slate-500" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-slate-100">{t.name}</div>
                    <div className="text-[10px] text-slate-600">
                      {t.field_count} fields · {t.envelope_count} envelopes
                    </div>
                  </div>
                  <button
                    data-testid={`use-template-${t.id}`}
                    onClick={() => startEnvelope(t.id)}
                    className="rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                  >
                    start
                  </button>
                  <button
                    aria-label="Delete template"
                    data-testid={`delete-template-${t.id}`}
                    onClick={async () => {
                      if (!confirm("Delete this template and its envelopes?")) return;
                      await fetch(`/api/templates?id=${t.id}`, { method: "DELETE" });
                      await load();
                    }}
                    className="text-slate-600 hover:text-red-400"
                  >
                    <Trash2 size={10} />
                  </button>
                </li>
              ))}
              {templates.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-slate-600">
                  No templates yet.
                </li>
              ) : null}
            </ul>
          </div>
        ) : (
          <div className="mx-auto max-w-2xl">
            <h1 className="mb-2 text-sm text-slate-300">Envelopes</h1>
            <ul data-testid="envelope-list" className="space-y-1">
              {envelopes.map((e) => (
                <li
                  key={e.id}
                  data-testid={`envelope-${e.id}`}
                  className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <button
                    data-testid={`open-envelope-${e.id}`}
                    onClick={() => openEnvelope(e.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-sm text-slate-100">{e.title}</div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-600">
                      <span className={`rounded px-1.5 ${STATUS_STYLE[e.status]}`}>
                        {e.status}
                      </span>
                      <span>
                        {e.signed}/{e.total} signed
                      </span>
                      <span>{e.template_name}</span>
                    </div>
                  </button>
                  <button
                    aria-label="Delete envelope"
                    data-testid={`delete-envelope-${e.id}`}
                    onClick={async () => {
                      if (!confirm("Delete this envelope?")) return;
                      await fetch(`/api/envelopes?id=${e.id}`, { method: "DELETE" });
                      await load();
                    }}
                    className="text-slate-600 hover:text-red-400"
                  >
                    <Trash2 size={10} />
                  </button>
                </li>
              ))}
              {envelopes.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-slate-600">
                  Start one from a template.
                </li>
              ) : null}
            </ul>
          </div>
        )}
      </main>
    </div>
  );
}
