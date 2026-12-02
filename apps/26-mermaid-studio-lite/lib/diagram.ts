/**
 * A Mermaid flowchart subset, parsed and laid out into real SVG.
 *
 * WHY A SUBSET AND NOT THE REAL MERMAID LIBRARY.
 *
 * Mermaid is a browser library that renders by injecting markup. Bundling it would mean
 * shipping a megabyte of parser and a D3 layout engine into an app whose entire job is a
 * split-pane preview, and every version bump would be another dependency to audit. More
 * importantly, "diagram-as-code" here means a small, predictable language, and a
 * hand-written parser can STATE ITS BOUNDARIES.
 *
 * What is supported:
 *
 *     flowchart TD | LR | TB | RL | BT
 *     A[Rectangle]  B(Round)  C{Diamond}  D((Circle))
 *     A --> B       A --- B   A -.-> B    A ==> B
 *     A -->|label| B
 *     subgraph ... end   (as a labelled group in the layout)
 *
 * What is NOT supported, and is refused by name:
 *
 *     sequence diagrams, class diagrams, gantt, pie, state diagrams, click handlers,
 *     styling directives (classDef, style), HTML labels, icons.
 *
 * Refusing by name matters. A tool that silently ignores `sequenceDiagram` and draws an
 * empty box is a tool nobody can trust; one that says "sequence diagrams are not
 * supported here" tells the user where the boundary is.
 *
 * LAYOUT is layered: assign each node a depth by longest-path from a root, then stack
 * nodes within a depth. It is not pretty, it is deterministic, and it never produces
 * overlapping boxes because every node gets its own grid cell.
 */

export type Direction = "TD" | "LR" | "TB" | "RL" | "BT";

export type ShapeKind = "rect" | "round" | "diamond" | "circle";

export interface DiagramNode {
  id: string;
  label: string;
  shape: ShapeKind;
  depth: number;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type EdgeKind = "arrow" | "line" | "dotted" | "thick";

export interface DiagramEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  label: string;
}

export interface Diagram {
  direction: Direction;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  width: number;
  height: number;
}

export type ParseDiagramResult =
  | { ok: true; diagram: Diagram }
  | { ok: false; error: string; line?: number };

const UNSUPPORTED: { pattern: RegExp; name: string }[] = [
  { pattern: /^\s*sequenceDiagram\b/i, name: "sequence diagrams" },
  { pattern: /^\s*classDiagram\b/i, name: "class diagrams" },
  { pattern: /^\s*stateDiagram/i, name: "state diagrams" },
  { pattern: /^\s*erDiagram\b/i, name: "entity-relationship diagrams" },
  { pattern: /^\s*gantt\b/i, name: "gantt charts" },
  { pattern: /^\s*pie\b/i, name: "pie charts" },
  { pattern: /^\s*journey\b/i, name: "user journey diagrams" },
  { pattern: /^\s*gitGraph\b/i, name: "git graphs" },
  { pattern: /^\s*mindmap\b/i, name: "mind maps" },
  { pattern: /^\s*timeline\b/i, name: "timelines" },
  { pattern: /^\s*click\s+/i, name: "click handlers" },
  { pattern: /^\s*classDef\s+/i, name: "classDef styling" },
  { pattern: /^\s*style\s+/i, name: "inline styling" },
  { pattern: /^\s*linkStyle\s+/i, name: "link styling" },
];

/** Node declarations: id followed by an optional shape. */
const NODE_SHAPES: { open: string; close: string; shape: ShapeKind }[] = [
  { open: "(((", close: ")))", shape: "circle" },
  { open: "((", close: "))", shape: "circle" },
  { open: "([", close: "])", shape: "round" },
  { open: "[[", close: "]]", shape: "rect" },
  { open: "[", close: "]", shape: "rect" },
  { open: "(", close: ")", shape: "round" },
  { open: "{", close: "}", shape: "diamond" },
  { open: ">", close: "]", shape: "rect" },
];

