/**
 * JSON playground mechanics.
 *
 * Four tools that each have a trap worth naming.
 *
 *   PARSE      A JSON error message that says "Unexpected token" with no position is
 *              useless on a 2000-line document. V8's own message carries a character
 *              offset; it is converted here to line and column, because that is the
 *              only form a human can act on.
 *
 *   DIFF       A TEXTUAL diff of two JSON documents is noise: reformatting changes
 *              every line. The diff has to be STRUCTURAL -- walk both values and report
 *              added, removed and changed paths -- so that whitespace is invisible and
 *              key reordering is not a change.
 *
 *   JWT        Decoding a JWT is not verifying it. Anyone can base64 a payload claiming
 *              to be an admin. This module decodes and reports the algorithm, and the
 *              UI says plainly that no signature was checked. Presenting a decoded
 *              token as if it were trusted is how people ship auth bugs.
 *
 *   CSV        Two traps. Escaping: a field containing a comma, a quote or a newline
 *              must be quoted, and embedded quotes doubled. And FORMULA INJECTION: a
 *              cell beginning with = + - or @ is executed as a formula by Excel and
 *              Sheets, so exporting user data to CSV can create a spreadsheet that runs
 *              code on open. Leading characters are neutralised.
 */

import { findJsonErrorOffset } from "./json-locate";

export interface ParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
  line?: number;
  column?: number;
  bytes?: number;
  nodes?: number;
}

/**
 * Parse JSON and, on failure, report a line and column.
 *
 * The offset arithmetic uses the text BEFORE the offset, so a document with multi-byte
 * characters reports a column a human can check by looking at the line.
 */
