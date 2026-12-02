/**
 * Shared column model for the Airtable clone.
 *
 * A spreadsheet-like tool needs a schema the user can change at runtime, which
 * rules out real SQL columns. Instead each table has a JSON column list and each
 * row is a JSON object keyed by column id.
 *
 * Keeping the validation in one module rather than copy-pasting it into two route
 * handlers is not tidiness for its own sake: the create and the update paths got
 * out of sync in the first draft and one of them accepted a column type the
 * renderer did not know about, which produced rows that displayed as blank cells
 * with no explanation.
 */

export const COLUMN_TYPES = [
  "text",
  "number",
  "select",
  "checkbox",
  "date",
] as const;

export type ColumnType = (typeof COLUMN_TYPES)[number];

export interface Column {
  id: string;
  name: string;
  type: ColumnType;
  options?: string[];
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
  value?: Column[];
}

export function validateColumns(raw: unknown): ValidationResult {
  if (!Array.isArray(raw)) return { ok: false, error: "columns must be an array" };
  if (raw.length === 0) return { ok: false, error: "a table needs at least one column" };
  if (raw.length > 40) return { ok: false, error: "at most 40 columns" };

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const out: Column[] = [];

  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] as Partial<Column> | null;
    if (!c || typeof c !== "object") {
      return { ok: false, error: `column ${i} is not an object` };
    }
    if (typeof c.id !== "string" || !c.id) {
      return { ok: false, error: `column ${i} has no id` };
    }
    if (seenIds.has(c.id)) {
      return { ok: false, error: `duplicate column id: ${c.id}` };
    }
    seenIds.add(c.id);

    const name = String(c.name ?? "").trim();
    if (!name) return { ok: false, error: `column ${i} has no name` };
    if (name.length > 60) return { ok: false, error: `column ${i} name too long` };
    if (seenNames.has(name.toLowerCase())) {
      return { ok: false, error: `duplicate column name: ${name}` };
    }
    seenNames.add(name.toLowerCase());

    if (typeof c.type !== "string" || !COLUMN_TYPES.includes(c.type as ColumnType)) {
      return { ok: false, error: `column ${i} has unknown type ${String(c.type)}` };
    }

    const col: Column = { id: c.id, name, type: c.type as ColumnType };

    if (c.type === "select") {
      const options = Array.isArray(c.options)
        ? c.options.map((o) => String(o).trim()).filter(Boolean)
        : [];
      if (options.length === 0) {
        return { ok: false, error: `column "${name}" is a select with no options` };
      }
      col.options = options.slice(0, 50);
    }

    out.push(col);
  }

  return { ok: true, value: out };
}

/**
 * Coerce one cell value against its column definition.
 *
 * The point is not to be strict for its own sake. A number column holding the
 * string "twelve" cannot be summed, and a select holding a value that is not in
 * its options renders as an empty pill -- both fail silently at display time. It
 * is far better to reject the write.
 */
export function coerceCell(
  column: Column,
  raw: unknown
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: "" };
  }

  switch (column.type) {
    case "text":
    case "date": {
      const s = String(raw);
      if (s.length > 5000) {
        return { ok: false, error: `"${column.name}" is too long` };
      }
      if (column.type === "date" && s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return { ok: false, error: `"${column.name}" must be YYYY-MM-DD` };
      }
      return { ok: true, value: s };
    }
    case "number": {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) {
        return { ok: false, error: `"${column.name}" must be a number` };
      }
      return { ok: true, value: n };
    }
    case "checkbox": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const s = String(raw).toLowerCase();
      if (s === "true" || s === "1" || s === "yes") return { ok: true, value: true };
      if (s === "false" || s === "0" || s === "no" || s === "") {
        return { ok: true, value: false };
      }
      return { ok: false, error: `"${column.name}" must be true or false` };
    }
    case "select": {
      const s = String(raw);
      if (!(column.options ?? []).includes(s)) {
        return {
          ok: false,
          error: `"${s}" is not an option for "${column.name}"`,
        };
      }
      return { ok: true, value: s };
    }
    default:
      return { ok: false, error: `unknown column type for "${column.name}"` };
  }
}

export interface RowValidation {
  ok: boolean;
  error?: string;
  value?: Record<string, string | number | boolean>;
}

export function validateRow(columns: Column[], raw: unknown): RowValidation {
  if (raw === null || raw === undefined) return { ok: true, value: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "row data must be an object" };
  }

  const byId = new Map(columns.map((c) => [c.id, c]));
  const source = raw as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};

  for (const [key, value] of Object.entries(source)) {
    const col = byId.get(key);
    // An unknown key means the client is writing to a column that no longer
    // exists, which happens when two tabs are open and one deletes a column.
    // Dropping it silently would lose data without telling anyone.
    if (!col) return { ok: false, error: `unknown column: ${key}` };

    const cell = coerceCell(col, value);
    if (!cell.ok) return { ok: false, error: cell.error };
    out[key] = cell.value;
  }

  return { ok: true, value: out };
}