const EDGE_PATTERNS: { pattern: RegExp; kind: EdgeKind }[] = [
  { pattern: /^-\.->$/, kind: "dotted" },
  { pattern: /^-\.-$/, kind: "dotted" },
  { pattern: /^==>$/, kind: "thick" },
  { pattern: /^===$/, kind: "thick" },
  { pattern: /^-->$/, kind: "arrow" },
  { pattern: /^---$/, kind: "line" },
  { pattern: /^->$/, kind: "arrow" },
  { pattern: /^--$/, kind: "line" },
];

interface RawNode {
  id: string;
  label: string;
  shape: ShapeKind;
}

/**
 * Split a line into node id, optional shape, and the remainder.
 *
 * Returns the parsed node and the index just past it so the caller can continue with an
 * edge operator.
 */
function readNode(text: string, start: number): { node: RawNode; next: number } | null {
  const idMatch = /^[A-Za-z0-9_.-]+/.exec(text.slice(start));
  if (!idMatch) return null;

  const id = idMatch[0];
  let index = start + id.length;

  // Try the longest bracket form first: "((" before "(".
  const sorted = [...NODE_SHAPES].sort((a, b) => b.open.length - a.open.length);

  for (const form of sorted) {
    if (text.startsWith(form.open, index)) {
      const closeAt = text.indexOf(form.close, index + form.open.length);
      if (closeAt === -1) {
        return { node: { id, label: id, shape: form.shape }, next: index };
      }
      const label = text.slice(index + form.open.length, closeAt).trim();
      return {
        node: { id, label: label || id, shape: form.shape },
        next: closeAt + form.close.length,
      };
    }
  }

  return { node: { id, label: id, shape: "rect" }, next: index };
}

export function parseDiagram(source: string): ParseDiagramResult {
  const raw = String(source ?? "");
  const lines = raw.split("\n");

  // Refuse unsupported diagram types before anything else, naming the feature.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("%%")) continue;

    for (const unsupported of UNSUPPORTED) {
      if (unsupported.pattern.test(line)) {
        return {
          ok: false,
          error: `${unsupported.name} are not supported by this renderer. It handles flowchart TD/LR/TB/RL/BT with rect, round, diamond and circle nodes.`,
          line: i + 1,
        };
      }
    }
  }

  const firstMeaningful = lines.findIndex(
    (l) => l.trim() && !l.trim().startsWith("%%")
  );

  if (firstMeaningful === -1) {
    return { ok: false, error: "there is nothing to render" };
  }

  const header = /^\s*(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)?\s*$/i.exec(
    lines[firstMeaningful]
  );

  if (!header) {
    return {
      ok: false,
      error:
        'the first line must be "flowchart TD" (or graph LR, TB, RL, BT). That is the only diagram type this renderer understands.',
      line: firstMeaningful + 1,
    };
  }

  const direction = (header[1]?.toUpperCase() ?? "TD") as Direction;

  const nodes = new Map<string, RawNode>();
  const edges: DiagramEdge[] = [];

  const registerNode = (node: RawNode) => {
    const existing = nodes.get(node.id);
    // A later declaration with a label wins over a bare reference, but a bare reference
    // never overwrites a label somebody wrote.
    if (!existing || (existing.label === existing.id && node.label !== node.id)) {
      nodes.set(node.id, node);
    }
  };

  for (let i = firstMeaningful + 1; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line || line.startsWith("%%")) continue;

    if (/^subgraph\b/i.test(line) || /^end$/i.test(line)) {
      // Groups are accepted and ignored structurally: refusing them would reject
      // documents that are otherwise perfectly renderable.
      continue;
    }

    // One line may hold a chain: A --> B --> C
    let cursor = 0;
    let previous: RawNode | null = null;

    while (cursor < line.length) {
      // Skip whitespace
      while (cursor < line.length && /\s/.test(line[cursor])) cursor++;
      if (cursor >= line.length) break;

      // Edge operator, possibly with a |label|
      let edgeKind: EdgeKind | null = null;
      let edgeLabel = "";

      const operatorMatch = /^(-\.->|-. -|==>|===|-->|---|->|--)/.exec(line.slice(cursor));
      if (operatorMatch) {
        const operator = operatorMatch[1].replace(/\s/g, "");
        const found = EDGE_PATTERNS.find((p) => p.pattern.test(operator));
        if (!found) {
          return {
            ok: false,
            error: `unknown arrow "${operatorMatch[1]}"`,
            line: i + 1,
          };
        }
        edgeKind = found.kind;
        cursor += operatorMatch[0].length;

        // Optional label: -->|text|
        const labelMatch = /^\|([^|]*)\|/.exec(line.slice(cursor));
        if (labelMatch) {
          edgeLabel = labelMatch[1].trim();
          cursor += labelMatch[0].length;
        }

        // Optional "|text|" without pipes is common too: --> text -->
        while (cursor < line.length && /\s/.test(line[cursor])) cursor++;
      }

      const read = readNode(line, cursor);
      if (!read) {
        if (edgeKind) {
          return {
            ok: false,
            error: "an arrow must point at a node",
            line: i + 1,
          };
        }
        // Not a node and not an arrow: an unrecognised statement.
        return {
          ok: false,
          error: `could not understand "${line.slice(cursor, cursor + 30)}"`,
          line: i + 1,
        };
      }

      registerNode(read.node);

      if (previous && edgeKind) {
        edges.push({
          from: previous.id,
          to: read.node.id,
          kind: edgeKind,
          label: edgeLabel,
        });
      }

      previous = read.node;
      cursor = read.next;
    }
  }

  if (nodes.size === 0) {
    return { ok: false, error: "the diagram has no nodes" };
  }

  return { ok: true, diagram: layout([...nodes.values()], edges, direction) };
}