export function parseJson(text: string): ParseResult {
  const source = String(text ?? "");
  if (!source.trim()) {
    return { ok: false, error: "there is nothing to parse", line: 1, column: 1 };
  }

  try {
    const value = JSON.parse(source);
    return {
      ok: true,
      value,
      bytes: byteLength(source),
      nodes: countNodes(value),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    // V8 appends "at position N". Node 20+ sometimes says "at line L column C".
    const lineColumn = /line (\d+) column (\d+)/i.exec(message);
    if (lineColumn) {
      return {
        ok: false,
        error: cleanMessage(message),
        line: Number(lineColumn[1]),
        column: Number(lineColumn[2]),
      };
    }

    const position = /at position (\d+)/i.exec(message);
    if (position) {
      const offset = Math.min(Number(position[1]), source.length);
      const before = source.slice(0, offset);
      const line = before.split("\n").length;
      const lastNewline = before.lastIndexOf("\n");
      const column = offset - lastNewline;
      return { ok: false, error: cleanMessage(message), line, column };
    }

    // V8 gives no offset for the "Unexpected token" family, which is exactly the form a
    // typo produces. Report a position from the scanner instead of saying nothing: a
    // line and column is the entire point of this tool.
    const located = findJsonErrorOffset(source);
    if (located) {
      return {
        ok: false,
        error: cleanMessage(message),
        line: located.line,
        column: located.column,
      };
    }

    return { ok: false, error: cleanMessage(message) };
  }
}

/** Strip the engine-specific tail so the message reads the same on every Node version. */
function cleanMessage(message: string): string {
  return message
    .replace(/\s*in JSON at position \d+.*$/i, "")
    .replace(/\s*at position \d+.*$/i, "")
    .replace(/\s*at line \d+ column \d+.*$/i, "")
    .replace(/^JSON\.parse:\s*/i, "")
    .trim();
}

/** Byte length as UTF-8, which is what actually gets stored or sent. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function countNodes(value: unknown): number {
  if (value === null) return 1;
  if (Array.isArray(value)) {
    return 1 + value.reduce<number>((sum, item) => sum + countNodes(item), 0);
  }
  if (typeof value === "object") {
    return (
      1 +
      Object.values(value as Record<string, unknown>).reduce<number>(
        (sum, item) => sum + countNodes(item),
        0
      )
    );
  }
  return 1;
}

/** Pretty-print with a chosen indent, or minify. */
export function formatJson(value: unknown, indent: number): string {
  if (indent <= 0) return JSON.stringify(value);
  return JSON.stringify(value, null, indent);
}

/** Sort object keys recursively so two documents can be compared by eye. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export type DiffKind = "added" | "removed" | "changed";

export interface DiffEntry {
  path: string;
  kind: DiffKind;
  before?: unknown;
  after?: unknown;
}

/**
 * Structural diff of two parsed JSON values.
 *
 * The path uses JSON-pointer-ish notation ("$.a.b[0]") because that is what a reader can
 * paste back into a query. Arrays compare by INDEX, not by set membership: reordering an
 * array is a change, and pretending otherwise would hide a real edit in an ordered list.
 */
export function diffJson(before: unknown, after: unknown, path = "$"): DiffEntry[] {
  const out: DiffEntry[] = [];

  const beforeIsArray = Array.isArray(before);
  const afterIsArray = Array.isArray(after);

  if (beforeIsArray && afterIsArray) {
    const beforeArr = before as unknown[];
    const afterArr = after as unknown[];

    const max = Math.max(beforeArr.length, afterArr.length);
    for (let i = 0; i < max; i++) {
      const childPath = `${path}[${i}]`;
      if (i >= beforeArr.length) {
        out.push({ path: childPath, kind: "added", after: afterArr[i] });
      } else if (i >= afterArr.length) {
        out.push({ path: childPath, kind: "removed", before: beforeArr[i] });
      } else {
        out.push(...diffJson(beforeArr[i], afterArr[i], childPath));
      }
    }
    return out;
  }

  if (beforeIsArray !== afterIsArray) {
    return [{ path, kind: "changed", before, after }];
  }

  const beforeIsObject = before !== null && typeof before === "object";
  const afterIsObject = after !== null && typeof after === "object";

  if (beforeIsObject && afterIsObject) {
    const beforeObj = before as Record<string, unknown>;
    const afterObj = after as Record<string, unknown>;

    const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);

    for (const key of [...keys].sort()) {
      const childPath = `${path}.${key}`;
      const inBefore = Object.prototype.hasOwnProperty.call(beforeObj, key);
      const inAfter = Object.prototype.hasOwnProperty.call(afterObj, key);

      if (!inAfter) {
        out.push({ path: childPath, kind: "removed", before: beforeObj[key] });
      } else if (!inBefore) {
        out.push({ path: childPath, kind: "added", after: afterObj[key] });
      } else {
        out.push(...diffJson(beforeObj[key], afterObj[key], childPath));
      }
    }
    return out;
  }

  if (before !== after) {
    out.push({ path, kind: "changed", before, after });
  }

  return out;
}

export interface JwtParts {
  ok: boolean;
  error?: string;
  header?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  signature?: string;
  algorithm?: string;
  expiresAt?: number | null;
  expired?: boolean | null;
  issuedAt?: number | null;
  notBefore?: number | null;
  warning?: string;
}

/** base64url decode, tolerant of the padding a token may or may not carry. */
function decodeSegment(segment: string): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
    const withPadding = padded + "=".repeat((4 - (padded.length % 4)) % 4);
    const binary = atob(withPadding);
    // Decode UTF-8 from the binary string; a payload with non-ASCII claims would
    // otherwise come out mojibake.
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return { ok: true, text: new TextDecoder("utf-8").decode(bytes) };
  } catch {
    return { ok: false, error: "that segment is not valid base64url" };
  }
}

/**
 * Decode a JWT. DOES NOT VERIFY THE SIGNATURE.
 *
 * Nothing in this function can tell you whether the token is genuine -- that requires the
 * issuer's key and is out of scope for a client-side tool. The result carries a warning
 * and the UI repeats it, because a decoded payload that looks authoritative is exactly
 * how somebody concludes "the token says admin, so I am admin".
 */
