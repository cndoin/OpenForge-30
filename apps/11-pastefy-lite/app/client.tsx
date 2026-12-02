"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plus,
  Copy,
  Check,
  Trash2,
  Eye,
  Lock,
  Flame,
  Clock,
  AlertTriangle,
  FileCode2,
  ArrowLeft,
} from "lucide-react";

interface PasteSummary {
  slug: string;
  title: string;
  syntax: string;
  views: number;
  created_at: string;
  expires_at: string | null;
  burn_after: number;
  bytes: number;
}

interface Paste {
  slug: string;
  title: string;
  content: string;
  syntax: string;
  views: number;
  created_at: string;
  burn_after: number;
  expires_at: string | null;
  destroyed?: boolean;
}

const SYNTAXES = [
  "text",
  "javascript",
  "typescript",
  "python",
  "rust",
  "go",
  "sql",
  "json",
  "bash",
  "html",
  "css",
  "markdown",
];

const EXPIRY_OPTIONS = [
  { label: "never", hours: null as number | null },
  { label: "1 hour", hours: 1 },
  { label: "1 day", hours: 24 },
  { label: "1 week", hours: 168 },
  { label: "1 month", hours: 720 },
];

export default function Client() {
  const [pastes, setPastes] = useState<PasteSummary[]>([]);
  const [view, setView] = useState<"list" | "new" | "paste">("list");
  const [current, setCurrent] = useState<Paste | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The slug the unlock form should retry.
   *
   * When a paste is password-protected the read is refused before any content
   * comes back, so there is nothing in `current` to identify it. A ref rather
   * than state because setting it must not trigger a render, and because the
   * unlock handler reads it in an event callback where a stale closure would
   * otherwise hand back the previous paste's slug.
   */
  const lastSlug = useRef<string | null>(null);

  const [draft, setDraft] = useState({
    title: "",
    content: "",
    syntax: "text",
    visibility: "public",
    password: "",
    expires: null as number | null,
    burn: false,
  });

  const loadList = useCallback(async () => {
    const r = await fetch("/api/pastes", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setPastes(data.pastes ?? []);
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  async function createPaste() {
    setError(null);
    const r = await fetch("/api/pastes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: draft.title,
        content: draft.content,
        syntax: draft.syntax,
        visibility: draft.visibility,
        password: draft.password,
        expires_in_hours: draft.expires,
        burn_after: draft.burn,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the paste");
      return;
    }

    // Show the new paste immediately. For a burn-after-read paste this read is the
    // ONLY read, so it must not fail -- which is why the created paste is returned
    // straight from this response rather than fetched again.
    setDraft({
      title: "",
      content: "",
      syntax: "text",
      visibility: "public",
      password: "",
      expires: null,
      burn: false,
    });
    await openPaste(data.paste.slug, draft.password || undefined);
    await loadList();
  }

  async function openPaste(slug: string, password?: string) {
    setError(null);
    setNeedsPassword(false);
    lastSlug.current = slug;
    const headers: Record<string, string> = {};
    if (password) headers["x-paste-password"] = password;

    const r = await fetch(`/api/pastes/${slug}`, { headers, cache: "no-store" });

    if (r.status === 401) {
      setNeedsPassword(true);
      setCurrent(null);
      setView("paste");
      return;
    }

    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not open that paste");
      setView("paste");
      setCurrent(null);
      return;
    }

    setCurrent(data.paste);
    setView("paste");
    setPasswordInput("");
  }

  async function deletePaste(slug: string, password?: string) {
    if (!confirm("Delete this paste?")) return;
    const headers: Record<string, string> = {};
    if (password) headers["x-paste-password"] = password;
    const r = await fetch(`/api/pastes/${slug}`, { method: "DELETE", headers });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not delete");
      return;
    }
    setCurrent(null);
    setView("list");
    await loadList();
  }

  function copyLink(slug: string) {
    const url = `${window.location.origin}/p/${slug}`;
    navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setError("clipboard is not available")
    );
  }

  const lineCount = useMemo(
    () => (current ? current.content.split("\n").length : 0),
    [current]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Pastefy Lite
        </span>

        {view !== "list" ? (
          <button
            data-testid="back"
            onClick={() => {
              setView("list");
              setCurrent(null);
              setNeedsPassword(false);
              setError(null);
            }}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft size={11} /> all pastes
          </button>
        ) : null}

        <button
          data-testid="new-paste"
          onClick={() => {
            setView("new");
            setError(null);
          }}
          className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-xs text-white hover:bg-[#1d4ed8]"
        >
          <Plus size={11} /> New paste
        </button>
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
        {view === "list" ? (
          <div className="mx-auto max-w-3xl">
            <h1 className="mb-3 text-lg font-semibold text-white">Recent pastes</h1>
            <ul data-testid="paste-list" className="space-y-1">
              {pastes.map((p) => (
                <li
                  key={p.slug}
                  data-testid={`paste-${p.slug}`}
                  className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <FileCode2 size={13} className="text-slate-500" />
                  <button
                    data-testid={`open-${p.slug}`}
                    onClick={() => openPaste(p.slug)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-sm text-slate-100">
                      {p.title || <span className="text-slate-600">untitled</span>}
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-600">
                      <span className="font-mono">{p.slug}</span>
                      <span>{p.syntax}</span>
                      <span>{Math.ceil(p.bytes / 1024)} KB</span>
                      {p.burn_after ? (
                        <span className="flex items-center gap-0.5 text-amber-400">
                          <Flame size={8} /> burn
                        </span>
                      ) : null}
                      {p.expires_at ? (
                        <span className="flex items-center gap-0.5">
                          <Clock size={8} /> {p.expires_at.slice(5, 16)}
                        </span>
                      ) : null}
                    </div>
                  </button>
                  <span className="text-[10px] text-slate-600">
                    <Eye size={9} className="mr-0.5 inline" />
                    {p.views}
                  </span>
                </li>
              ))}
              {pastes.length === 0 ? (
                <li className="py-8 text-center text-xs text-slate-600">
                  No public pastes yet.
                </li>
              ) : null}
            </ul>
          </div>
        ) : view === "new" ? (
          <div className="mx-auto max-w-3xl">
            <input
              data-testid="paste-title"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="Title (optional)"
              className="mb-2 w-full bg-transparent text-lg font-semibold text-white placeholder:text-slate-600 focus:outline-none"
            />

            <textarea
              data-testid="paste-content"
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              placeholder="Paste something..."
              rows={16}
              className="mb-2 w-full resize-none rounded border border-line bg-[#0a0d13] p-3 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-[#4f9dff] focus:outline-none"
            />

            <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
              <label className="flex items-center gap-1 text-slate-500">
                syntax
                <select
                  data-testid="paste-syntax"
                  value={draft.syntax}
                  onChange={(e) => setDraft({ ...draft, syntax: e.target.value })}
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-slate-300"
                >
                  {SYNTAXES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1 text-slate-500">
                visibility
                <select
                  data-testid="paste-visibility"
                  value={draft.visibility}
                  onChange={(e) =>
                    setDraft({ ...draft, visibility: e.target.value })
                  }
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-slate-300"
                >
                  <option value="public">public</option>
                  <option value="unlisted">unlisted</option>
                  <option value="private">private</option>
                </select>
              </label>

              <label className="flex items-center gap-1 text-slate-500">
                expires
                <select
                  data-testid="paste-expiry"
                  value={String(draft.expires)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      expires: e.target.value === "null" ? null : Number(e.target.value),
                    })
                  }
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-slate-300"
                >
                  {EXPIRY_OPTIONS.map((o) => (
                    <option key={String(o.hours)} value={String(o.hours)}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1 text-slate-400">
                <input
                  type="checkbox"
                  data-testid="paste-burn"
                  checked={draft.burn}
                  onChange={(e) => setDraft({ ...draft, burn: e.target.checked })}
                  className="accent-[#4f9dff]"
                />
                <Flame size={10} /> burn after read
              </label>
            </div>

            {draft.visibility === "private" ? (
              <input
                data-testid="paste-password"
                type="password"
                value={draft.password}
                onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                placeholder="Password required to view"
                className="mb-2 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
              />
            ) : null}

            <div className="flex items-center gap-2">
              <button
                data-testid="create-paste"
                onClick={createPaste}
                className="rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
              >
                Create paste
              </button>
              <span className="text-[10px] text-slate-600">
                {draft.content.length} characters
              </span>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl">
            {needsPassword ? (
              <div className="mx-auto mt-16 max-w-xs text-center">
                <Lock size={24} className="mx-auto mb-3 opacity-40" />
                <p className="mb-2 text-sm text-slate-400">
                  This paste is password protected.
                </p>
                <input
                  data-testid="view-password"
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const slug = window.location.pathname.split("/p/")[1] ?? "";
                      if (slug) openPaste(slug, passwordInput);
                    }
                  }}
                  className="mb-2 w-full rounded border border-line bg-[#0e1219] px-2 py-1.5 text-center text-sm text-slate-200"
                  placeholder="password"
                />
                <button
                  data-testid="unlock-paste"
                  onClick={async () => {
                    // the address bar is the source of truth when the paste was
                    // opened by URL; the ref covers the in-app path where a 401
                    // arrives before any content identifies the paste
                    const fromUrl = window.location.pathname.split("/p/")[1];
                    const slug = fromUrl || lastSlug.current;
                    if (slug) await openPaste(slug, passwordInput);
                  }}
                  className="w-full rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
                >
                  Unlock
                </button>
              </div>
            ) : current ? (
              <div>
                <div className="mb-2 flex items-center gap-2">
                  <h2
                    data-testid="view-title"
                    className="min-w-0 flex-1 truncate text-lg font-semibold text-white"
                  >
                    {current.title || "untitled"}
                  </h2>
                  <span className="font-mono text-[10px] text-slate-500">
                    /p/{current.slug}
                  </span>
                  <button
                    data-testid="copy-link"
                    onClick={() => copyLink(current.slug)}
                    className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
                  >
                    {copied ? <Check size={10} /> : <Copy size={10} />}
                    {copied ? "copied" : "copy link"}
                  </button>
                  <button
                    aria-label="Delete paste"
                    data-testid="delete-paste"
                    onClick={() => deletePaste(current.slug)}
                    className="text-slate-600 hover:text-red-400"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>

                {current.destroyed ? (
                  <div
                    data-testid="burned-banner"
                    className="mb-2 flex items-center gap-1 rounded border border-amber-900 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-300"
                  >
                    <Flame size={10} /> This paste has been destroyed. Reloading will
                    not bring it back.
                  </div>
                ) : null}

                <div className="mb-1 flex items-center gap-3 text-[10px] text-slate-600">
                  <span>{current.syntax}</span>
                  <span>{lineCount} lines</span>
                  <span>
                    <Eye size={9} className="mr-0.5 inline" />
                    {current.views}
                  </span>
                  <span>{current.created_at.slice(0, 16)}</span>
                  {current.expires_at ? (
                    <span className="flex items-center gap-0.5">
                      <Clock size={9} /> expires {current.expires_at.slice(0, 16)}
                    </span>
                  ) : null}
                </div>

                <pre
                  data-testid="paste-body"
                  className="overflow-x-auto rounded border border-line bg-[#0a0d13] p-3 font-mono text-xs leading-5 text-slate-200"
                >
                  {current.content}
                </pre>
              </div>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