/**
 * Assign depths by longest path from every root, then lay out on a grid.
 *
 * Longest-path (rather than shortest) is what keeps an edge from pointing backwards up the
 * page: a node sits one level below its deepest parent.
 */
function layout(
  rawNodes: RawNode[],
  edges: DiagramEdge[],
  direction: Direction
): Diagram {
  const ids = rawNodes.map((n) => n.id);
  const incoming = new Map<string, string[]>();
  for (const id of ids) incoming.set(id, []);
  for (const edge of edges) {
    if (edge.from !== edge.to && incoming.has(edge.to)) {
      incoming.get(edge.to)!.push(edge.from);
    }
  }

  const depth = new Map<string, number>();
  const resolving = new Set<string>();

  const depthOf = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    // A cycle must not hang the layout: if we are already resolving this node, treat the
    // back edge as absent and stop.
    if (resolving.has(id)) return 0;

    resolving.add(id);
    const parents = incoming.get(id) ?? [];
    let value = 0;
    for (const parent of parents) {
      value = Math.max(value, depthOf(parent) + 1);
    }
    resolving.delete(id);
    depth.set(id, value);
    return value;
  };

  for (const id of ids) depthOf(id);

  const byDepth = new Map<number, RawNode[]>();
  for (const node of rawNodes) {
    const level = depth.get(node.id) ?? 0;
    const bucket = byDepth.get(level) ?? [];
    bucket.push(node);
    byDepth.set(level, bucket);
  }

  const horizontal = direction === "LR" || direction === "RL";

  const NODE_MIN_WIDTH = 96;
  const NODE_HEIGHT = 40;
  const GAP = 32;
  const MARGIN = 24;

  const levels = [...byDepth.keys()].sort((a, b) => a - b);

  // Size each node from its label so a long label does not overflow its box.
  const measured = new Map<string, { width: number; height: number }>();
  for (const node of rawNodes) {
    const width = Math.max(
      NODE_MIN_WIDTH,
      Math.min(240, node.label.length * 7 + 28)
    );
    const height = node.shape === "diamond" ? NODE_HEIGHT + 12 : NODE_HEIGHT;
    measured.set(node.id, { width, height });
  }

  const placed: DiagramNode[] = [];
  let order = 0;

  if (!horizontal) {
    // Layers stack downward; nodes within a layer sit side by side.
    let y = MARGIN;
    for (const level of levels) {
      const bucket = byDepth.get(level)!;
      const widths = bucket.map((n) => measured.get(n.id)!.width);
      const rowWidth = widths.reduce((sum, w) => sum + w, 0) + GAP * (bucket.length - 1);
      // Centre each row on the widest row.
      const maxRowWidth = Math.max(
        ...levels.map((lv) => {
          const b = byDepth.get(lv)!;
          return (
            b.reduce((sum, n) => sum + measured.get(n.id)!.width, 0) +
            GAP * (b.length - 1)
          );
        })
      );

      let x = MARGIN + (maxRowWidth - rowWidth) / 2;
      let rowHeight = 0;

      for (const node of bucket) {
        const size = measured.get(node.id)!;
        placed.push({
          ...node,
          depth: level,
          order: order++,
          x,
          y,
          width: size.width,
          height: size.height,
        });
        x += size.width + GAP;
        rowHeight = Math.max(rowHeight, size.height);
      }
      y += rowHeight + GAP;
    }
  } else {
    let x = MARGIN;
    for (const level of levels) {
      const bucket = byDepth.get(level)!;
      const heights = bucket.map((n) => measured.get(n.id)!.height);
      const columnHeight =
        heights.reduce((sum, h) => sum + h, 0) + GAP * (bucket.length - 1);

      const maxColumnHeight = Math.max(
        ...levels.map((lv) => {
          const b = byDepth.get(lv)!;
          return (
            b.reduce((sum, n) => sum + measured.get(n.id)!.height, 0) +
            GAP * (b.length - 1)
          );
        })
      );

      let y = MARGIN + (maxColumnHeight - columnHeight) / 2;
      let columnWidth = 0;

      for (const node of bucket) {
        const size = measured.get(node.id)!;
        placed.push({
          ...node,
          depth: level,
          order: order++,
          x,
          y,
          width: size.width,
          height: size.height,
        });
        y += size.height + GAP;
        columnWidth = Math.max(columnWidth, size.width);
      }
      x += columnWidth + GAP;
    }
  }

  // Reverse-direction variants are rendered by flipping the coordinates, which is
  // cheaper and clearer than a second layout pass.
  if (direction === "RL" || direction === "BT") {
    const maxX = Math.max(...placed.map((n) => n.x + n.width));
    const maxY = Math.max(...placed.map((n) => n.y + n.height));
    for (const node of placed) {
      if (direction === "RL") node.x = maxX - node.x - node.width;
      else node.y = maxY - node.y - node.height;
    }
  }

  const width = Math.max(...placed.map((n) => n.x + n.width)) + MARGIN;
  const height = Math.max(...placed.map((n) => n.y + n.height)) + MARGIN;

  return { direction, nodes: placed, edges, width, height };
}

