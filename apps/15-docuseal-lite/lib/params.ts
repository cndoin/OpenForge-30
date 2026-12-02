/**
 * Query-parameter helpers.
 *
 * `Number(url.searchParams.get("id"))` looks fine and is wrong: when the parameter
 * is absent, `get` returns null, `Number(null)` is 0, and `Number.isInteger(0)` is
 * true. A list endpoint then takes its own "detail" branch, looks up id 0, finds
 * nothing, and returns 404 — so the list is empty and nothing in the UI says why.
 *
 * These helpers distinguish "absent" from "present but invalid" explicitly.
 */

export function optionalInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

export function requiredInt(raw: string | null): number | null {
  const n = optionalInt(raw);
  return n === null ? null : n;
}
