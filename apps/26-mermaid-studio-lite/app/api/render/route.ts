import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { parseDiagram, renderSvg } from "@/lib/diagram";

export const dynamic = "force-dynamic";

/**
 * Render diagram source to SVG.
 *
 * The parser and the SVG generator both live on the server so the answer is identical in
 * every browser and a malformed document produces a structured error rather than an
 * uncaught exception mid-render.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ source?: string; diagram_id?: number }>(req);
    const source = String(body.source ?? "");

    const parsed = parseDiagram(source);
    const d = db();

    const record = (ok: boolean, nodes: number, edges: number, error: string) => {
      try {
        d.prepare(
          "INSERT INTO renders (diagram_id, kind, ok, nodes, edges, error) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(
          body.diagram_id ?? null,
          parsed.ok ? parsed.diagram.direction : "",
          ok ? 1 : 0,
          nodes,
          edges,
          error.slice(0, 500)
        );
      } catch {
        // recording a render is a convenience, never a reason to fail the render
      }
    };

    if (!parsed.ok) {
      record(false, 0, 0, parsed.error);
      return NextResponse.json(parsed);
    }

    const svg = renderSvg(parsed.diagram);
    record(true, parsed.diagram.nodes.length, parsed.diagram.edges.length, "");

    return NextResponse.json({
      ok: true,
      svg,
      diagram: {
        direction: parsed.diagram.direction,
        width: parsed.diagram.width,
        height: parsed.diagram.height,
        nodes: parsed.diagram.nodes.map((n) => ({
          id: n.id,
          label: n.label,
          shape: n.shape,
          depth: n.depth,
        })),
        edges: parsed.diagram.edges,
      },
    });
  } catch (err) {
    return handle(err);
  }
}

export async function GET() {
  try {
    const d = db();
    const renders = d
      .prepare("SELECT * FROM renders ORDER BY id DESC LIMIT 20")
      .all();
    return NextResponse.json({ renders });
  } catch (err) {
    return handle(err);
  }
}
