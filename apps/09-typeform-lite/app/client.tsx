"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Trash2,
  Save,
  Eye,
  BarChart3,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  Check,
  Send,
} from "lucide-react";

type QuestionType =
  | "short_text"
  | "long_text"
  | "email"
  | "number"
  | "single_choice"
  | "multi_choice"
  | "rating"
  | "yes_no";

interface FormRow {
  id: number;
  slug: string;
  title: string;
  description: string;
  published: number;
  question_count: number;
  response_count: number;
}

interface Question {
  id: number;
  type: QuestionType;
  label: string;
  required: number;
  options: string[];
  position: number;
}

interface DraftQuestion {
  key: string;
  type: QuestionType;
  label: string;
  required: boolean;
  options: string[];
}

interface SummaryRow {
  question_id: number;
  label: string;
  type: QuestionType;
  answered: number;
  counts: { value: string; n: number }[];
}

const TYPE_LABEL: Record<QuestionType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  number: "Number",
  single_choice: "Single choice",
  multi_choice: "Multiple choice",
  rating: "Rating 1-5",
  yes_no: "Yes / no",
};

const NEEDS_OPTIONS: QuestionType[] = ["single_choice", "multi_choice"];

function newKey(): string {
  return `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export default function Client() {
  const [forms, setForms] = useState<FormRow[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [draft, setDraft] = useState<DraftQuestion[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [published, setPublished] = useState(false);
  const [responses, setResponses] = useState<
    { id: number; answers: Record<string, unknown>; submitted_at: string }[]
  >([]);
  const [summary, setSummary] = useState<SummaryRow[]>([]);
  const [tab, setTab] = useState<"build" | "responses" | "fill">("build");
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [newForm, setNewForm] = useState({ slug: "", title: "" });

  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [submitted, setSubmitted] = useState(false);

  const loadForms = useCallback(async () => {
    const r = await fetch("/api/forms", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setForms(data.forms ?? []);
    return data.forms as FormRow[];
  }, []);

  const loadForm = useCallback(async (id: number) => {
    const r = await fetch(`/api/forms/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setTitle(data.form.title);
    setDescription(data.form.description);
    setPublished(data.form.published === 1);
    setDraft(
      (data.questions as Question[]).map((q) => ({
        key: `existing-${q.id}`,
        type: q.type,
        label: q.label,
        required: q.required === 1,
        options: q.options,
      }))
    );
    setAnswers({});
    setSubmitted(false);
  }, []);

  const loadResponses = useCallback(async (id: number) => {
    const r = await fetch(`/api/forms/${id}/responses`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setResponses(data.responses ?? []);
    setSummary(data.summary ?? []);
  }, []);

  useEffect(() => {
    loadForms().then((list) => {
      if (list.length && activeId === null) setActiveId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadForms]);

  useEffect(() => {
    if (activeId !== null) {
      loadForm(activeId);
      loadResponses(activeId);
    }
  }, [activeId, loadForm, loadResponses]);

  const activeForm = useMemo(
    () => forms.find((f) => f.id === activeId) ?? null,
    [forms, activeId]
  );

  async function createForm() {
    setError(null);
    const r = await fetch("/api/forms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newForm),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create form");
      return;
    }
    setNewForm({ slug: "", title: "" });
    await loadForms();
    setActiveId(data.form.id);
  }

  function addQuestion(type: QuestionType) {
    setDraft((qs) => [
      ...qs,
      {
        key: newKey(),
        type,
        label: "",
        required: false,
        options: NEEDS_OPTIONS.includes(type) ? ["Option 1", "Option 2"] : [],
      },
    ]);
  }

  function move(qi: number, delta: number) {
    setDraft((qs) => {
      const next = [...qs];
      const j = qi + delta;
      if (j < 0 || j >= next.length) return qs;
      [next[qi], next[j]] = [next[j], next[qi]];
      return next;
    });
  }

  async function saveForm() {
    if (activeId === null) return;
    setError(null);

    const bad = draft.findIndex((q) => !q.label.trim());
    if (bad >= 0) {
      setError(`question ${bad + 1} needs a label`);
      return;
    }

    const r = await fetch(`/api/forms/${activeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        questions: draft.map((q) => ({
          type: q.type,
          label: q.label,
          required: q.required,
          options: q.options,
        })),
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not save questions");
      return;
    }

    await fetch(`/api/forms/${activeId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, description, published }),
    });

    await loadForm(activeId);
    await loadForms();
    setSavedAt(new Date().toLocaleTimeString());
  }

  async function submitPublic() {
    if (!activeForm) return;
    setError(null);
    const r = await fetch(`/api/f/${activeForm.slug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not submit");
      return;
    }
    setSubmitted(true);
    await loadResponses(activeForm.id);
    await loadForms();
  }

  async function deleteForm(id: number) {
    if (!confirm("Delete this form and all its responses?")) return;
    await fetch(`/api/forms/${id}`, { method: "DELETE" });
    const list = await loadForms();
    if (activeId === id) {
      setActiveId(list.length ? list[0].id : null);
      setDraft([]);
      setTitle("");
    }
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Typeform Lite
        </span>

        {activeForm ? (
          <span className="font-mono text-[10px] text-slate-500">
            /f/{activeForm.slug}
          </span>
        ) : null}

        <div className="ml-auto flex items-center gap-1">
          {(["build", "responses", "fill"] as const).map((t) => (
            <button
              key={t}
              data-testid={`tab-${t}`}
              onClick={() => {
                setTab(t);
                if (t === "responses" && activeId !== null) loadResponses(activeId);
              }}
              className={`rounded px-2 py-1 text-xs capitalize ${
                tab === t ? "bg-[#1e2635] text-white" : "text-slate-500 hover:text-slate-200"
              }`}
            >
              {t === "responses" ? (
                <BarChart3 size={10} className="mr-1 inline" />
              ) : t === "fill" ? (
                <Eye size={10} className="mr-1 inline" />
              ) : null}
              {t}
            </button>
          ))}
        </div>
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
        <aside className="w-44 shrink-0 border-r border-line bg-panel p-2">
          <div className="mb-2 space-y-1">
            <input
              data-testid="new-form-slug"
              value={newForm.slug}
              onChange={(e) => setNewForm({ ...newForm, slug: e.target.value })}
              placeholder="my-survey"
              className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <input
              data-testid="new-form-title"
              value={newForm.title}
              onChange={(e) => setNewForm({ ...newForm, title: e.target.value })}
              placeholder="Customer survey"
              className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="create-form"
              onClick={createForm}
              className="flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> New form
            </button>
          </div>

          <ul className="space-y-0.5">
            {forms.map((f) => (
              <li key={f.id} className="group flex items-center gap-1">
                <button
                  data-testid={`form-${f.id}`}
                  onClick={() => {
                    setActiveId(f.id);
                    setTab("build");
                  }}
                  className={`flex-1 truncate rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === f.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  {f.title}
                  <span className="ml-1 text-[9px] text-slate-600">
                    {f.response_count}
                  </span>
                </button>
                <button
                  aria-label="Delete form"
                  className="hidden text-slate-600 group-hover:block hover:text-red-400"
                  onClick={() => deleteForm(f.id)}
                >
                  <Trash2 size={10} />
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {!activeForm ? (
            <p className="text-sm text-slate-500">
              Create a form to get started.
            </p>
          ) : tab === "build" ? (
            <div className="mx-auto max-w-2xl">
              <input
                data-testid="form-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mb-1 w-full bg-transparent text-xl font-semibold text-white focus:outline-none"
              />
              <textarea
                data-testid="form-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Description shown above the form"
                rows={2}
                className="mb-3 w-full resize-none bg-transparent text-xs text-slate-400 placeholder:text-slate-600 focus:outline-none"
              />

              <div data-testid="questions" className="space-y-1.5">
                {draft.map((q, i) => (
                  <div
                    key={q.key}
                    data-testid={`question-${i}`}
                    className="rounded border border-line bg-panel p-2"
                  >
                    <div className="mb-1 flex items-center gap-1">
                      <span className="text-[10px] text-slate-600">{i + 1}</span>
                      <select
                        data-testid={`qtype-${i}`}
                        value={q.type}
                        onChange={(e) => {
                          const type = e.target.value as QuestionType;
                          setDraft((qs) =>
                            qs.map((x, j) =>
                              j === i
                                ? {
                                    ...x,
                                    type,
                                    options: NEEDS_OPTIONS.includes(type)
                                      ? x.options.length >= 2
                                        ? x.options
                                        : ["Option 1", "Option 2"]
                                      : [],
                                  }
                                : x
                            )
                          );
                        }}
                        className="rounded bg-[#1e2635] px-1 py-0.5 text-[10px] text-slate-300"
                      >
                        {Object.entries(TYPE_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>

                      <label className="flex items-center gap-1 text-[10px] text-slate-500">
                        <input
                          type="checkbox"
                          data-testid={`qrequired-${i}`}
                          checked={q.required}
                          onChange={(e) =>
                            setDraft((qs) =>
                              qs.map((x, j) =>
                                j === i ? { ...x, required: e.target.checked } : x
                              )
                            )
                          }
                          className="accent-[#4f9dff]"
                        />
                        required
                      </label>

                      <div className="ml-auto flex items-center gap-0.5">
                        <button
                          aria-label="Move up"
                          onClick={() => move(i, -1)}
                          className="text-slate-600 hover:text-slate-300"
                        >
                          <ArrowUp size={10} />
                        </button>
                        <button
                          aria-label="Move down"
                          onClick={() => move(i, 1)}
                          className="text-slate-600 hover:text-slate-300"
                        >
                          <ArrowDown size={10} />
                        </button>
                        <button
                          aria-label="Delete question"
                          onClick={() =>
                            setDraft((qs) => qs.filter((_, j) => j !== i))
                          }
                          className="text-slate-600 hover:text-red-400"
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                    </div>

                    <input
                      data-testid={`qlabel-${i}`}
                      value={q.label}
                      onChange={(e) =>
                        setDraft((qs) =>
                          qs.map((x, j) =>
                            j === i ? { ...x, label: e.target.value } : x
                          )
                        )
                      }
                      placeholder="Question"
                      className="w-full rounded bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none"
                    />

                    {NEEDS_OPTIONS.includes(q.type) ? (
                      <div className="mt-1 space-y-0.5">
                        {q.options.map((o, oi) => (
                          <div key={oi} className="flex items-center gap-1">
                            <span className="text-[9px] text-slate-600">•</span>
                            <input
                              value={o}
                              onChange={(e) =>
                                setDraft((qs) =>
                                  qs.map((x, j) =>
                                    j === i
                                      ? {
                                          ...x,
                                          options: x.options.map((oo, k) =>
                                            k === oi ? e.target.value : oo
                                          ),
                                        }
                                      : x
                                  )
                                )
                              }
                              className="flex-1 rounded bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-300"
                            />
                            <button
                              aria-label="Remove option"
                              onClick={() =>
                                setDraft((qs) =>
                                  qs.map((x, j) =>
                                    j === i
                                      ? {
                                          ...x,
                                          options: x.options.filter(
                                            (_, k) => k !== oi
                                          ),
                                        }
                                      : x
                                  )
                                )
                              }
                              className="text-slate-600 hover:text-red-400"
                            >
                              <Trash2 size={8} />
                            </button>
                          </div>
                        ))}
                        <button
                          onClick={() =>
                            setDraft((qs) =>
                              qs.map((x, j) =>
                                j === i
                                  ? {
                                      ...x,
                                      options: [
                                        ...x.options,
                                        `Option ${x.options.length + 1}`,
                                      ],
                                    }
                                  : x
                              )
                            )
                          }
                          className="text-[10px] text-slate-600 hover:text-slate-300"
                        >
                          + option
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1">
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <button
                    key={k}
                    data-testid={`add-question-${k}`}
                    onClick={() => addQuestion(k as QuestionType)}
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-slate-500 hover:text-slate-300"
                  >
                    + {v}
                  </button>
                ))}
              </div>

              <div className="mt-3 flex items-center gap-2 border-t border-line pt-2">
                <label className="flex items-center gap-1 text-xs text-slate-400">
                  <input
                    type="checkbox"
                    data-testid="published"
                    checked={published}
                    onChange={(e) => setPublished(e.target.checked)}
                    className="accent-[#4f9dff]"
                  />
                  published
                </label>
                <button
                  data-testid="save-form"
                  onClick={saveForm}
                  className="flex items-center gap-1 rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
                >
                  <Save size={11} /> Save form
                </button>
                {savedAt ? (
                  <span className="flex items-center gap-1 text-[10px] text-slate-600">
                    <Check size={10} /> saved {savedAt}
                  </span>
                ) : null}
              </div>
            </div>
          ) : tab === "fill" ? (
            <div className="mx-auto max-w-xl">
              {submitted ? (
                <div
                  data-testid="thanks"
                  className="rounded border border-emerald-900 bg-emerald-950/30 p-4 text-center"
                >
                  <Check size={20} className="mx-auto mb-2 text-emerald-400" />
                  <p className="text-sm text-slate-200">Thanks for your response.</p>
                  <button
                    className="mt-2 text-xs text-slate-400 underline"
                    onClick={() => {
                      setSubmitted(false);
                      setAnswers({});
                    }}
                  >
                    submit another
                  </button>
                </div>
              ) : !published ? (
                <p className="text-sm text-slate-500">
                  This form is not published. Tick “published” in the Build tab and
                  save before filling it in.
                </p>
              ) : (
                <div data-testid="public-form" className="space-y-3">
                  <h2 className="text-lg font-semibold text-white">{title}</h2>
                  {description ? (
                    <p className="text-xs text-slate-400">{description}</p>
                  ) : null}

                  {draft.map((q) => {
                    const key = q.key.replace("existing-", "");
                    return (
                      <div key={q.key} data-testid={`answer-block-${key}`}>
                        <label className="mb-0.5 block text-xs text-slate-300">
                          {q.label}
                          {q.required ? (
                            <span className="ml-0.5 text-red-400">*</span>
                          ) : null}
                        </label>
                        <AnswerInput
                          q={q}
                          id={key}
                          value={answers[key]}
                          onChange={(v) =>
                            setAnswers((a) => ({ ...a, [key]: v }))
                          }
                        />
                      </div>
                    );
                  })}

                  <button
                    data-testid="submit-response"
                    onClick={submitPublic}
                    className="flex items-center gap-1 rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
                  >
                    <Send size={11} /> Submit
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-2xl">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="text-sm text-slate-300">
                  {responses.length} response{responses.length === 1 ? "" : "s"}
                </h2>
              </div>

              {summary.length > 0 ? (
                <div data-testid="summary" className="mb-4 space-y-1.5">
                  {summary.map((s) => (
                    <div
                      key={s.question_id}
                      data-testid={`summary-${s.question_id}`}
                      className="rounded border border-line bg-panel p-2"
                    >
                      <div className="mb-1 flex items-center gap-2 text-xs text-slate-300">
                        {s.label}
                        <span className="ml-auto text-[10px] text-slate-600">
                          {s.answered} answered
                        </span>
                      </div>
                      {s.counts.length === 0 ? (
                        <p className="text-[10px] text-slate-600">no answers</p>
                      ) : (
                        <ul className="space-y-0.5">
                          {s.counts.slice(0, 8).map((c) => {
                            const pct = s.answered
                              ? Math.round((c.n / s.answered) * 100)
                              : 0;
                            return (
                              <li key={c.value} className="flex items-center gap-2">
                                <span className="w-32 truncate text-[11px] text-slate-400">
                                  {c.value || "(blank)"}
                                </span>
                                <div className="h-2 flex-1 rounded bg-[#1e2635]">
                                  <div
                                    className="h-2 rounded bg-[#3b82f6]"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <span className="w-10 text-right text-[10px] text-slate-500">
                                  {c.n}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}

              <table
                data-testid="response-table"
                className="w-full border-collapse text-[11px]"
              >
                <thead>
                  <tr>
                    <th className="border border-line bg-panel px-2 py-1 text-left text-slate-500">
                      when
                    </th>
                    {summary.map((s) => (
                      <th
                        key={s.question_id}
                        className="border border-line bg-panel px-2 py-1 text-left text-slate-500"
                      >
                        {s.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {responses.map((r) => (
                    <tr key={r.id} data-testid={`response-${r.id}`}>
                      <td className="border border-line px-2 py-1 text-slate-600">
                        {r.submitted_at.slice(5, 16)}
                      </td>
                      {summary.map((s) => {
                        const v = r.answers[String(s.question_id)];
                        const text = Array.isArray(v)
                          ? v.join(", ")
                          : v === undefined || v === ""
                            ? "—"
                            : String(v);
                        return (
                          <td
                            key={s.question_id}
                            className="max-w-[160px] truncate border border-line px-2 py-1 text-slate-300"
                          >
                            {text}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {responses.length === 0 ? (
                    <tr>
                      <td
                        colSpan={summary.length + 1}
                        className="border border-line px-2 py-3 text-slate-600"
                      >
                        No responses yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function AnswerInput({
  q,
  id,
  value,
  onChange,
}: {
  q: DraftQuestion;
  id: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const common =
    "w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600";

  if (q.type === "long_text") {
    return (
      <textarea
        data-testid={`answer-${id}`}
        rows={3}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={common + " resize-none"}
      />
    );
  }
  if (q.type === "single_choice") {
    return (
      <select
        data-testid={`answer-${id}`}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={common}
      >
        <option value="">—</option>
        {q.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  if (q.type === "multi_choice") {
    const picked = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div data-testid={`answer-${id}`} className="space-y-0.5">
        {q.options.map((o) => (
          <label key={o} className="flex items-center gap-1.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={picked.includes(o)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...picked, o]
                    : picked.filter((p) => p !== o)
                )
              }
              className="accent-[#4f9dff]"
            />
            {o}
          </label>
        ))}
      </div>
    );
  }
  if (q.type === "rating") {
    return (
      <div data-testid={`answer-${id}`} className="flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={() => onChange(n)}
            className={`h-7 w-7 rounded border text-xs ${
              Number(value) === n
                ? "border-[#4f9dff] bg-[#2563eb] text-white"
                : "border-line text-slate-400"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    );
  }
  if (q.type === "yes_no") {
    return (
      <div data-testid={`answer-${id}`} className="flex gap-1">
        {["yes", "no"].map((v) => (
          <button
            key={v}
            onClick={() => onChange(v)}
            className={`rounded border px-3 py-1 text-xs capitalize ${
              value === v
                ? "border-[#4f9dff] bg-[#2563eb] text-white"
                : "border-line text-slate-400"
            }`}
          >
            {v}
          </button>
        ))}
      </div>
    );
  }

  return (
    <input
      data-testid={`answer-${id}`}
      type={q.type === "email" ? "email" : q.type === "number" ? "number" : "text"}
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
      className={common}
    />
  );
}