export function decodeJwt(token: string, now = Date.now()): JwtParts {
  const parts = String(token ?? "").trim().split(".");
  if (parts.length !== 3) {
    return {
      ok: false,
      error: `a JWT has three dot-separated parts; this has ${parts.length}`,
    };
  }

  const [rawHeader, rawPayload, rawSignature] = parts;

  const headerDecoded = decodeSegment(rawHeader);
  if (!headerDecoded.ok) return { ok: false, error: `header: ${headerDecoded.error}` };

  const payloadDecoded = decodeSegment(rawPayload);
  if (!payloadDecoded.ok) return { ok: false, error: `payload: ${payloadDecoded.error}` };

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;

  try {
    header = JSON.parse(headerDecoded.text);
  } catch {
    return { ok: false, error: "the header is not valid JSON" };
  }

  try {
    payload = JSON.parse(payloadDecoded.text);
  } catch {
    return { ok: false, error: "the payload is not valid JSON" };
  }

  const exp = typeof payload.exp === "number" ? payload.exp : null;
  const iat = typeof payload.iat === "number" ? payload.iat : null;
  const nbf = typeof payload.nbf === "number" ? payload.nbf : null;

  return {
    ok: true,
    header,
    payload,
    signature: rawSignature,
    algorithm:
      typeof header.alg === "string" ? header.alg : "(no alg claim)",
    expiresAt: exp,
    // null rather than false when there is no exp claim: "no expiry" is not "not expired"
    expired: exp === null ? null : exp * 1000 < now,
    issuedAt: iat,
    notBefore: nbf,
    warning:
      "The signature was NOT verified. A decoded payload is a claim by whoever built the token, not a fact.",
  };
}

/** One CSV cell, escaped per RFC 4180. */
export function csvCell(value: unknown): string {
  let text: string;
  if (value === null) text = "";
  else if (value === undefined) text = "";
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);

  // FORMULA INJECTION: Excel and Sheets execute a cell that starts with these. Quoting
  // does not stop it. The leading character is prefixed so the cell is inert text.
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }

  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Convert an array of objects to CSV.
 *
 * The header is the union of every object's keys, in first-seen order, so a row that is
 * missing a key still lines up with the header instead of shifting every column after it.
 */
export function toCsv(rows: unknown): { ok: true; csv: string; columns: string[] } | { ok: false; error: string } {
  if (!Array.isArray(rows)) {
    return { ok: false, error: "CSV export needs a JSON array at the top level" };
  }
  if (rows.length === 0) {
    return { ok: false, error: "the array is empty, so there is nothing to export" };
  }
  if (!rows.every((r) => r !== null && typeof r === "object" && !Array.isArray(r))) {
    return { ok: false, error: "every item in the array must be an object" };
  }

  const columns: string[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }

  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows as Record<string, unknown>[]) {
    lines.push(columns.map((key) => csvCell(row[key])).join(","));
  }

  return { ok: true, csv: lines.join("\n"), columns };
}

/** A minimal JSON Schema check. Deliberately small and explicit about its limits. */
export interface SchemaIssue {
  path: string;
  message: string;
}

