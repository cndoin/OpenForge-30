/**
 * Envelope and signing rules.
 *
 * Three rules decide whether a completed document is trustworthy, and all three are
 * the kind of thing that looks fine in a demo and is wrong in use:
 *
 *   1. An envelope is complete only when EVERY field on it is signed. Completion
 *      is therefore DERIVED from the fields, never set by hand. A flag somebody
 *      has to remember to set will eventually be set by the wrong code path.
 *
 *   2. A field can be signed only once. Signing it again would overwrite the
 *      previous signature and its timestamp, which is precisely the record the
 *      document exists to preserve.
 *
 *   3. A signer may sign only their own role's fields. Without this, the first
 *      recipient can sign everywhere and the "two-party" agreement is one party.
 *
 * Rule 2 is enforced with a conditional UPDATE whose affected-row count decides the
 * winner, so two simultaneous submissions cannot both succeed.
 */

export const FIELD_TYPES = ["signature", "initials", "date", "text"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const ENVELOPE_STATUSES = ["pending", "completed", "declined"] as const;
export type EnvelopeStatus = (typeof ENVELOPE_STATUSES)[number];

export interface FieldRow {
  id: number;
  envelope_id: number;
  field_id: number;
  role: string;
  label: string;
  field_type: string;
  value: string;
  signed_at: string | null;
}

export function validateFieldType(raw: unknown): FieldType | null {
  return (FIELD_TYPES as readonly string[]).includes(String(raw))
    ? (String(raw) as FieldType)
    : null;
}

export function validateRole(raw: unknown): string | null {
  const role = String(raw ?? "").trim();
  if (!role) return null;
  if (role.length > 60) return null;
  if (!/^[a-zA-Z0-9 _-]+$/.test(role)) return null;
  return role;
}

export function validateValue(fieldType: string, raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;

  switch (fieldType) {
    case "date": {
      // Accept only a real calendar date in ISO form. A signature document with
      // "next tuesday" as its date is not a document anybody can rely on.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
      const parsed = new Date(value + "T00:00:00Z");
      if (Number.isNaN(parsed.getTime())) return null;
      if (parsed.toISOString().slice(0, 10) !== value) return null;
      return value;
    }
    case "initials": {
      if (value.length > 8) return null;
      return value;
    }
    case "text": {
      if (value.length > 500) return null;
      return value;
    }
    case "signature": {
      // A typed signature. The real product draws on a canvas; this stores the
      // typed name and says so rather than pretending a PNG was captured.
      if (value.length > 200) return null;
      return value;
    }
    default:
      return null;
  }
}

export interface CompletionInput {
  signed_at: string | null;
}

/**
 * Derive the envelope status from its fields.
 *
 * `declined` is sticky: once a recipient declines, signing the remaining fields
 * must not quietly turn the document back into a pending or completed one.
 */
export function deriveEnvelopeStatus(
  fields: CompletionInput[],
  current: string
): EnvelopeStatus {
  if (current === "declined") return "declined";
  if (fields.length === 0) return "pending";

  const signed = fields.filter((f) => f.signed_at !== null).length;
  return signed === fields.length ? "completed" : "pending";
}

export function progressOf(fields: CompletionInput[]): {
  signed: number;
  total: number;
  percent: number;
} {
  const total = fields.length;
  const signed = fields.filter((f) => f.signed_at !== null).length;
  return {
    signed,
    total,
    percent: total === 0 ? 0 : Math.round((signed / total) * 100),
  };
}
