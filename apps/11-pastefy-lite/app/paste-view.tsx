"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Lock, Flame, ArrowLeft, Eye } from "lucide-react";

/**
 * Direct link view: /p/<slug>.
 *
 * Separate from the workspace page because a shared paste link must open the
 * paste, not a list. It reads the same API, so the password gate and the
 * burn-after-read rule behave identically either way -- a second implementation
 * here is how those two paths would drift apart.
 */
export default function PasteView({ slug }: { slug: string }) {
  const [paste, setPaste] = useState<{
    title: string;
    content: string;
    syntax: string;
    views: number;
    created_at: string;
    destroyed?: boolean;
  } | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load(pw?: string) {
    setError(null);
    const headers: Record<string, string> = {};
    if (pw) headers["x-paste-password"] = pw;

    const r = await fetch(`/api/pastes/${slug}`, { headers, cache: "no-store" });

    if (r.status === 401) {
      setNeedsPassword(true);
      setPaste(null);
      return;
    }

    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not open that paste");
      setPaste(null);
      return;
    }

    setNeedsPassword(false);
    setPaste(data.paste);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  return (
    <div className="mx-auto min-h-screen max-w-3xl px-4 py-8">
      <Link
        href="/"
        className="mb-4 flex w-fit items-center gap-1 text-xs text-slate-500 hover:text-slate-300"
      >
        <ArrowLeft size={11} /> Pastefy Lite
      </Link>

      {error ? (
        <div
          data-testid="error-banner"
          className="rounded border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300"
        >
          {error}
        </div>
      ) : needsPassword ? (
        <div className="mx-auto mt-16 max-w-xs text-center">
          <Lock size={24} className="mx-auto mb-3 opacity-40" />
          <p className="mb-2 text-sm text-slate-400">
            This paste is password protected.
          </p>
          <input
            data-testid="view-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") load(password);
            }}
            className="mb-2 w-full rounded border border-line bg-[#0e1219] px-2 py-1.5 text-center text-sm text-slate-200"
            placeholder="password"
          />
          <button
            data-testid="unlock-paste"
            onClick={() => load(password)}
            className="w-full rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
          >
            Unlock
          </button>
        </div>
      ) : paste ? (
        <>
          <h1
            data-testid="view-title"
            className="mb-1 text-xl font-semibold text-white"
          >
            {paste.title || "untitled"}
          </h1>
          <div className="mb-2 flex items-center gap-3 text-[10px] text-slate-600">
            <span className="font-mono">{slug}</span>
            <span>{paste.syntax}</span>
            <span>
              <Eye size={9} className="mr-0.5 inline" />
              {paste.views}
            </span>
            <span>{paste.created_at.slice(0, 16)}</span>
          </div>

          {paste.destroyed ? (
            <div
              data-testid="burned-banner"
              className="mb-2 flex items-center gap-1 rounded border border-amber-900 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-300"
            >
              <Flame size={10} /> This paste has been destroyed and will not be shown
              again.
            </div>
          ) : null}

          <pre
            data-testid="paste-body"
            className="overflow-x-auto rounded border border-line bg-[#0a0d13] p-3 font-mono text-xs leading-5 text-slate-200"
          >
            {paste.content}
          </pre>
        </>
      ) : (
        <p className="text-sm text-slate-500">Loading...</p>
      )}
    </div>
  );
}