export function validateAgainstSchema(
  value: unknown,
  schema: unknown,
  path = "$"
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];

  if (schema === null || typeof schema !== "object") {
    return [{ path, message: "the schema must be a JSON object" }];
  }

  const s = schema as Record<string, unknown>;

  if (typeof s.type === "string") {
    const actual = Array.isArray(value)
      ? "array"
      : value === null
        ? "null"
        : typeof value;
    const allowed = Array.isArray(s.type) ? s.type : [s.type];
    if (!allowed.includes(actual)) {
      issues.push({
        path,
        message: `expected ${allowed.join(" or ")}, found ${actual}`,
      });
      // further checks would be noise once the type is wrong
      return issues;
    }
  }

  if (Array.isArray(s.enum)) {
    const serialised = JSON.stringify(value);
    const match = s.enum.some((option) => JSON.stringify(option) === serialised);
    if (!match) {
      issues.push({
        path,
        message: `must be one of ${s.enum.map((o) => JSON.stringify(o)).join(", ")}`,
      });
    }
  }

  if (typeof s.minimum === "number" && typeof value === "number" && value < s.minimum) {
    issues.push({ path, message: `must be >= ${s.minimum}` });
  }
  if (typeof s.maximum === "number" && typeof value === "number" && value > s.maximum) {
    issues.push({ path, message: `must be <= ${s.maximum}` });
  }
  if (typeof s.minLength === "number" && typeof value === "string" && value.length < s.minLength) {
    issues.push({ path, message: `must be at least ${s.minLength} characters` });
  }
  if (typeof s.maxLength === "number" && typeof value === "string" && value.length > s.maxLength) {
    issues.push({ path, message: `must be at most ${s.maxLength} characters` });
  }

  if (typeof s.pattern === "string" && typeof value === "string") {
    try {
      if (!new RegExp(s.pattern).test(value)) {
        issues.push({ path, message: `must match /${s.pattern}/` });
      }
    } catch {
      issues.push({ path, message: `the schema pattern /${s.pattern}/ is not a valid regex` });
    }
  }

  if (s.type === "object" || (Array.isArray(s.type) && s.type.includes("object"))) {
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(s.required) ? s.required : [];

    for (const key of required) {
      if (typeof key === "string" && !Object.prototype.hasOwnProperty.call(obj, key)) {
        issues.push({ path: `${path}.${key}`, message: "is required but missing" });
      }
    }

    if (s.properties && typeof s.properties === "object") {
      for (const [key, childSchema] of Object.entries(
        s.properties as Record<string, unknown>
      )) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          issues.push(...validateAgainstSchema(obj[key], childSchema, `${path}.${key}`));
        }
      }
    }
  }

  if (s.type === "array" || (Array.isArray(s.type) && s.type.includes("array"))) {
    const arr = value as unknown[];
    if (typeof s.minItems === "number" && arr.length < s.minItems) {
      issues.push({ path, message: `must have at least ${s.minItems} items` });
    }
    if (typeof s.maxItems === "number" && arr.length > s.maxItems) {
      issues.push({ path, message: `must have at most ${s.maxItems} items` });
    }
    if (s.items && typeof s.items === "object") {
      arr.forEach((item, index) => {
        issues.push(...validateAgainstSchema(item, s.items, `${path}[${index}]`));
      });
    }
  }

  return issues;
}

/**
 * Convert a small YAML subset to JSON.
 *
 * This is NOT a YAML parser. It handles the subset people actually write in config files
 * -- nested maps, sequences of scalars, quoted strings, booleans, null, numbers -- and
 * refuses the rest with a line number rather than guessing. Claiming full YAML support
 * and then silently misreading an anchor would be worse than saying "unsupported".
 */
