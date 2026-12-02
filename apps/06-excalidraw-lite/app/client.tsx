"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Square,
  Circle,
  Diamond,
  Minus,
  ArrowRight,
  Type,
  Trash2,
  Save,
  Plus,
  X,
  Undo2,
} from "lucide-react";

type Tool = "select" | "rectangle" | "ellipse" | "diamond" | "line" | "arrow" | "text";

interface Shape {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  color?: string;
}

interface BoardSummary {
  id: number;
  name: string;
  updated_at: string;
  element_count: number;
}

interface Board {
  id: number;
  name: string;
  data: Shape[];
}

const TOOLS: { key: Tool; icon: React.ReactNode; label: string }[] = [
  { key: "select", icon: <span className="text-[10px]">↖</span>, label: "Select" },
  { key: "rectangle", icon: <Square size={13} />, label: "Rectangle" },
  { key: "ellipse", icon: <Circle size={13} />, label: "Ellipse" },
  { key: "diamond", icon: <Diamond size={13} />, label: "Diamond" },
  { key: "line", icon: <Minus size={13} />, label: "Line" },
  { key: "arrow", icon: <ArrowRight size={13} />, label: "Arrow" },
  { key: "text", icon: <Type size={13} />, label: "Text" },
];

const COLORS = ["#e2e8f0", "#60a5fa", "#34d399", "#fbbf24", "#f87171", "#c084fc"];

