"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileText,
  Plus,
  Trash2,
  Search,
  AlertTriangle,
  BookOpen,
  Link2,
  ChevronRight,
  ChevronDown,
  Save,
  History,
} from "lucide-react";

interface Doc {
  id: number;
  collection_id: number | null;
  parent_id: number | null;
  title: string;
  slug: string;
  position: number;
  published: number;
  updated_at: string;
  size: number;
}

interface TreeNode {
  node: Doc;
  depth: number;
}

interface Collection {
  id: number;
  name: string;
  slug: string;
  count: number;
}

interface DocumentDetail {
  document: {
    id: number;
    title: string;
    body: string;
    collection_id: number | null;
    updated_at: string;
  };
  backlinks: { id: number; title: string; slug: string }[];
  outbound: { id: number; title: string; slug: string }[];
  revisions: { id: number; title: string; created_at: string; size: number }[];
}

interface Segment {
  type: "text" | "link";
  value: string;
}

function segmentBody(body: string): Segment[] {
  const segments: Segment[] = [];
  const re = /\[\[([^\]\n]{1,200})\]\]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(body)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", value: body.slice(lastIndex, match.index) });
    }
    segments.push({ type: "link", value: match[1].trim() });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < body.length) {
    segments.push({ type: "text", value: body.slice(lastIndex) });
  }
  return segments;
}

