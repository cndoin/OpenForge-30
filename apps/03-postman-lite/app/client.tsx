"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Send,
  Trash2,
  Folder,
  Clock,
  X,
  Loader2,
  Check,
  AlertTriangle,
} from "lucide-react";

interface Collection {
  id: number;
  name: string;
  description: string;
}

interface ApiRequest {
  id: number;
  collection_id: number;
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
}

interface HistoryItem {
  id: number;
  method: string;
  url: string;
  status: number;
  duration_ms: number;
  created_at: string;
}

interface SendResult {
  status: number;
  statusText: string;
  headers: { key: string; value: string }[];
  body: string;
  truncated: boolean;
  size_bytes: number;
  duration_ms: number;
  redirected: boolean;
  url: string;
  error?: string;
  blocked?: boolean;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

const METHOD_COLOUR: Record<string, string> = {
  GET: "text-emerald-400",
  POST: "text-amber-400",
  PUT: "text-sky-400",
  PATCH: "text-violet-400",
  DELETE: "text-red-400",
  HEAD: "text-slate-400",
  OPTIONS: "text-slate-400",
};

interface HeaderRow {
  key: string;
  value: string;
  enabled: boolean;
}

export default function Client() {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [requests, setRequests] = useState<ApiRequest[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [active, setActive] = useState<ApiRequest | null>(null);

  const [method, setMethod] = useState("GET");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [bodyText, setBodyText] = useState("");
  const [bodyType, setBodyType] = useState("none");

  const [tab, setTab] = useState<"headers" | "body">("headers");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SendResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newCollection, setNewCollection] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/collections", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setCollections(data.collections ?? []);
    setRequests(data.requests ?? []);
  }, []);

  const loadHistory = useCallback(async () => {
    const r = await fetch("/api/history", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setHistory(data.history ?? []);
  }, []);

  useEffect(() => {
    load();
    loadHistory();
  }, [load, loadHistory]);

  function openRequest(r: ApiRequest) {
    setActive(r);
    setMethod(r.method);
    setUrl(r.url);
    setBodyText(r.body);
    setBodyType(r.body_type);
    setResult(null);
    setError(null);
    try {
      const parsed = JSON.parse(r.headers || "[]");
      setHeaders(
        Array.isArray(parsed)
          ? parsed.map((h: HeaderRow) => ({
              key: h.key ?? "",
              value: h.value ?? "",
              enabled: h.enabled !== false,
            }))
          : []
      );
    } catch {
      setHeaders([]);
    }
  }

  async function createCollection() {
    const name = newCollection.trim();
    if (!name) return;
    const r = await fetch("/api/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not create collection");
      return;
    }
    setNewCollection("");
    await load();
  }

  async function createRequest(collectionId: number) {
    const r = await fetch("/api/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ collection_id: collectionId, name: "New request" }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not create request");
      return;
    }
    const data = await r.json();
    await load();
    openRequest(data.request);
  }

  async function saveRequest() {
    if (!active) return;
    const r = await fetch("/api/requests", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: active.id,
        method,
        url,
        headers: JSON.stringify(headers),
        body: bodyText,
        body_type: bodyType,
      }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not save");
      return;
    }
    await load();
  }

  async function deleteRequest(id: number) {
    await fetch(`/api/requests?id=${id}`, { method: "DELETE" });
    if (active?.id === id) setActive(null);
    await load();
  }

  async function send() {
    setSending(true);
    setError(null);
    setResult(null);
    try {
      const r = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method,
          url,
          headers,
          body: bodyText,
          body_type: bodyType,
          request_id: active?.id,
        }),
      });
      const data = (await r.json()) as SendResult;
      if (!r.ok) {
        setError(data.error ?? "request failed");
        if (data.blocked) setResult(data);
      } else {
        setResult(data);
      }
      await loadHistory();
      if (active) await saveRequest();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  const prettyBody = useMemo(() => {
    if (!result?.body) return "";
    try {
      return JSON.stringify(JSON.parse(result.body), null, 2);
    } catch {
      return result.body;
    }
  }, [result]);

  const grouped = useMemo(() => {
    return collections.map((c) => ({
      collection: c,
      items: requests.filter((r) => r.collection_id === c.id),
    }));
  }, [collections, requests]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Postman Lite
        </span>
        <button
          data-testid="toggle-history"
          onClick={() => setShowHistory((v) => !v)}
          className={`ml-auto flex items-center gap-1 rounded px-2 py-1 text-xs ${
            showHistory ? "bg-[#1e2635] text-white" : "text-slate-400 hover:text-white"
          }`}
        >
          <Clock size={12} /> history ({history.length})
        </button>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-1.5 text-xs text-red-300"
        >
          <AlertTriangle size={12} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* sidebar: collections */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
          <div className="flex gap-1 p-2">
            <input
              data-testid="new-collection-input"
              value={newCollection}
              onChange={(e) => setNewCollection(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") createCollection();
              }}
              placeholder="New collection"
              className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
            />
            <button
              data-testid="new-collection"
              onClick={createCollection}
              className="rounded bg-[#1e2635] px-2 text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {grouped.length === 0 ? (
              <p className="px-2 py-3 text-xs text-slate-600">
                No collections yet.
              </p>
            ) : null}
            {grouped.map(({ collection, items }) => (
              <div key={collection.id} className="mb-3">
                <div className="flex items-center gap-1 px-1 py-1 text-xs text-slate-400">
                  <Folder size={11} /> {collection.name}
                  <button
                    aria-label="Add request"
                    data-testid={`add-request-${collection.id}`}
                    className="ml-auto text-slate-600 hover:text-white"
                    onClick={() => createRequest(collection.id)}
                  >
                    <Plus size={12} />
                  </button>
                </div>
                <ul className="space-y-0.5">
                  {items.map((r) => (
                    <li key={r.id}>
                      <div
                        className={`group flex items-center gap-1 rounded px-1.5 py-1 text-xs ${
                          active?.id === r.id
                            ? "bg-[#1e2635] text-white"
                            : "text-slate-300 hover:bg-[#171c26]"
                        }`}
                      >
                        <span
                          className={`w-11 shrink-0 font-mono text-[9px] ${
                            METHOD_COLOUR[r.method] ?? "text-slate-400"
                          }`}
                        >
                          {r.method}
                        </span>
                        <button
                          data-testid={`open-request-${r.id}`}
                          className="flex-1 truncate text-left"
                          onClick={() => openRequest(r)}
                        >
                          {r.name}
                        </button>
                        <button
                          aria-label="Delete request"
                          className="hidden text-slate-600 group-hover:block hover:text-red-400"
                          onClick={() => deleteRequest(r.id)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </aside>

        {/* main */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-line p-2">
            <select
              data-testid="method"
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className={`rounded border border-line bg-[#0e1219] px-2 py-1.5 font-mono text-xs ${
                METHOD_COLOUR[method] ?? "text-slate-300"
              }`}
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <input
              data-testid="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") send();
              }}
              placeholder="https://api.example.com/things"
              className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1.5 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-[#4f9dff] focus:outline-none"
            />

            <button
              data-testid="send"
              onClick={send}
              disabled={sending || !url.trim()}
              className="flex items-center gap-1 rounded bg-[#2563eb] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1d4ed8] disabled:opacity-40"
            >
              {sending ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Send size={12} />
              )}
              Send
            </button>
          </div>

          <div className="flex shrink-0 gap-1 border-b border-line px-2">
            {(["headers", "body"] as const).map((t) => (
              <button
                key={t}
                data-testid={`tab-${t}`}
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 text-xs capitalize ${
                  tab === t
                    ? "border-b-2 border-[#4f9dff] text-white"
                    : "text-slate-500 hover:text-slate-300"
                }`}
              >
                {t}
                {t === "headers" && headers.length ? ` (${headers.length})` : ""}
              </button>
            ))}
            <button
              data-testid="save-request"
              onClick={saveRequest}
              disabled={!active}
              className="ml-auto px-3 py-1.5 text-xs text-slate-500 hover:text-slate-200 disabled:opacity-30"
            >
              <Check size={11} className="mr-1 inline" />
              save
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {tab === "headers" ? (
              <div data-testid="headers-editor" className="space-y-1.5">
                {headers.length === 0 ? (
                  <p className="text-xs text-slate-600">
                    No headers. Add one below.
                  </p>
                ) : null}
                {headers.map((h, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={h.enabled}
                      onChange={(e) => {
                        const next = [...headers];
                        next[i] = { ...h, enabled: e.target.checked };
                        setHeaders(next);
                      }}
                      className="accent-[#4f9dff]"
                    />
                    <input
                      value={h.key}
                      placeholder="Header"
                      onChange={(e) => {
                        const next = [...headers];
                        next[i] = { ...h, key: e.target.value };
                        setHeaders(next);
                      }}
                      className="w-48 rounded border border-line bg-[#0e1219] px-2 py-1 font-mono text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      value={h.value}
                      placeholder="Value"
                      onChange={(e) => {
                        const next = [...headers];
                        next[i] = { ...h, value: e.target.value };
                        setHeaders(next);
                      }}
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 font-mono text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <button
                      aria-label="Remove header"
                      onClick={() => setHeaders(headers.filter((_, j) => j !== i))}
                      className="text-slate-600 hover:text-red-400"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <button
                  data-testid="add-header"
                  onClick={() =>
                    setHeaders([...headers, { key: "", value: "", enabled: true }])
                  }
                  className="flex items-center gap-1 text-xs text-slate-600 hover:text-slate-300"
                >
                  <Plus size={11} /> add header
                </button>
              </div>
            ) : (
              <div className="flex h-full flex-col gap-2">
                <select
                  data-testid="body-type"
                  value={bodyType}
                  onChange={(e) => setBodyType(e.target.value)}
                  className="w-40 rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-300"
                >
                  <option value="none">No body</option>
                  <option value="json">JSON</option>
                  <option value="text">Text</option>
                  <option value="form">Form</option>
                </select>
                <textarea
                  data-testid="request-body"
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  disabled={bodyType === "none"}
                  placeholder={bodyType === "none" ? "This request has no body" : "{ }"}
                  className="min-h-0 flex-1 resize-none rounded border border-line bg-[#0e1219] p-2 font-mono text-xs text-slate-200 placeholder:text-slate-600 disabled:opacity-40"
                />
              </div>
            )}
          </div>

          {/* response */}
          <div className="flex min-h-0 flex-1 flex-col border-t border-line">
            <div className="flex shrink-0 items-center gap-3 px-3 py-1.5 text-xs">
              <span className="uppercase tracking-wider text-slate-500">
                Response
              </span>
              {result ? (
                <>
                  <span
                    data-testid="response-status"
                    className={`rounded px-1.5 py-0.5 font-mono ${
                      result.status >= 200 && result.status < 300
                        ? "bg-emerald-900/40 text-emerald-300"
                        : result.status >= 300 && result.status < 400
                          ? "bg-amber-900/40 text-amber-300"
                          : "bg-red-900/40 text-red-300"
                    }`}
                  >
                    {result.status} {result.statusText}
                  </span>
                  <span className="text-slate-500">{result.duration_ms} ms</span>
                  <span className="text-slate-500">
                    {result.size_bytes} bytes
                  </span>
                  {result.truncated ? (
                    <span className="text-amber-400">truncated</span>
                  ) : null}
                  {result.redirected ? (
                    <span className="text-amber-400">
                      redirect not followed
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-slate-600">no response yet</span>
              )}
            </div>
            <pre
              data-testid="response-body"
              className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-[#080a0f] p-3 font-mono text-xs text-slate-300"
            >
              {prettyBody || (result ? "" : "")}
            </pre>
          </div>
        </main>

        {/* history panel */}
        {showHistory ? (
          <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-panel">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs text-slate-500">
              History
              <button
                data-testid="clear-history"
                className="ml-auto underline hover:text-red-400"
                onClick={async () => {
                  await fetch("/api/history", { method: "DELETE" });
                  await loadHistory();
                }}
              >
                clear
              </button>
            </div>
            <ul data-testid="history-list" className="flex-1 overflow-y-auto p-2">
              {history.map((h) => (
                <li
                  key={h.id}
                  className="mb-1 rounded border border-line px-2 py-1 text-[11px]"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono ${
                        METHOD_COLOUR[h.method] ?? "text-slate-400"
                      }`}
                    >
                      {h.method}
                    </span>
                    <span
                      className={`ml-auto font-mono ${
                        h.status >= 200 && h.status < 300
                          ? "text-emerald-400"
                          : "text-red-400"
                      }`}
                    >
                      {h.status}
                    </span>
                    <span className="text-slate-600">{h.duration_ms}ms</span>
                  </div>
                  <div className="truncate text-slate-400">{h.url}</div>
                </li>
              ))}
              {history.length === 0 ? (
                <li className="p-2 text-xs text-slate-600">
                  Nothing sent yet.
                </li>
              ) : null}
            </ul>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