export default function Client() {
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [active, setActive] = useState<Board | null>(null);
  const [elements, setElements] = useState<Shape[]>([]);
  const [tool, setTool] = useState<Tool>("select");
  const [colour, setColour] = useState(COLORS[0]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // drag state for the shape being drawn
  const [draft, setDraft] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const historyRef = useRef<Shape[][]>([]);
  const nameDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadBoards = useCallback(async () => {
    const r = await fetch("/api/boards", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setBoards(data.boards ?? []);
    return data.boards as BoardSummary[];
  }, []);

  const openBoard = useCallback(async (id: number) => {
    const r = await fetch(`/api/boards/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setActive({ id: data.board.id, name: data.board.name, data: data.board.data });
    setElements(data.board.data ?? []);
    setSelectedId(null);
    setDirty(false);
    historyRef.current = [];
  }, []);

  useEffect(() => {
    loadBoards().then((list) => {
      if (list.length && active === null) openBoard(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadBoards, openBoard]);

  function pushHistory() {
    historyRef.current.push(elements);
    if (historyRef.current.length > 50) historyRef.current.shift();
  }

  function undo() {
    const prev = historyRef.current.pop();
    if (!prev) return;
    setElements(prev);
    setDirty(true);
  }

  async function createBoard() {
    const r = await fetch("/api/boards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Untitled board", data: [] }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not create board");
      return;
    }
    const data = await r.json();
    await loadBoards();
    setActive({ id: data.board.id, name: data.board.name, data: [] });
    setElements([]);
    setDirty(false);
  }

  async function save() {
    if (!active) return;
    const r = await fetch(`/api/boards/${active.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: elements }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not save");
      return;
    }
    setDirty(false);
    setSavedAt(new Date().toLocaleTimeString());
    await loadBoards();
  }

  async function deleteBoard(id: number) {
    if (!confirm("Delete this board?")) return;
    await fetch(`/api/boards/${id}`, { method: "DELETE" });
    const list = await loadBoards();
    if (active?.id === id) {
      if (list.length) openBoard(list[0].id);
      else {
        setActive(null);
        setElements([]);
      }
    }
  }

  function pointFromEvent(e: React.PointerEvent<SVGSVGElement>) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.round(e.clientX - rect.left),
      y: Math.round(e.clientY - rect.top),
    };
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (!active) return;
    const { x, y } = pointFromEvent(e);

    if (tool === "select") {
      const target = (e.target as globalThis.Element).closest?.("[data-el-id]");
      const id = target?.getAttribute("data-el-id");
      setSelectedId(id ?? null);
      return;
    }

    if (tool === "text") {
      const text = prompt("Text:");
      if (!text) return;
      pushHistory();
      setElements((els) => [
        ...els,
        {
          id: `el-${Date.now()}-${Math.floor(Math.random() * 1e5)}`,
          type: "text",
          x,
          y,
          width: Math.max(40, text.length * 8),
          height: 20,
          text,
          color: colour,
        },
      ]);
      setDirty(true);
      setTool("select");
      return;
    }

    (e.target as globalThis.Element).setPointerCapture?.(e.pointerId);
    setDraft({ x1: x, y1: y, x2: x, y2: y });
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!draft) return;
    const { x, y } = pointFromEvent(e);
    setDraft({ ...draft, x2: x, y2: y });
  }

  function onPointerUp() {
    if (!draft || !active) return;
    const x = Math.min(draft.x1, draft.x2);
    const y = Math.min(draft.y1, draft.y2);
    const width = Math.abs(draft.x2 - draft.x1);
    const height = Math.abs(draft.y2 - draft.y1);

    setDraft(null);

    // A click with no drag is not a shape. Committing a 0x0 element leaves an
    // invisible object on the canvas that the user cannot select or delete, which
    // is the most confusing possible outcome.
    if (width < 3 && height < 3) return;

    pushHistory();
    setElements((els) => [
      ...els,
      {
        id: `el-${Date.now()}-${Math.floor(Math.random() * 1e5)}`,
        type: tool,
        x,
        y,
        width,
        height,
        color: colour,
      },
    ]);
    setDirty(true);
    setTool("select");
  }

  function deleteSelected() {
    if (!selectedId) return;
    pushHistory();
    setElements((els) => els.filter((el) => el.id !== selectedId));
    setSelectedId(null);
    setDirty(true);
  }

  const preview = useMemo(() => {
    if (!draft) return null;
    const x = Math.min(draft.x1, draft.x2);
    const y = Math.min(draft.y1, draft.y2);
    const w = Math.abs(draft.x2 - draft.x1);
    const h = Math.abs(draft.y2 - draft.y1);
    return { x, y, w, h };
  }, [draft]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Excalidraw Lite
        </span>

        {active ? (
          <input
            data-testid="board-name"
            value={active.name}
            onChange={(e) => {
              const name = e.target.value;
              setActive((a) => (a ? { ...a, name } : a));
              setBoards((bs) =>
                bs.map((b) => (b.id === active.id ? { ...b, name } : b))
              );

              // Save on every keystroke, debounced.
              //
              // The first version saved on blur, reading `active.name` from the
              // closure. That closure was captured before the edit, so blur
              // always wrote the OLD name back to the server -- the rename
              // appeared to work and silently reverted. Passing the value in
              // removes the stale read entirely, and debouncing means the
              // network does not see one request per character.
              if (nameDebounce.current) clearTimeout(nameDebounce.current);
              nameDebounce.current = setTimeout(async () => {
                if (active) {
                  await fetch(`/api/boards/${active.id}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name }),
                  });
                  await loadBoards();
                }
              }, 400);
            }}
            className="w-48 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-slate-200 hover:border-line focus:border-[#4f9dff] focus:outline-none"
          />
        ) : null}

        <span className="ml-auto text-[10px] text-slate-600">
          {elements.length} element{elements.length === 1 ? "" : "s"}
          {dirty ? " · unsaved" : savedAt ? ` · saved ${savedAt}` : ""}
        </span>

        <button
          data-testid="save"
          onClick={save}
          disabled={!active}
          className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-xs text-white hover:bg-[#1d4ed8] disabled:opacity-40"
        >
          <Save size={11} /> Save
        </button>
      </header>

      {error ? (
        <div className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300">
          {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-40 shrink-0 border-r border-line bg-panel p-2">
          <button
            data-testid="new-board"
            onClick={createBoard}
            className="mb-2 flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a]"
          >
            <Plus size={12} /> New board
          </button>
          <ul className="space-y-0.5">
            {boards.map((b) => (
              <li key={b.id} className="group flex items-center gap-1">
                <button
                  data-testid={`board-${b.id}`}
                  onClick={() => openBoard(b.id)}
                  className={`flex-1 truncate rounded px-1.5 py-1 text-left text-xs ${
                    active?.id === b.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  {b.name}
                  <span className="ml-1 text-[9px] text-slate-600">
                    {b.element_count}
                  </span>
                </button>
                <button
                  aria-label="Delete board"
                  className="hidden text-slate-600 group-hover:block hover:text-red-400"
                  onClick={() => deleteBoard(b.id)}
                >
                  <Trash2 size={11} />
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
            {TOOLS.map((t) => (
              <button
                key={t.key}
                data-testid={`tool-${t.key}`}
                aria-label={t.label}
                onClick={() => setTool(t.key)}
                className={`rounded p-1.5 ${
                  tool === t.key
                    ? "bg-[#2563eb] text-white"
                    : "text-slate-400 hover:bg-[#1e2635] hover:text-white"
                }`}
              >
                {t.icon}
              </button>
            ))}
            <div className="mx-1 h-4 w-px bg-line" />
            {COLORS.map((c) => (
              <button
                key={c}
                data-testid={`colour-${c.slice(1)}`}
                aria-label={`Colour ${c}`}
                onClick={() => setColour(c)}
                className={`h-4 w-4 rounded-full border ${
                  colour === c ? "border-white" : "border-transparent"
                }`}
                style={{ background: c }}
              />
            ))}
            <div className="mx-1 h-4 w-px bg-line" />
            <button
              data-testid="undo"
              onClick={undo}
              aria-label="Undo"
              className="rounded p-1.5 text-slate-400 hover:bg-[#1e2635] hover:text-white"
            >
              <Undo2 size={13} />
            </button>
            <button
              data-testid="delete-element"
              onClick={deleteSelected}
              disabled={!selectedId}
              aria-label="Delete selected"
              className="rounded p-1.5 text-slate-400 hover:bg-[#1e2635] hover:text-red-400 disabled:opacity-30"
            >
              <Trash2 size={13} />
            </button>
            {selectedId ? (
              <button
                onClick={() => setSelectedId(null)}
                className="ml-1 text-[10px] text-slate-500 hover:text-slate-300"
              >
                <X size={10} className="inline" /> deselect
              </button>
            ) : null}
          </div>

          <svg
            ref={svgRef}
            data-testid="canvas"
            className="min-h-0 flex-1 touch-none bg-[#0b0e14]"
            style={{ cursor: tool === "select" ? "default" : "crosshair" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            {/* dot grid, so the canvas reads as a drawing surface */}
            <defs>
              <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="1" cy="1" r="1" fill="#1e2635" />
              </pattern>
              {/* Referenced by every arrow element. Without this definition the
                  markerEnd attribute resolves to nothing and arrows render
                  headless -- which looks like the arrow tool is broken. */}
              <marker
                id="arrowhead"
                markerWidth="10"
                markerHeight="7"
                refX="9"
                refY="3.5"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <polygon points="0 0, 10 3.5, 0 7" fill="#94a3b8" />
              </marker>
            </defs>
            <rect width="100%" height="100%" fill="url(#grid)" />

            {elements.map((el) => (
              <ElementView
                key={el.id}
                el={el}
                selected={selectedId === el.id}
              />
            ))}

            {preview ? (
              <rect
                x={preview.x}
                y={preview.y}
                width={preview.w}
                height={preview.h}
                fill="none"
                stroke={colour}
                strokeDasharray="4 3"
              />
            ) : null}
          </svg>
        </main>
      </div>
    </div>
  );
}

function ElementView({ el, selected }: { el: Shape; selected: boolean }) {
  const stroke = el.color ?? "#e2e8f0";
  const common = {
    "data-el-id": el.id,
    stroke: selected ? "#4f9dff" : stroke,
    strokeWidth: selected ? 2.5 : 2,
    fill: "none",
    // A shape drawn with fill="none" is only clickable on its 2px outline, so
    // selecting a big rectangle meant hitting its border exactly. fill relies on
    // the painted area, which is empty. pointerEvents="all" makes the interior
    // hittable while leaving the rendering transparent -- which is what the user
    // expects when they click in the middle of a rectangle.
    pointerEvents: "all" as const,
  };

  if (el.type === "rectangle") {
    return <rect {...common} x={el.x} y={el.y} width={el.width} height={el.height} rx={4} />;
  }
  if (el.type === "ellipse") {
    return (
      <ellipse
        {...common}
        cx={el.x + el.width / 2}
        cy={el.y + el.height / 2}
        rx={el.width / 2}
        ry={el.height / 2}
      />
    );
  }
  if (el.type === "diamond") {
    const pts = [
      [el.x + el.width / 2, el.y],
      [el.x + el.width, el.y + el.height / 2],
      [el.x + el.width / 2, el.y + el.height],
      [el.x, el.y + el.height / 2],
    ]
      .map((p) => p.join(","))
      .join(" ");
    return <polygon {...common} points={pts} />;
  }
  if (el.type === "line" || el.type === "arrow") {
    return (
      <line
        {...common}
        x1={el.x}
        y1={el.y}
        x2={el.x + el.width}
        y2={el.y + el.height}
        markerEnd={el.type === "arrow" ? "url(#arrowhead)" : undefined}
      />
    );
  }
  if (el.type === "text") {
    return (
      <text
        data-el-id={el.id}
        x={el.x}
        y={el.y + 14}
        fill={stroke}
        fontSize={14}
        style={{ userSelect: "none" }}
      >
        {el.text ?? ""}
      </text>
    );
  }
  return null;
}
