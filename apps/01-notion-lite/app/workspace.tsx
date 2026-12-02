"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  FileText,
  Plus,
  Search,
  Trash2,
  Check,
  X,
} from "lucide-react";

// ------------------------------------------------------------------ types
interface Page {
  id: number;
  parent_id: number | null;
  title: string;
  icon: string;
  position: number;
  updated_at: string;
}

interface Block {
  id: number;
  page_id: number;
  type: string;
  content: string;
  checked: number;
  position: number;
}

interface SearchHit {
  page_id: number;
  page_title: string;
  block_id: number | null;
  block_type: string | null;
  excerpt: string;
  matched_in: "title" | "content";
}

const BLOCK_STYLES: Record<string, string> = {
  paragraph: "text-[15px] leading-7",
  heading1: "text-3xl font-semibold leading-tight",
  heading2: "text-2xl font-semibold leading-tight",
  heading3: "text-xl font-semibold leading-tight",
  quote: "border-l-2 border-line pl-3 italic text-slate-300",
  code: "font-mono text-[13px] bg-black/50 rounded px-2 py-1",
  divider: "border-t border-line my-2",
};

const TYPE_LABEL: Record<string, string> = {
  paragraph: "Text",
  heading1: "Heading 1",
  heading2: "Heading 2",
  heading3: "Heading 3",
  bulleted: "Bulleted list",
  numbered: "Numbered list",
  todo: "To-do",
  quote: "Quote",
  code: "Code",
  divider: "Divider",
};

const CYCLE = [
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulleted",
  "numbered",
  "todo",
  "quote",
  "code",
];