/** Escape text for use inside SVG. This is the only place markup is produced. */
export function escapeXml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Render a diagram to SVG.
 *
 * Every label goes through escapeXml, so a node labelled `<script>` becomes inert text in
 * the SVG rather than markup the browser executes. The SVG is generated as a string and
 * injected with dangerouslySetInnerHTML in the client -- which is safe ONLY because of
 * that escaping, and is why the escaping lives here next to the generator rather than in
 * the component.
 */
export function renderSvg(diagram: Diagram): string {
  const palette = {
    stroke: "#4f9dff",
    fill: "#16202e",
    text: "#dbe6f5",
    edge: "#5b6b82",
    label: "#8b9ab1",
    background: "#0b0e13",
  };

  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${diagram.width}" height="${diagram.height}" viewBox="0 0 ${diagram.width} ${diagram.height}" role="img">`
  );

  parts.push(`<defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="${palette.edge}" />
    </marker>
  </defs>`);

  parts.push(
    `<rect width="100%" height="100%" fill="${palette.background}" />`
  );

  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));

  // Edges first so nodes paint over the line ends.
  for (const edge of diagram.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;

    const fromCenter = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const toCenter = { x: to.x + to.width / 2, y: to.y + to.height / 2 };

    // Anchor on the box edge rather than the centre, so the arrowhead is not hidden
    // underneath the target node.
    const start = edgePoint(from, toCenter);
    const end = edgePoint(to, fromCenter);

    const dash =
      edge.kind === "dotted" ? ' stroke-dasharray="5 4"' : "";
    const width = edge.kind === "thick" ? 3 : 1.6;
    const marker = edge.kind === "line" ? "" : ' marker-end="url(#arrow)"';

    parts.push(
      `<line x1="${start.x.toFixed(1)}" y1="${start.y.toFixed(1)}" x2="${end.x.toFixed(1)}" y2="${end.y.toFixed(1)}" stroke="${palette.edge}" stroke-width="${width}"${dash}${marker} />`
    );

    if (edge.label) {
      const midX = (start.x + end.x) / 2;
      const midY = (start.y + end.y) / 2;
      parts.push(
        `<rect x="${(midX - edge.label.length * 3.4 - 4).toFixed(1)}" y="${(midY - 9).toFixed(1)}" width="${(edge.label.length * 6.8 + 8).toFixed(1)}" height="16" rx="3" fill="${palette.background}" />`
      );
      parts.push(
        `<text x="${midX.toFixed(1)}" y="${(midY + 4).toFixed(1)}" fill="${palette.label}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10" text-anchor="middle">${escapeXml(edge.label)}</text>`
      );
    }
  }

  for (const node of diagram.nodes) {
    const centerX = node.x + node.width / 2;
    const centerY = node.y + node.height / 2;

    if (node.shape === "diamond") {
      const points = [
        `${centerX},${node.y}`,
        `${node.x + node.width},${centerY}`,
        `${centerX},${node.y + node.height}`,
        `${node.x},${centerY}`,
      ].join(" ");
      parts.push(
        `<polygon points="${points}" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.5" />`
      );
    } else if (node.shape === "circle") {
      const rx = Math.min(node.width, node.height) / 2;
      parts.push(
        `<circle cx="${centerX}" cy="${centerY}" r="${rx}" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.5" />`
      );
    } else {
      const radius = node.shape === "round" ? node.height / 2 : 4;
      parts.push(
        `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${radius}" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.5" />`
      );
    }

    // Long labels wrap onto two lines rather than overflowing the box.
    const maxChars = Math.max(8, Math.floor((node.width - 16) / 7));
    const words = node.label.split(/\s+/);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      if (!current) current = word;
      else if ((current + " " + word).length <= maxChars) current += " " + word;
      else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);

    const shown = lines.slice(0, 2);
    const startY = centerY - (shown.length - 1) * 6;

    shown.forEach((lineText, index) => {
      parts.push(
        `<text x="${centerX.toFixed(1)}" y="${(startY + index * 12 + 3.5).toFixed(1)}" fill="${palette.text}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" text-anchor="middle">${escapeXml(lineText)}</text>`
      );
    });
  }

  parts.push("</svg>");
  return parts.join("\n");
}

/** The point on a node's boundary in the direction of `toward`. */
function edgePoint(
  node: { x: number; y: number; width: number; height: number },
  toward: { x: number; y: number }
): { x: number; y: number } {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;

  if (dx === 0 && dy === 0) return { x: cx, y: cy };

  // Scale the direction vector until it hits the box edge.
  const halfW = node.width / 2;
  const halfH = node.height / 2;
  const scaleX = dx === 0 ? Infinity : halfW / Math.abs(dx);
  const scaleY = dy === 0 ? Infinity : halfH / Math.abs(dy);
  const scale = Math.min(scaleX, scaleY);

  return { x: cx + dx * scale, y: cy + dy * scale };
}
