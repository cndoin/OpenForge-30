import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import {
  decodeJwt,
  diffJson,
  formatJson,
  parseJson,
  sortKeys,
  toCsv,
  validateAgainstSchema,
  yamlToJson,
} from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * One endpoint, a `tool` discriminator, and no client-side parsing.
 *
 * Every operation runs on the server so that the answer is the same regardless of the
 * browser, and so that a malformed input produces a structured error instead of an
 * uncaught exception in the page.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      tool?: string;
      input?: string;
      other?: string;
      schema?: string;
      indent?: number;
    }>(req);

    const tool = String(body.tool ?? "");
    const input = String(body.input ?? "");
    const d = db();

    const record = (summary: string, ok: boolean) => {
      try {
        d.prepare("INSERT INTO history (tool, summary, ok) VALUES (?, ?, ?)").run(
          tool,
          summary.slice(0, 200),
          ok ? 1 : 0
        );
      } catch {
        // history is a convenience; a failure to record it must not fail the tool
      }
    };

    if (tool === "parse") {
      const parsed = parseJson(input);
      record(parsed.ok ? `${parsed.nodes} nodes` : (parsed.error ?? "error"), parsed.ok);
      return NextResponse.json(parsed);
    }

    if (tool === "format" || tool === "minify" || tool === "sort") {
      const parsed = parseJson(input);
      if (!parsed.ok) return NextResponse.json(parsed);

      const indent = tool === "minify" ? 0 : Math.min(Math.max(Number(body.indent ?? 2), 0), 8);
      const value = tool === "sort" ? sortKeys(parsed.value) : parsed.value;
      const output = formatJson(value, indent);

      record(`${output.length} characters`, true);
      return NextResponse.json({
        ok: true,
        output,
        bytes: new TextEncoder().encode(output).length,
      });
    }

    if (tool === "diff") {
      const left = parseJson(input);
      if (!left.ok) return NextResponse.json({ ...left, side: "left" });

      const right = parseJson(String(body.other ?? ""));
      if (!right.ok) return NextResponse.json({ ...right, side: "right" });

      const changes = diffJson(left.value, right.value);
      record(`${changes.length} differences`, true);
      return NextResponse.json({ ok: true, changes });
    }

    if (tool === "jwt") {
      const decoded = decodeJwt(input);
      record(decoded.ok ? `alg ${decoded.algorithm}` : (decoded.error ?? "error"), decoded.ok);
      return NextResponse.json(decoded);
    }

    if (tool === "csv") {
      const parsed = parseJson(input);
      if (!parsed.ok) return NextResponse.json(parsed);

      const csv = toCsv(parsed.value);
      if (!csv.ok) return NextResponse.json({ ok: false, error: csv.error });

      record(`${csv.columns.length} columns`, true);
      return NextResponse.json({ ok: true, csv: csv.csv, columns: csv.columns });
    }

    if (tool === "schema") {
      const parsed = parseJson(input);
      if (!parsed.ok) return NextResponse.json({ ...parsed, side: "input" });

      const schemaParsed = parseJson(String(body.schema ?? ""));
      if (!schemaParsed.ok) return NextResponse.json({ ...schemaParsed, side: "schema" });

      const issues = validateAgainstSchema(parsed.value, schemaParsed.value);
      record(issues.length === 0 ? "valid" : `${issues.length} issues`, issues.length === 0);
      return NextResponse.json({
        ok: true,
        valid: issues.length === 0,
        issues,
        // stated plainly so nobody mistakes this for full JSON Schema support
        note: "This checks type, enum, required, properties, items, length and numeric bounds. It is a subset, not the full specification.",
      });
    }

    if (tool === "yaml") {
      const parsed = yamlToJson(input);
      if (!parsed.ok) return NextResponse.json(parsed);

      const output = formatJson(parsed.value, 2);
      record(`${parsed.nodes} nodes`, true);
      return NextResponse.json({ ok: true, output, value: parsed.value, bytes: parsed.bytes });
    }

    return badRequest(`unknown tool: ${tool || "(none given)"}`);
  } catch (err) {
    return handle(err);
  }
}