export default function Workspace() {
  const [pages, setPages] = useState<Page[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [children, setChildren] = useState<Page[]>([]);
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const saveTimers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  /**
   * Monotonic counter identifying the newest load or create.
   *
   * This is the fix for a race that produced a database full of pages titled
   * "Untitledpage-1796238305903-157513": creating a page set the title, then an
   * in-flight GET resolved and set it back to "Untitled" while the user was
   * mid-word, React re-rendered the controlled input, and the rest of the
   * keystrokes were appended to the old value.
   *
   * Any response whose token is no longer current is discarded rather than
   * applied. Loads and creates share the counter so a create cannot be
   * clobbered by a load that started first.
   */
  const loadToken = useRef(0);

  // ---------------------------------------------------------------- loaders
  const loadPages = useCallback(async () => {
    const r = await fetch("/api/pages", { cache: "no-store" });
    const data = await r.json();
    const list: Page[] = data.pages ?? [];
    setPages(list);
    return list;
  }, []);

  const selectPage = useCallback(async (id: number) => {
    const token = ++loadToken.current;
    setActiveId(id);
    const r = await fetch(`/api/pages/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    if (token !== loadToken.current) return; // superseded
    setBlocks(data.blocks ?? []);
    setChildren(data.children ?? []);
    setTitle(data.page.title);
  }, []);

  // Initial mount: open the newest page, which is the one a returning user most
  // likely wants, and the one a test just created.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = await loadPages();
      if (cancelled || !list.length) return;
      const newest = [...list].sort((a, b) => b.id - a.id)[0];
      await selectPage(newest.id);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPages, selectPage]);

  // ---------------------------------------------------------------- actions
  async function createPage(parentId: number | null = null) {
    setBusy(true);
    try {
      const token = ++loadToken.current;
      const r = await fetch("/api/pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Untitled", parent_id: parentId }),
      });
      if (!r.ok) throw new Error((await r.json()).error ?? "create failed");
      const data = await r.json();
      if (token !== loadToken.current) return;

      // The POST response carries the page and its first block, so the editor is
      // fully populated with no follow-up request and no window for a stale
      // response to overwrite what the user types.
      setPages((ps) => [...ps, data.page]);
      setBlocks(data.blocks ?? []);
      setChildren([]);
      setTitle(data.page.title);
      setActiveId(data.page.id);
      if (parentId !== null) setExpanded((s) => new Set(s).add(parentId));
      await loadPages();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function deletePage(id: number) {
    if (!confirm("Delete this page and everything under it?")) return;
    const r = await fetch(`/api/pages/${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "delete failed");
      return;
    }
    const list = await loadPages();
    if (id === activeId) {
      loadToken.current++;
      if (list.length) {
        await selectPage(list[0].id);
      } else {
        setActiveId(null);
        setBlocks([]);
        setTitle("");
      }
    }
  }

  function flashSaved() {
    setSavedAt(new Date().toLocaleTimeString());
  }

  async function patchTitle(next: string) {
    // Update local state first so the controlled input never fights the user.
    setTitle(next);
    if (activeId === null) return;
    setPages((ps) => ps.map((p) => (p.id === activeId ? { ...p, title: next } : p)));
    const body = next.trim() ? { title: next } : { title: "Untitled" };
    await fetch(`/api/pages/${activeId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    flashSaved();
  }

  function queueBlockSave(blockId: number, content: string) {
    const timers = saveTimers.current;
    const existing = timers.get(blockId);
    if (existing) clearTimeout(existing);
    timers.set(
      blockId,
      setTimeout(async () => {
        await fetch(`/api/blocks/${blockId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        });
        flashSaved();
        timers.delete(blockId);
      }, 400)
    );
  }

  function editBlock(blockId: number, content: string) {
    setBlocks((bs) => bs.map((b) => (b.id === blockId ? { ...b, content } : b)));
    queueBlockSave(blockId, content);
  }

  async function setBlockType(blockId: number, type: string) {
    setBlocks((bs) => bs.map((b) => (b.id === blockId ? { ...b, type } : b)));
    await fetch(`/api/blocks/${blockId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type }),
    });
  }

  async function toggleTodo(block: Block) {
    const next = block.checked ? 0 : 1;
    setBlocks((bs) =>
      bs.map((b) => (b.id === block.id ? { ...b, checked: next } : b))
    );
    await fetch(`/api/blocks/${block.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ checked: !!next }),
    });
  }

  async function deleteBlock(blockId: number) {
    const r = await fetch(`/api/blocks/${blockId}`, { method: "DELETE" });
    const data = await r.json();
    if (data.cleared) {
      setBlocks((bs) =>
        bs.map((b) => (b.id === blockId ? { ...b, content: "", checked: 0 } : b))
      );
    } else {
      setBlocks((bs) => bs.filter((b) => b.id !== blockId));
    }
  }

  async function addBlockAfter(blockId: number | null, type = "paragraph") {
    if (activeId === null) return;
    const r = await fetch(`/api/pages/${activeId}/blocks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        blockId === null ? { type } : { type, after_block_id: blockId }
      ),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add block");
      return;
    }
    const { block } = await r.json();
    setBlocks((bs) => {
      const idx = bs.findIndex((b) => b.id === blockId);
      if (idx < 0) return [...bs, block];
      const copy = [...bs];
      copy.splice(idx + 1, 0, block);
      return copy;
    });
    setTimeout(() => {
      document.getElementById(`block-${block.id}`)?.focus();
    }, 30);
  }

  // ----------------------------------------------------------------- search
  useEffect(() => {
    if (query.trim().length === 0) {
      setHits(null);
      return;
    }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
        cache: "no-store",
      });
      if (!r.ok) return;
      const data = await r.json();
      setHits(data.hits ?? []);
    }, 220);
    return () => clearTimeout(t);
  }, [query]);

  // ------------------------------------------------------------------ tree
  const tree = useMemo(() => {
    const byParent = new Map<number | null, Page[]>();
    for (const p of pages) {
      const key = p.parent_id ?? null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(p);
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => a.position - b.position || a.id - b.id);
    }
    return byParent;
  }, [pages]);

  function renderTree(parent: number | null, depth = 0): React.ReactNode {
    const list = tree.get(parent) ?? [];
    if (!list.length) return null;
    return (
      <ul className={depth === 0 ? "space-y-0.5" : "space-y-0.5 mt-0.5"}>
        {list.map((p) => {
          const kids = tree.get(p.id) ?? [];
          const isOpen = expanded.has(p.id);
          return (
            <li key={p.id}>
              <div
                data-testid={`page-row-${p.id}`}
                className={`group flex items-center gap-1 rounded px-1.5 py-1 text-sm ${
                  p.id === activeId
                    ? "bg-[#1e2635] text-white"
                    : "text-slate-300 hover:bg-[#171c26]"
                }`}
                style={{ paddingLeft: 6 + depth * 12 }}
              >
                <button
                  aria-label={isOpen ? "Collapse" : "Expand"}
                  className="w-4 shrink-0 text-slate-500"
                  onClick={() => {
                    setExpanded((s) => {
                      const n = new Set(s);
                      if (n.has(p.id)) n.delete(p.id);
                      else n.add(p.id);
                      return n;
                    });
                  }}
                >
                  {kids.length ? (
                    isOpen ? (
                      <ChevronDown size={13} />
                    ) : (
                      <ChevronRight size={13} />
                    )
                  ) : null}
                </button>
                <button
                  data-testid={`page-link-${p.id}`}
                  className="flex-1 truncate text-left"
                  onClick={() => selectPage(p.id)}
                >
                  {p.icon ? p.icon + " " : ""}
                  {p.title || "Untitled"}
                </button>
                <button
                  aria-label="Add subpage"
                  data-testid={`add-subpage-${p.id}`}
                  className="text-slate-500 opacity-0 transition-opacity hover:text-white focus:opacity-100 group-hover:opacity-100"
                  onClick={() => createPage(p.id)}
                >
                  <Plus size={13} />
                </button>
                <button
                  aria-label="Delete page"
                  data-testid={`delete-page-${p.id}`}
                  className="text-slate-500 opacity-0 transition-opacity hover:text-red-400 focus:opacity-100 group-hover:opacity-100"
                  onClick={() => deletePage(p.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              {isOpen && kids.length ? renderTree(p.id, depth + 1) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  // ------------------------------------------------------------------- ui
  return (
    <div className="flex h-screen w-full overflow-hidden">
      <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex items-center justify-between px-3 py-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Notion Lite
          </span>
          <button
            data-testid="new-page"
            onClick={() => createPage(null)}
            disabled={busy}
            className="rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-200 hover:bg-[#27334a] disabled:opacity-50"
          >
            <Plus size={13} className="inline" /> New
          </button>
        </div>

        <div className="px-3 pb-2">
          <div className="relative">
            <Search
              size={13}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
            />
            <input
              data-testid="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search pages..."
              className="w-full rounded border border-line bg-[#0e1219] py-1.5 pl-7 pr-2 text-xs text-slate-200 placeholder:text-slate-600 focus:border-[#4f9dff] focus:outline-none"
            />
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 pb-4">
          {pages.length === 0 && !hits ? (
            <p className="px-2 py-4 text-xs text-slate-500">
              No pages yet. Create one to start writing.
            </p>
          ) : (
            renderTree(null)
          )}
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {error ? (
          <div className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-2 text-sm text-red-300">
            <X size={14} /> {error}
            <button
              className="ml-auto text-xs underline"
              onClick={() => setError(null)}
            >
              dismiss
            </button>
          </div>
        ) : null}

        {hits ? (
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="mx-auto max-w-3xl">
              <h2 className="mb-4 text-sm uppercase tracking-wider text-slate-500">
                {hits.length} result{hits.length === 1 ? "" : "s"} for “{query}”
              </h2>
              {hits.length === 0 ? (
                <p className="text-slate-400">Nothing matched.</p>
              ) : (
                <ul className="space-y-2">
                  {hits.map((h, i) => (
                    <li key={`${h.page_id}-${h.block_id ?? "t"}-${i}`}>
                      <button
                        data-testid={`search-hit-${i}`}
                        className="w-full rounded border border-line bg-panel px-3 py-2 text-left hover:border-[#4f9dff]"
                        onClick={() => {
                          setQuery("");
                          setHits(null);
                          selectPage(h.page_id);
                        }}
                      >
                        <div className="flex items-center gap-2 text-xs text-slate-500">
                          <FileText size={12} />
                          {h.page_title}
                          <span className="ml-auto rounded bg-[#1e2635] px-1.5 py-0.5">
                            {h.matched_in}
                          </span>
                        </div>
                        <div className="mt-1 truncate text-sm text-slate-200">
                          {h.excerpt || "—"}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : activeId === null ? (
          <div className="flex flex-1 items-center justify-center text-slate-500">
            <div className="text-center">
              <FileText size={32} className="mx-auto mb-3 opacity-40" />
              <p className="text-sm">Select a page, or create one.</p>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl px-10 py-10">
              <input
                data-testid="page-title"
                value={title}
                onChange={(e) => patchTitle(e.target.value)}
                className="mb-6 w-full bg-transparent text-4xl font-bold text-white placeholder:text-slate-600 focus:outline-none"
                placeholder="Untitled"
              />

              {savedAt ? (
                <div className="mb-3 flex items-center gap-1 text-[11px] text-slate-600">
                  <Check size={11} /> saved {savedAt}
                </div>
              ) : null}

              <div data-testid="blocks" className="space-y-0.5">
                {blocks.map((b, i) => (
                  <BlockRow
                    key={b.id}
                    block={b}
                    index={i}
                    onChange={(v) => editBlock(b.id, v)}
                    onTypeChange={(t) => setBlockType(b.id, t)}
                    onToggle={() => toggleTodo(b)}
                    onDelete={() => deleteBlock(b.id)}
                    onEnter={() => addBlockAfter(b.id)}
                    onFocusNext={() => {
                      const next = blocks[i + 1];
                      if (next)
                        document.getElementById(`block-${next.id}`)?.focus();
                      else addBlockAfter(b.id);
                    }}
                  />
                ))}
              </div>

              {children.length ? (
                <div className="mt-8 border-t border-line pt-4">
                  <h3 className="mb-2 text-xs uppercase tracking-wider text-slate-500">
                    Subpages
                  </h3>
                  <ul className="space-y-1">
                    {children.map((c) => (
                      <li key={c.id}>
                        <button
                          className="flex items-center gap-2 text-sm text-slate-300 hover:text-white"
                          onClick={() => {
                            setExpanded((s) => new Set(s).add(activeId));
                            selectPage(c.id);
                          }}
                        >
                          <FileText size={13} /> {c.title || "Untitled"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <button
                data-testid="add-block"
                onClick={() =>
                  addBlockAfter(blocks.length ? blocks[blocks.length - 1].id : null)
                }
                className="mt-4 flex items-center gap-1 text-xs text-slate-600 hover:text-slate-300"
              >
                <Plus size={12} /> add block
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

// --------------------------------------------------------------- block row
function BlockRow({
  block,
  index,
  onChange,
  onTypeChange,
  onToggle,
  onDelete,
  onEnter,
  onFocusNext,
}: {
  block: Block;
  index: number;
  onChange: (v: string) => void;
  onTypeChange: (t: string) => void;
  onToggle: () => void;
  onDelete: () => void;
  onEnter: () => void;
  onFocusNext: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [block.content, block.type]);

  const typeSelect = (
    <select
      aria-label="Block type"
      data-testid={`type-select-${block.id}`}
      value={block.type}
      onChange={(e) => onTypeChange(e.target.value)}
      className="rounded bg-[#1e2635] px-1 py-0.5 text-[10px] text-slate-400"
    >
      {Object.entries(TYPE_LABEL).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );

  if (block.type === "divider") {
    return (
      <div className="group relative py-1">
        <hr className="border-line" />
        <div className="absolute -top-1 right-0 hidden items-center gap-1 group-hover:flex">
          {typeSelect}
          <button
            aria-label="Delete block"
            onClick={onDelete}
            className="text-[10px] text-slate-600 hover:text-red-400"
          >
            remove
          </button>
        </div>
      </div>
    );
  }

  const marker =
    block.type === "bulleted"
      ? "•"
      : block.type === "numbered"
        ? `${index + 1}.`
        : null;

  return (
    <div className="group relative flex items-start gap-2 rounded px-1 py-0.5 hover:bg-[#12151d]">
      {block.type === "todo" ? (
        <button
          data-testid={`todo-${block.id}`}
          onClick={onToggle}
          aria-label={block.checked ? "Mark not done" : "Mark done"}
          className={`mt-[7px] flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
            block.checked
              ? "border-[#4f9dff] bg-[#4f9dff] text-black"
              : "border-slate-600"
          }`}
        >
          {block.checked ? <Check size={11} /> : null}
        </button>
      ) : marker ? (
        <span className="mt-1 w-4 shrink-0 select-none text-right text-slate-500">
          {marker}
        </span>
      ) : null}

      <textarea
        id={`block-${block.id}`}
        data-testid={`block-${block.id}`}
        ref={ref}
        rows={1}
        value={block.content}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onEnter();
          }
          if (e.key === "Tab") {
            e.preventDefault();
            const cur = CYCLE.indexOf(block.type);
            onTypeChange(CYCLE[(cur + 1) % CYCLE.length]);
          }
          if (e.key === "ArrowDown" && e.altKey) {
            e.preventDefault();
            onFocusNext();
          }
          if (
            e.key === "Backspace" &&
            block.content === "" &&
            e.currentTarget.selectionStart === 0
          ) {
            e.preventDefault();
            onDelete();
          }
        }}
        className={`w-full resize-none bg-transparent py-0.5 pr-24 text-slate-100 placeholder:text-slate-600 focus:outline-none ${
          BLOCK_STYLES[block.type] ?? BLOCK_STYLES.paragraph
        } ${block.checked ? "text-slate-500 line-through" : ""}`}
        placeholder={block.type === "paragraph" ? "Type something..." : ""}
      />

      <div className="absolute right-1 top-0.5 hidden items-center gap-1 group-hover:flex">
        {typeSelect}
        <button
          aria-label="Delete block"
          onClick={onDelete}
          className="text-slate-600 hover:text-red-400"
        >
          <Trash2 size={12} />
        </button>
      </div>
    </div>
  );
}
