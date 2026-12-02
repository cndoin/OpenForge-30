/**
 * Vote handling.
 *
 * "One vote per person" is the whole rule and it is the easy one to get wrong.
 * The naive implementation is:
 *
 *     const existing = SELECT ... WHERE post_id = ? AND voter = ?
 *     if (!existing) INSERT ...
 *
 * which has a gap between the check and the insert. Two requests from the same
 * visitor arriving together both find nothing and both insert. The result is a
 * vote count nobody can explain.
 *
 * The fix is the UNIQUE index on (post_id, voter) combined with an INSERT that
 * tolerates the constraint: the database decides, atomically, and the code maps
 * the refusal to "already voted" instead of an error.
 *
 * The denormalised `posts.votes` counter is then recomputed from the votes table
 * after every change rather than incremented. A derived counter that is maintained
 * by arithmetic drifts the moment any path forgets to update it; recounting is
 * O(votes for one post) and always correct.
 */

export const STATUSES = ["open", "planned", "in_progress", "done", "declined"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  open: "Open",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  declined: "Declined",
};

export interface VoterIdentity {
  voter: string;
  created: boolean;
}

const VOTER_RE = /^[a-zA-Z0-9._@-]{1,120}$/;

export function validateVoter(raw: unknown): string | null {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  // The voter id is supplied by the client because there is no login. It is not a
  // security boundary and the README says so: it prevents accidental double voting
  // from one browser, not deliberate ballot stuffing.
  if (!VOTER_RE.test(v)) return null;
  return v;
}

export function validateStatus(raw: unknown): Status | null {
  return (STATUSES as readonly string[]).includes(String(raw))
    ? (String(raw) as Status)
    : null;
}