export function yamlToJson(text: string): ParseResult {
  const lines = String(text ?? "").split("\n");
  const meaningful = lines
    .map((line, index) => ({ line, index: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      return trimmed !== "" && !trimmed.startsWith("#");
    });

  if (meaningful.length === 0) {
    return { ok: false, error: "there is nothing to parse", line: 1, column: 1 };
  }

  for (const { line, index } of meaningful) {
    const trimmed = line.trim();
    // The unsupported-feature markers can appear at the START of a line (&anchor, *alias,
    // !tag, | block, > folded, {flow}, [flow]) or immediately AFTER a key
    // ("base: &anchor"). Checking only the start of the line missed the second form,
    // which is how people actually write anchors.
    const marker = /(^|:\s*)([&*!|>]|\{|\[)/.exec(trimmed);
    if (marker) {
      return {
        ok: false,
        error: `YAML feature not supported: "${marker[2]}" (anchors, aliases, tags, block scalars and flow collections are outside this subset)`,
        line: index,
        column: 1,
      };
    }
    if (/^\t/.test(line)) {
      return {
        ok: false,
        error: "YAML forbids tabs for indentation; use spaces",
        line: index,
        column: 1,
      };
    }
  }

  let cursor = 0;

  function indentOf(text: string): number {
    return text.length - text.trimStart().length;
  }

  function parseScalar(raw: string): unknown {
    const text = raw.trim();
    if (text === "") return null;
    if (text === "null" || text === "~") return null;
    if (text === "true") return true;
    if (text === "false") return false;
    if (/^-?\d+$/.test(text)) return Number(text);
    if (/^-?\d*\.\d+$/.test(text)) return Number(text);
    if (
      (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
      (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
    ) {
      return text.slice(1, -1);
    }
    return text;
  }

  function parseBlock(minIndent: number): unknown {
    if (cursor >= meaningful.length) return null;

    const first = meaningful[cursor];
    const firstIndent = indentOf(first.line);
    if (firstIndent < minIndent) return null;

    const isSequence = first.line.trim().startsWith("- ");

    if (isSequence) {
      const out: unknown[] = [];
      while (cursor < meaningful.length) {
        const current = meaningful[cursor];
        const indent = indentOf(current.line);
        if (indent < minIndent || indent !== firstIndent) break;
        const trimmed = current.line.trim();
        if (!trimmed.startsWith("- ")) break;

        const rest = trimmed.slice(2);
        if (rest.trim() === "") {
          cursor++;
          out.push(parseBlock(indent + 1));
        } else if (/^[A-Za-z0-9_.-]+:(\s|$)/.test(rest)) {
          // "- key: value" starts an inline map item
          const nested: Record<string, unknown> = {};
          const colon = rest.indexOf(":");
          const key = rest.slice(0, colon).trim();
          const after = rest.slice(colon + 1).trim();
          nested[key] = after === "" ? null : parseScalar(after);
          cursor++;
          // absorb the following deeper keys into the same item
          while (cursor < meaningful.length) {
            const next = meaningful[cursor];
            const nextIndent = indentOf(next.line);
            if (nextIndent <= indent) break;
            const nextTrimmed = next.line.trim();
            const nextColon = nextTrimmed.indexOf(":");
            if (nextColon <= 0) break;
            const nextKey = nextTrimmed.slice(0, nextColon).trim();
            const nextValue = nextTrimmed.slice(nextColon + 1).trim();
            if (nextValue === "") {
              cursor++;
              nested[nextKey] = parseBlock(nextIndent + 1);
            } else {
              nested[nextKey] = parseScalar(nextValue);
              cursor++;
            }
          }
          out.push(nested);
        } else {
          out.push(parseScalar(rest));
          cursor++;
        }
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    while (cursor < meaningful.length) {
      const current = meaningful[cursor];
      const indent = indentOf(current.line);
      if (indent < minIndent) break;
      if (indent > firstIndent) {
        return { ok: false, error: "unexpected indentation", line: current.index, column: indent + 1 } as never;
      }

      const trimmed = current.line.trim();
      const colon = trimmed.indexOf(":");
      if (colon <= 0) {
        return {
          ok: false,
          error: "expected \"key: value\"",
          line: current.index,
          column: indent + 1,
        } as never;
      }

      const key = trimmed.slice(0, colon).trim();
      const rest = trimmed.slice(colon + 1).trim();

      cursor++;

      if (rest === "") {
        out[key] = parseBlock(indent + 1);
      } else {
        out[key] = parseScalar(rest);
      }
    }
    return out;
  }

  const value = parseBlock(0);

  if (cursor < meaningful.length) {
    const leftover = meaningful[cursor];
    return {
      ok: false,
      error: "could not parse the rest of the document",
      line: leftover.index,
      column: indentOf(leftover.line) + 1,
    };
  }

  return {
    ok: true,
    value,
    bytes: byteLength(text),
    nodes: countNodes(value),
  };
}