export default function Client() {
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionFilter, setCollectionFilter] = useState<number | null>(null);

  const [activeId, setActiveId] = useState<number | null>(null);
  const [detail, setDetail] = useState<DocumentDetail | null>(null);

  const [titleDraft, setTitleDraft] = useState("");
  const [bodyDraft, setBodyDraft] = useState("");
  const [dirty, setDirty] = useState(false);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<
    { id: number; title: string; excerpt: string }[]
  >([]);

  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());

  const [showNewCollection, setShowNewCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");

  const loadTree = useCallback(async () => {
    const params = new URLSearchParams();
    if (collectionFilter !== null) params.set("collection_id", String(collectionFilter));

    const r = await fetch(`/api/documents?${params}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setTree(data.tree ?? []);
    setDocuments(data.documents ?? []);
    setCollections(data.collections ?? []);
  }, [collectionFilter]);

  useEffect(() => {
    loadTree();
  }, [loadTree]);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/documents?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data: DocumentDetail = await r.json();
    setDetail(data);
    setTitleDraft(data.document.title);
    setBodyDraft(data.document.body);
    setDirty(false);
  }, []);

  useEffect(() => {
    if (activeId !== null) loadDetail(activeId);
    else setDetail(null);
  }, [activeId, loadDetail]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const r = await fetch(
        `/api/documents?q=${encodeURIComponent(query.trim())}`,
        { cache: "no-store" }
      );
      if (!r.ok || cancelled) return;
      const data = await r.json();
      setResults(data.results ?? []);
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  async function save() {
    if (activeId === null) return;
    setError(null);

    const r = await fetch("/api/documents", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: activeId, title: titleDraft, body: bodyDraft }),
    });

    if (!r.ok) {
      setError((await r.json()).error ?? "could not save");
      return;
    }

    setDirty(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    await loadDetail(activeId);
    await loadTree();
  }

  async function createDocument(parentId: number | null = null) {
    setError(null);
    const r = await fetch("/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Untitled",
        parent_id: parentId,
        collection_id: collectionFilter,
        body: "",
      }),
    });

    if (!r.ok) {
      setError((await r.json()).error ?? "could not create the document");
      return;
    }

    const data = await r.json();
    await loadTree();
    setActiveId(data.document.id);
  }

  async function removeDocument(id: number) {
    if (!confirm("Delete this document? Its sub-pages move up a level.")) return;
    const r = await fetch(`/api/documents?id=${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not delete");
      return;
    }
    if (activeId === id) setActiveId(null);
    await loadTree();
  }

  async function createCollection() {
    if (!newCollectionName.trim()) return;
    const r = await fetch("/api/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newCollectionName.trim() }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the collection");
      return;
    }
    setNewCollectionName("");
    setShowNewCollection(false);
    await loadTree();
  }

  /** Follow a [[wiki link]] by title, creating the page if it does not exist yet. */
  async function followLink(title: string) {
    const existing = documents.find(
      (d) =>
        d.title.toLowerCase() === title.toLowerCase() ||
        d.slug === title.toLowerCase().replace(/\s+/g, "-")
    );

    if (existing) {
      setActiveId(existing.id);
      return;
    }

    setError(null);
    const r = await fetch("/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        collection_id: collectionFilter,
        body: "",
      }),
    });

    if (!r.ok) {
      setError((await r.json()).error ?? "could not create the linked page");
      return;
    }

    const data = await r.json();
    await loadTree();
    setActiveId(data.document.id);
  }

  // Hide descendants of a collapsed node.
  const visible = useMemo(() => {
    const hidden = new Set<number>();
    const out: TreeNode[] = [];

    for (const entry of tree) {
      if (entry.node.parent_id !== null && hidden.has(entry.node.parent_id)) {
        hidden.add(entry.node.id);
        continue;
      }
      out.push(entry);
      if (collapsed.has(entry.node.id)) hidden.add(entry.node.id);
    }
    return out;
  }, [tree, collapsed]);

  const childCount = useMemo(() => {
    const map = new Map<number, number>();
    for (const d of documents) {
      if (d.parent_id !== null) {
        map.set(d.parent_id, (map.get(d.parent_id) ?? 0) + 1);
      }
    }
    return map;
  }, [documents]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <BookOpen size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Outline Lite
        </span>

        <div className="relative ml-2">
          <Search
            size={10}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            data-testid="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the wiki..."
            className="w-48 rounded border border-line bg-[#0e1219] py-1 pl-6 pr-2 text-[11px] text-slate-200 placeholder:text-slate-600"
          />
        </div>

        {saved ? (
          <span
            data-testid="saved-indicator"
            className="ml-auto flex items-center gap-1 text-[10px] text-emerald-400"
          >
            <Save size={9} /> saved
          </span>
        ) : (
          <span className="ml-auto text-[10px] text-slate-600">
            {documents.length} document{documents.length === 1 ? "" : "s"}
          </span>
        )}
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
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Collections
          </h3>
          <ul className="mb-2 shrink-0 space-y-0.5">
            <li>
              <button
                data-testid="collection-all"
                onClick={() => setCollectionFilter(null)}
                className={`w-full rounded px-1.5 py-1 text-left text-[11px] ${
                  collectionFilter === null
                    ? "bg-[#1e2635] text-white"
                    : "text-slate-400 hover:bg-[#171c26]"
                }`}
              >
                All documents
              </button>
            </li>
            {collections.map((c) => (
              <li key={c.id}>
                <button
                  data-testid={`collection-${c.id}`}
                  onClick={() => setCollectionFilter(c.id)}
                  className={`flex w-full items-center rounded px-1.5 py-1 text-[11px] ${
                    collectionFilter === c.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{c.name}</span>
                  <span className="text-[9px] text-slate-600">{c.count}</span>
                </button>
              </li>
            ))}
          </ul>

          {showNewCollection ? (
            <div className="mb-2 shrink-0 flex gap-1">
              <input
                data-testid="collection-name"
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") createCollection();
                }}
                placeholder="name"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200"
              />
              <button
                data-testid="create-collection"
                onClick={createCollection}
                className="rounded bg-[#2563eb] px-1.5 py-1 text-[10px] text-white"
              >
                +
              </button>
            </div>
          ) : (
            <button
              data-testid="new-collection-toggle"
              onClick={() => setShowNewCollection(true)}
              className="mb-2 shrink-0 text-left text-[10px] text-slate-600 hover:text-slate-300"
            >
              + new collection
            </button>
          )}

          <div className="mb-1 flex shrink-0 items-center gap-1">
            <h3 className="text-[10px] uppercase tracking-wider text-slate-500">
              Documents
            </h3>
            <button
              data-testid="new-document"
              onClick={() => createDocument(null)}
              className="ml-auto flex items-center gap-0.5 rounded bg-[#2563eb] px-1.5 py-0.5 text-[10px] text-white"
            >
              <Plus size={9} /> page
            </button>
          </div>

          <ul
            data-testid="tree"
            className="min-h-0 flex-1 overflow-y-auto text-[11px]"
          >
            {visible.map(({ node, depth }) => {
              const kids = childCount.get(node.id) ?? 0;
              const isCollapsed = collapsed.has(node.id);
              return (
                <li
                  key={node.id}
                  className="group flex items-center"
                  style={{ paddingLeft: depth * 10 }}
                >
                  {kids > 0 ? (
                    <button
                      aria-label={isCollapsed ? "Expand" : "Collapse"}
                      data-testid={`toggle-${node.id}`}
                      onClick={() =>
                        setCollapsed((prev) => {
                          const next = new Set(prev);
                          if (next.has(node.id)) next.delete(node.id);
                          else next.add(node.id);
                          return next;
                        })
                      }
                      className="shrink-0 text-slate-600 hover:text-slate-300"
                    >
                      {isCollapsed ? (
                        <ChevronRight size={9} />
                      ) : (
                        <ChevronDown size={9} />
                      )}
                    </button>
                  ) : (
                    <span className="w-[9px] shrink-0" />
                  )}

                  <button
                    data-testid={`doc-${node.id}`}
                    onClick={() => setActiveId(node.id)}
                    className={`min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left ${
                      activeId === node.id
                        ? "bg-[#1e2635] text-white"
                        : "text-slate-400 hover:bg-[#171c26]"
                    }`}
                  >
                    {node.title}
                  </button>

                  <button
                    aria-label="Delete document"
                    data-testid={`delete-doc-${node.id}`}
                    onClick={() => removeDocument(node.id)}
                    className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                  >
                    <Trash2 size={8} />
                  </button>
                </li>
              );
            })}
            {visible.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">
                No documents yet.
              </li>
            ) : null}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto">
          {results.length > 0 ? (
            <div data-testid="search-results" className="border-b border-line p-3">
              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Search results
              </h3>
              <ul className="space-y-1">
                {results.map((r) => (
                  <li key={r.id}>
                    <button
                      data-testid={`result-${r.id}`}
                      onClick={() => {
                        setActiveId(r.id);
                        setQuery("");
                      }}
                      className="w-full rounded px-2 py-1 text-left hover:bg-[#141a24]"
                    >
                      <span className="block text-[11px] text-slate-200">
                        {r.title}
                      </span>
                      <span className="block truncate text-[9px] text-slate-600">
                        {r.excerpt}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {activeId === null ? (
            <div className="mx-auto mt-16 max-w-xs text-center text-slate-600">
              <FileText size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Select a page, or create one.</p>
              <p className="mt-2 text-[10px] text-slate-700">
                Write [[double brackets]] to link another page.
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl p-4">
              <input
                data-testid="doc-title"
                value={titleDraft}
                onChange={(e) => {
                  setTitleDraft(e.target.value);
                  setDirty(true);
                }}
                className="mb-2 w-full bg-transparent text-xl font-semibold text-white outline-none"
              />

              <div className="mb-2 flex items-center gap-2 text-[10px] text-slate-600">
                <span>
                  updated {detail?.document.updated_at?.slice(0, 16).replace("T", " ")}
                </span>
                <button
                  data-testid="save"
                  onClick={save}
                  disabled={!dirty}
                  className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white disabled:opacity-40"
                >
                  <Save size={9} /> {dirty ? "save" : "saved"}
                </button>
                <button
                  data-testid="new-child"
                  onClick={() => createDocument(activeId)}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
                >
                  <Plus size={9} /> sub-page
                </button>
              </div>

              <textarea
                data-testid="doc-body"
                value={bodyDraft}
                onChange={(e) => {
                  setBodyDraft(e.target.value);
                  setDirty(true);
                }}
                placeholder="Write here. Use [[Page title]] to link."
                rows={12}
                className="mb-3 w-full resize-y rounded border border-line bg-[#0e1219] px-3 py-2 font-mono text-[12px] leading-5 text-slate-300 placeholder:text-slate-600"
              />

              <section className="mb-3 rounded border border-line bg-panel p-2">
                <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                  Preview
                </h3>
                <p
                  data-testid="preview"
                  className="whitespace-pre-wrap text-[12px] leading-5 text-slate-300"
                >
                  {segmentBody(bodyDraft).map((seg, i) =>
                    seg.type === "text" ? (
                      <span key={i}>{seg.value}</span>
                    ) : (
                      <button
                        key={i}
                        data-testid={`preview-link-${i}`}
                        onClick={() => followLink(seg.value)}
                        className="text-[#4f9dff] underline decoration-dotted hover:text-[#7db8ff]"
                      >
                        {seg.value}
                      </button>
                    )
                  )}
                </p>
              </section>

              {detail && detail.backlinks.length > 0 ? (
                <section className="mb-3 rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Link2 size={8} /> Linked from
                  </h3>
                  <ul data-testid="backlinks" className="space-y-0.5">
                    {detail.backlinks.map((b) => (
                      <li key={b.id}>
                        <button
                          onClick={() => setActiveId(b.id)}
                          className="text-[11px] text-[#4f9dff] hover:underline"
                        >
                          {b.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {detail && detail.revisions.length > 0 ? (
                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <History size={8} /> History
                  </h3>
                  <ul data-testid="revisions" className="space-y-0.5">
                    {detail.revisions.slice(0, 6).map((rev) => (
                      <li
                        key={rev.id}
                        className="flex items-center gap-2 text-[10px] text-slate-600"
                      >
                        <span>{rev.created_at.slice(0, 16).replace("T", " ")}</span>
                        <span className="min-w-0 flex-1 truncate text-slate-500">
                          {rev.title}
                        </span>
                        <span>{rev.size} bytes</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
