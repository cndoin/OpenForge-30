"use client";

import { useCallback, useEffect, useState } from "react";
import {
  GitBranch,
  Play,
  Save,
  Trash2,
  Download,
  AlertTriangle,
  Layers,
  Plus,
} from "lucide-react";

interface DiagramSummary {
  id: number;
  name: string;
  updated_at: string;
  size: number;
}

interface RenderResult {
  ok: boolean;
  svg?: string;
  error?: string;
  line?: number;
  diagram?: {
    direction: string;
    width: number;
    height: number;
    nodes: { id: string; label: string; shape: string; depth: number }[];
    edges: { from: string; to: string; kind: string; label: string }[];
  };
}

const SAMPLE = `flowchart TD
    client[Browser] -->|HTTPS| gateway(Rate limited gateway)
    gateway --> auth{Valid token?}
    auth -->|no| reject[401]
    auth -->|yes| api[Application]
    api --> db[(Database)]
    api --> cache((Cache))
    api -.-> queue[Job queue]
    queue ==> worker[Worker]
    gateway --> logging[Access log]
    api --> logging`;

export default function Client() {
  const [diagrams, setDiagrams] = useState<DiagramSummary[]>([]);
  const [source, setSource] = useState(SAMPLE);
  const [name, setName] = useState("");
  const [activeId, setActiveId] = useState<number | null>(null);

  const [result, setResult] = useState<RenderResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDiagrams = useCallback(async () => {
    const r = await fetch("/api/diagrams", { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    setDiagrams(d.diagrams ?? []);
  }, []);

  useEffect(() => {
    loadDiagrams();
  }, [loadDiagrams]);

  const render = useCallback(
    async (input: string, diagramId: number | null) => {
      setBusy(true);
      try {
        const r = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: input, diagram_id: diagramId }),
        });
        const d: RenderResult = await r.json();
        setResult(d);
        setError(d.ok ? null : (d.error ?? "could not render"));
      } finally {
        setBusy(false);
      }
    },
    []
  );

  useEffect(() => {
    // Render once on mount so the app is never a blank pane.
    render(SAMPLE, null);
  }, [render]);

  async function save() {
    setError(null);
    if (!source.trim()) return;

    if (activeId === null) {
      const r = await fetch("/api/diagrams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name || "Untitled diagram", source }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error ?? "could not save");
        return;
      }
      setActiveId(d.diagram.id);
      setName(d.diagram.name);
    } else {
      const r = await fetch("/api/diagrams", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: activeId, source, name: name || undefined }),
      });
      if (!r.ok) {
        setError((await r.json()).error ?? "could not save");
        return;
      }
    }

    await loadDiagrams();
  }

  async function open(id: number) {
    const r = await fetch(`/api/diagrams?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    setSource(d.diagram.source);
    setName(d.diagram.name);
    setActiveId(d.diagram.id);
    await render(d.diagram.source, d.diagram.id);
  }

  async function remove(id: number) {
    await fetch(`/api/diagrams?id=${id}`, { method: "DELETE" });
    if (activeId === id) {
      setActiveId(null);
      setName("");
    }
    await loadDiagrams();
  }

  function newDiagram() {
    setActiveId(null);
    setName("");
    setSource("flowchart TD\n    start[Start] --> end[End]");
    setResult(null);
  }

  function downloadSvg() {
    if (!result?.svg) return;
    const blob = new Blob([result.svg], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(name || "diagram").replace(/[^a-z0-9-_]+/gi, "-").toLowerCase()}.svg`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <GitBranch size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Mermaid Studio Lite
        </span>

        <input
          data-testid="diagram-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Untitled diagram"
          className="ml-2 w-44 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-200 placeholder:text-slate-600"
        />

        {result?.diagram ? (
          <span data-testid="stats" className="text-[10px] text-slate-600">
            {result.diagram.nodes.length} nodes · {result.diagram.edges.length} edges ·{" "}
            {result.diagram.direction}
          </span>
        ) : null}

        <button
          data-testid="new-diagram"
          onClick={newDiagram}
          className="ml-auto flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
        >
          <Plus size={9} /> New
        </button>
        <button
          data-testid="save"
          onClick={save}
          className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
        >
          <Save size={9} /> Save
        </button>
        <button
          data-testid="render"
          onClick={() => render(source, activeId)}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white disabled:opacity-50"
        >
          <Play size={9} /> {busy ? "rendering" : "Render"}
        </button>
        <button
          data-testid="download-svg"
          onClick={downloadSvg}
          disabled={!result?.svg}
          className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300 disabled:opacity-40"
        >
          <Download size={9} /> SVG
        </button>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} />
          <span data-testid="error-text">{error}</span>
          {result?.line ? (
            <span data-testid="error-line" className="text-red-400">
              line {result.line}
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
            Saved diagrams
          </h3>
          <ul
            data-testid="diagram-list"
            className="min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {diagrams.map((item) => (
              <li key={item.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`diagram-${item.id}`}
                  onClick={() => open(item.id)}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[10px] ${
                    activeId === item.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{item.name}</span>
                  <span className="text-[9px] text-slate-600">{item.size} chars</span>
                </button>
                <button
                  aria-label="Delete diagram"
                  data-testid={`delete-diagram-${item.id}`}
                  onClick={() => remove(item.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {diagrams.length === 0 ? (
              <li className="py-2 text-center text-[9px] text-slate-600">None saved.</li>
            ) : null}
          </ul>

          <div className="mt-2 shrink-0 rounded border border-line bg-[#0f131a] p-1.5">
            <h4 className="mb-0.5 flex items-center gap-1 text-[9px] uppercase tracking-wider text-slate-600">
              <Layers size={7} /> Supported
            </h4>
            <p className="text-[9px] leading-3 text-slate-600">
              flowchart TD / LR / TB / RL / BT. Shapes: [rect] (round) {"{diamond}"}{" "}
              ((circle)). Arrows: --&gt; --- -.-&gt; ==&gt;. Labels: --&gt;|text|.
              Sequence, class, gantt, state and pie diagrams are refused by name.
            </p>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col border-r border-line">
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  Source
                </span>
              </div>
              <textarea
                data-testid="source"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                spellCheck={false}
                className="min-h-0 flex-1 resize-none bg-[#0b0e13] p-2 font-mono text-[11px] leading-5 text-slate-300 outline-none"
              />
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  Preview
                </span>
                {result?.diagram ? (
                  <span className="text-[9px] text-slate-600">
                    {result.diagram.width} × {result.diagram.height}
                  </span>
                ) : null}
              </div>
              <div
                data-testid="preview"
                className="min-h-0 flex-1 overflow-auto bg-[#0b0e13] p-2"
              >
                {result?.svg ? (
                  // Safe ONLY because lib/diagram.ts escapes every label through
                  // escapeXml. The escaping lives next to the generator for that reason.
                  <div
                    data-testid="svg-host"
                    dangerouslySetInnerHTML={{ __html: result.svg }}
                  />
                ) : (
                  <p className="text-[10px] text-slate-700">
                    Nothing to show. Fix the error and press Render.
                  </p>
                )}
              </div>
            </div>
          </div>

          {result?.diagram ? (
            <div className="shrink-0 border-t border-line bg-panel p-2">
              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Parsed structure
              </h3>
              <div className="flex flex-wrap gap-1">
                {result.diagram.nodes.map((node) => (
                  <span
                    key={node.id}
                    data-testid={`node-${node.id}`}
                    className="rounded bg-[#1e2635] px-1.5 py-0.5 text-[9px] text-slate-400"
                  >
                    {node.id} · {node.shape} · d{node.depth}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
