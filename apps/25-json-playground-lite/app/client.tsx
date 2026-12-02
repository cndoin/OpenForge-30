"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Braces,
  Wand2,
  Minimize2,
  ArrowDownUp,
  Diff,
  Key,
  Table,
  CheckCircle2,
  Save,
  Trash2,
  AlertTriangle,
  History,
  FileJson,
  ShieldAlert,
} from "lucide-react";

type ToolId = "parse" | "format" | "minify" | "sort" | "diff" | "jwt" | "csv" | "schema" | "yaml";

interface DiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
}

interface Issue {
  path: string;
  message: string;
}

interface Snippet {
  id: number;
  name: string;
  kind: string;
  updated_at: string;
  size: number;
}

interface HistoryRow {
  id: number;
  tool: string;
  summary: string;
  ok: number;
  created_at: string;
}

const SAMPLE = `{
  "name": "OpenForge-30",
  "version": "1.0.0",
  "apps": [
    { "slug": "notion-lite", "port": 3001, "tests": 9 },
    { "slug": "linear-lite", "port": 3002, "tests": 10 }
  ],
  "selfHosted": true,
  "license": "MIT"
}`;

export default function Client() {
  const [tool, setTool] = useState<ToolId>("format");
  const [input, setInput] = useState(SAMPLE);
  const [other, setOther] = useState("");
  const [schema, setSchema] = useState("");
  const [indent, setIndent] = useState(2);

  const [output, setOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState<{ line?: number; column?: number } | null>(null);
  const [diff, setDiff] = useState<DiffEntry[] | null>(null);
  const [jwt, setJwt] = useState<Record<string, unknown> | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [columns, setColumns] = useState<string[] | null>(null);

  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([]);
  const [snippetName, setSnippetName] = useState("");

  const loadLibrary = useCallback(async () => {
    const r = await fetch("/api/snippets", { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    setSnippets(d.snippets ?? []);
    setHistoryRows(d.history ?? []);
  }, []);

  useEffect(() => {
    loadLibrary();
  }, [loadLibrary]);

  function reset() {
    setError(null);
    setLocation(null);
    setDiff(null);
    setJwt(null);
    setIssues(null);
    setNote(null);
    setColumns(null);
  }

  async function run(which: ToolId = tool) {
    reset();

    const payload: Record<string, unknown> = { tool: which, input, indent };

    if (which === "diff") payload.other = other;
    if (which === "schema") payload.schema = schema;

    const r = await fetch("/api/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const d = await r.json();

    if (!d.ok && d.error) {
      setError(d.error);
      if (d.line) setLocation({ line: d.line, column: d.column });
      setOutput("");
      await loadLibrary();
      return;
    }

    if (which === "diff") {
      setDiff(d.changes ?? []);
      setOutput("");
    } else if (which === "jwt") {
      setJwt(d);
      setOutput("");
    } else if (which === "schema") {
      setIssues(d.issues ?? []);
      setNote(d.note ?? null);
      setOutput("");
    } else if (which === "csv") {
      setOutput(d.csv ?? "");
      setColumns(d.columns ?? null);
    } else {
      setOutput(d.output ?? "");
    }

    await loadLibrary();
  }

  async function saveSnippet() {
    if (!input.trim()) return;
    const r = await fetch("/api/snippets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: snippetName || `${tool} snippet`,
        kind: tool === "yaml" ? "yaml" : tool === "jwt" ? "jwt" : tool === "csv" ? "csv" : "json",
        content: input,
      }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not save");
      return;
    }
    setSnippetName("");
    await loadLibrary();
  }

  async function openSnippet(id: number) {
    const r = await fetch(`/api/snippets?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    setInput(d.snippet.content);
    reset();
  }

  async function deleteSnippet(id: number) {
    await fetch(`/api/snippets?id=${id}`, { method: "DELETE" });
    await loadLibrary();
  }

  const TOOLS: { id: ToolId; label: string; icon: typeof Braces }[] = [
    { id: "format", label: "Format", icon: Wand2 },
    { id: "minify", label: "Minify", icon: Minimize2 },
    { id: "sort", label: "Sort keys", icon: ArrowDownUp },
    { id: "parse", label: "Validate", icon: CheckCircle2 },
    { id: "diff", label: "Diff", icon: Diff },
    { id: "jwt", label: "JWT", icon: Key },
    { id: "csv", label: "To CSV", icon: Table },
    { id: "schema", label: "Schema", icon: FileJson },
    { id: "yaml", label: "YAML", icon: Braces },
  ];

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Braces size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          JSON Playground Lite
        </span>

        <div className="ml-3 flex flex-wrap items-center gap-1">
          {TOOLS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              data-testid={`tool-${id}`}
              onClick={() => {
                setTool(id);
                reset();
              }}
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                tool === id
                  ? "bg-[#2563eb] text-white"
                  : "bg-[#1e2635] text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon size={9} /> {label}
            </button>
          ))}
        </div>

        <button
          data-testid="run"
          onClick={() => run()}
          className="ml-auto rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
        >
          Run
        </button>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} />
          <span data-testid="error-text">{error}</span>
          {location?.line ? (
            <span data-testid="error-location" className="text-red-400">
              line {location.line}, column {location.column}
            </span>
          ) : null}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Saved
          </h3>
          <ul
            data-testid="snippet-list"
            className="mb-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {snippets.map((s) => (
              <li key={s.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`snippet-${s.id}`}
                  onClick={() => openSnippet(s.id)}
                  className="min-w-0 flex-1 rounded px-1.5 py-0.5 text-left text-[10px] text-slate-400 hover:bg-[#171c26] hover:text-slate-200"
                >
                  <span className="block truncate">{s.name}</span>
                  <span className="text-[9px] text-slate-600">{s.kind}</span>
                </button>
                <button
                  aria-label="Delete snippet"
                  data-testid={`delete-snippet-${s.id}`}
                  onClick={() => deleteSnippet(s.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {snippets.length === 0 ? (
              <li className="py-2 text-center text-[9px] text-slate-600">None saved.</li>
            ) : null}
          </ul>

          <div className="mb-2 shrink-0 space-y-1">
            <input
              data-testid="snippet-name"
              value={snippetName}
              onChange={(e) => setSnippetName(e.target.value)}
              placeholder="name"
              className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="save-snippet"
              onClick={saveSnippet}
              className="flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              <Save size={9} /> Save input
            </button>
          </div>

          <h3 className="mb-1 flex shrink-0 items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
            <History size={8} /> Recent
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {historyRows.slice(0, 10).map((h) => (
              <li
                key={h.id}
                data-testid={`history-${h.id}`}
                className="flex items-center gap-1 text-[9px] text-slate-600"
              >
                <span
                  className={h.ok ? "text-emerald-600" : "text-red-600"}
                >
                  {h.ok ? "ok" : "err"}
                </span>
                <span className="min-w-0 flex-1 truncate text-slate-500">
                  {h.tool} · {h.summary}
                </span>
              </li>
            ))}
          </ul>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {tool === "diff" ? (
            <div className="flex shrink-0 gap-1 border-b border-line p-2">
              <textarea
                data-testid="diff-left"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                rows={5}
                placeholder="Left JSON"
                className="min-w-0 flex-1 resize-none rounded border border-line bg-[#0e1219] p-2 font-mono text-[10px] leading-4 text-slate-300"
              />
              <textarea
                data-testid="diff-right"
                value={other}
                onChange={(e) => setOther(e.target.value)}
                rows={5}
                placeholder="Right JSON"
                className="min-w-0 flex-1 resize-none rounded border border-line bg-[#0e1219] p-2 font-mono text-[10px] leading-4 text-slate-300"
              />
            </div>
          ) : null}

          {tool === "schema" ? (
            <div className="shrink-0 border-b border-line p-2">
              <textarea
                data-testid="schema-input"
                value={schema}
                onChange={(e) => setSchema(e.target.value)}
                rows={4}
                placeholder='{"type":"object","required":["name"]}'
                className="w-full resize-none rounded border border-line bg-[#0e1219] p-2 font-mono text-[10px] leading-4 text-slate-300"
              />
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col border-r border-line">
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  {tool === "diff" ? "Left" : "Input"}
                </span>
                {tool !== "diff" ? (
                  <select
                    data-testid="indent"
                    value={indent}
                    onChange={(e) => setIndent(Number(e.target.value))}
                    className="ml-auto rounded border border-line bg-[#0e1219] px-1 py-0.5 text-[9px] text-slate-400"
                  >
                    <option value={2}>2 spaces</option>
                    <option value={4}>4 spaces</option>
                    <option value={8}>8 spaces</option>
                  </select>
                ) : null}
              </div>
              <textarea
                data-testid="input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                spellCheck={false}
                className="min-h-0 flex-1 resize-none bg-[#0b0e13] p-2 font-mono text-[11px] leading-5 text-slate-300 outline-none"
              />
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  Result
                </span>
                {columns ? (
                  <span className="text-[9px] text-slate-600">
                    {columns.length} columns
                  </span>
                ) : null}
              </div>

              <div className="min-h-0 flex-1 overflow-auto bg-[#0b0e13] p-2">
                {jwt ? (
                  <JwtView data={jwt} />
                ) : diff ? (
                  <DiffView changes={diff} />
                ) : issues ? (
                  <SchemaView issues={issues} note={note} />
                ) : output ? (
                  <pre
                    data-testid="output"
                    className="whitespace-pre-wrap font-mono text-[11px] leading-5 text-slate-300"
                  >
                    {output}
                  </pre>
                ) : (
                  <p className="text-[10px] text-slate-700">
                    Choose a tool and press Run.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DiffView({ changes }: { changes: DiffEntry[] }) {
  if (changes.length === 0) {
    return (
      <p data-testid="diff-empty" className="text-[11px] text-emerald-500">
        The two documents are structurally identical.
      </p>
    );
  }

  return (
    <ul data-testid="diff-list" className="space-y-0.5 font-mono text-[10px]">
      {changes.map((change, index) => (
        <li
          key={index}
          data-testid={`diff-${index}`}
          className={
            change.kind === "added"
              ? "text-emerald-400"
              : change.kind === "removed"
                ? "text-red-400"
                : "text-amber-400"
          }
        >
          <span className="mr-1 text-slate-600">{change.kind}</span>
          <span className="text-slate-400">{change.path}</span>
          {change.kind === "changed" ? (
            <span className="text-slate-500">
              {" "}
              {JSON.stringify(change.before)} → {JSON.stringify(change.after)}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SchemaView({ issues, note }: { issues: Issue[]; note: string | null }) {
  return (
    <div>
      {issues.length === 0 ? (
        <p data-testid="schema-valid" className="mb-2 text-[11px] text-emerald-500">
          Valid against this schema.
        </p>
      ) : (
        <ul data-testid="schema-issues" className="mb-2 space-y-0.5">
          {issues.map((issue, index) => (
            <li key={index} className="font-mono text-[10px] text-red-400">
              <span className="text-slate-400">{issue.path}</span> {issue.message}
            </li>
          ))}
        </ul>
      )}
      {note ? <p className="text-[9px] leading-4 text-slate-700">{note}</p> : null}
    </div>
  );
}

function JwtView({ data }: { data: Record<string, unknown> }) {
  const header = data.header as Record<string, unknown> | undefined;
  const payload = data.payload as Record<string, unknown> | undefined;

  return (
    <div data-testid="jwt-view" className="space-y-2">
      <div className="flex items-start gap-1 rounded border border-amber-900/50 bg-amber-950/30 px-2 py-1">
        <ShieldAlert size={11} className="mt-0.5 shrink-0 text-amber-400" />
        <p data-testid="jwt-warning" className="text-[10px] leading-4 text-amber-300">
          {String(data.warning ?? "")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[10px]">
        <span className="text-slate-500">alg</span>
        <span data-testid="jwt-alg" className="font-mono text-slate-200">
          {String(data.algorithm ?? "")}
        </span>
        {data.expired === true ? (
          <span data-testid="jwt-expired" className="rounded bg-red-950 px-1 text-red-400">
            EXPIRED
          </span>
        ) : data.expired === false ? (
          <span className="rounded bg-emerald-950 px-1 text-emerald-400">not expired</span>
        ) : (
          <span className="text-slate-600">no exp claim</span>
        )}
      </div>

      <section>
        <h4 className="mb-0.5 text-[9px] uppercase tracking-wider text-slate-600">
          Header
        </h4>
        <pre className="whitespace-pre-wrap font-mono text-[10px] leading-4 text-slate-300">
          {JSON.stringify(header, null, 2)}
        </pre>
      </section>

      <section>
        <h4 className="mb-0.5 text-[9px] uppercase tracking-wider text-slate-600">
          Payload
        </h4>
        <pre
          data-testid="jwt-payload"
          className="whitespace-pre-wrap font-mono text-[10px] leading-4 text-slate-300"
        >
          {JSON.stringify(payload, null, 2)}
        </pre>
      </section>
    </div>
  );
}
