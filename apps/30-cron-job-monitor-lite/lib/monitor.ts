/**
 * Cron heartbeat evaluation.
 *
 * A cron monitor does one thing: it decides whether a scheduled job is healthy. That
 * sounds trivial and is not, because almost every wrong implementation produces NOISE
 * rather than silence, and noise trains people to ignore alerts.
 *
 *   1. A NEW MONITOR IS NOT DOWN. It has never been expected to ping yet. If the first
 *      evaluation reports "down" for every monitor at creation time, the dashboard is red
 *      the moment you set it up and the operator learns to ignore red. The state while
 *      nothing has arrived and the deadline has not passed is "pending", and it is a
 *      distinct state from "up" -- the job has not proven anything yet.
 *
 *   2. THE DEADLINE IS period + grace, NOT period. A job on a 60-minute schedule that
 *      runs at 60m03s is not late. Comparing against the period alone makes every job
 *      that takes longer than a few seconds alert every single run.
 *
 *   3. A PAUSED MONITOR IS NOT DOWN. It is deliberately not running. Reporting it as down
 *      is technically true and operationally useless.
 *
 *   4. A RUN IN PROGRESS IS NOT LATE. A job that pings "start" and then works for longer
 *      than its period is slow, not dead. The deadline resets when a start ping arrives,
 *      otherwise a long-running job alerts every time it runs.
 *
 *   5. A FAIL PING IS DOWN IMMEDIATELY. Waiting for the deadline to expire on a job that
 *      has already told you it failed is pure delay.
 *
 * Time is compared in whole minutes, because the underlying values are minutes and mixing
 * them with milliseconds is how off-by-a-thousand errors get written.
 */

export type MonitorState = "pending" | "up" | "late" | "down" | "paused" | "running";

export type PingKind = "start" | "success" | "fail";

export const PING_KINDS: PingKind[] = ["start", "success", "fail"];

export function validatePingKind(raw: unknown): PingKind | null {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "start" || value === "success" || value === "fail") {
    return value as PingKind;
  }
  return null;
}

/** Clamp a configured number of minutes to something usable. */
export function clampMinutes(raw: unknown, fallback: number, min = 1, max = 525600): number {
  const value = Math.trunc(Number(raw));
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function slugify(raw: string): string {
  const slug = String(raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return slug || "job";
}

export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** A ping token: random, and compared by equality rather than by length. */
export function newToken(random: () => number = Math.random): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  for (let i = 0; i < 32; i++) {
    token += alphabet[Math.floor(random() * alphabet.length)];
  }
  return token;
}

export interface MonitorInput {
  period_minutes: number;
  grace_minutes: number;
  paused: number | boolean;
}

export interface LastPing {
  kind: string;
  created_at: string;
}

export interface Evaluation {
  state: MonitorState;
  /** Minutes since the last ping, or null when there has never been one. */
  minutes_since: number | null;
  /** How many minutes past the deadline, 0 when not late. */
  minutes_late: number;
  /** Human explanation, so the dashboard never shows a bare colour. */
  reason: string;
}

/**
 * Evaluate one monitor.
 *
 * `now` is a parameter rather than a call to Date.now() inside, so the tests can move the
 * clock instead of sleeping.
 */
export function evaluate(
  monitor: MonitorInput,
  lastPing: LastPing | null,
  now: Date = new Date()
): Evaluation {
  const period = clampMinutes(monitor.period_minutes, 60);

  if (monitor.paused) {
    return {
      state: "paused",
      minutes_since: lastPing ? minutesSince(lastPing.created_at, now) : null,
      minutes_late: 0,
      reason: "monitoring is paused",
    };
  }

  if (!lastPing) {
    // Nothing has ever arrived. This is NOT down: the job has not had a chance to run yet.
    return {
      state: "pending",
      minutes_since: null,
      minutes_late: 0,
      reason: `waiting for the first check-in (expected within ${period} min)`,
    };
  }

  const since = minutesSince(lastPing.created_at, now);

  if (since === null) {
    // An unparseable timestamp should not silently hide a broken monitor.
    return {
      state: "down",
      minutes_since: null,
      minutes_late: 0,
      reason: "the last check-in has an unreadable timestamp",
    };
  }

  // A fail ping is down immediately. Waiting for the deadline to expire on a job that has
  // already said it failed is pure delay.
  if (lastPing.kind === "fail") {
    return {
      state: "down",
      minutes_since: since,
      minutes_late: Math.max(0, since - period),
      reason: "the job reported a failure",
    };
  }

  // A run in progress is slow, not dead. The deadline restarts when it started, so a job
  // that legitimately runs longer than its period does not alert every single run.
  if (lastPing.kind === "start") {
    if (since > period) {
      return {
        state: "running",
        minutes_since: since,
        minutes_late: 0,
        reason: `a run has been in progress for ${since} min (period is ${period})`,
      };
    }
    return {
      state: "running",
      minutes_since: since,
      minutes_late: 0,
      reason: `a run started ${since} min ago`,
    };
  }

  const grace = clampMinutes(monitor.grace_minutes, 0, 0, 1440);
  const deadline = period + grace;

  if (since <= period) {
    return {
      state: "up",
      minutes_since: since,
      minutes_late: 0,
      reason: `last check-in ${since} min ago`,
    };
  }

  if (since <= deadline) {
    // Inside the grace window: late is a warning, not an outage.
    return {
      state: "late",
      minutes_since: since,
      minutes_late: since - period,
      reason: `${since - period} min past the expected check-in, inside the ${grace} min grace window`,
    };
  }

  return {
    state: "down",
    minutes_since: since,
    minutes_late: since - deadline,
    reason: `no check-in for ${since} min (expected every ${period} min, ${grace} min grace)`,
  };
}

function minutesSince(timestamp: string, now: Date): number | null {
  const ms = parseStoredTime(timestamp);
  if (Number.isNaN(ms)) return null;
  const elapsed = now.getTime() - ms;
  // A ping from the future (clock skew) reads as 0 minutes ago rather than negative.
  return Math.max(0, Math.floor(elapsed / 60000));
}

/** Parse a stored timestamp as UTC. Bare SQLite strings get the Z they are missing. */
export function parseStoredTime(text: string): number {
  const raw = String(text ?? "").trim();
  if (!raw) return NaN;
  // "2026-12-03 05:40:00" (SQLite) -> "2026-12-03T05:40:00Z"
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    return Date.parse(raw.replace(" ", "T") + "Z");
  }
  return Date.parse(raw);
}

/**
 * Uptime over the recent history, computed from the ping sequence.
 *
 * Only CLOSED runs count: a success closes a healthy run, a fail closes an outage, and a
 * "start" that never resolved is neither. Counting an unresolved run as healthy would let
 * a job that hangs immediately report 100% uptime, which is exactly the state somebody
 * wants to notice.
 *
 * With no closed runs there is nothing to report, and the answer is null rather than 100
 * or 0 -- a number derived from no data is a confident lie, and the caller renders "no
 * data" instead.
 */
export function uptimePercent(
  pings: { kind: string; created_at: string }[],
  windowMinutes: number,
  now: Date = new Date()
): number | null {
  const window = Math.max(1, Math.trunc(windowMinutes));
  const cutoff = now.getTime() - window * 60000;

  let healthy = 0;
  let failed = 0;

  for (const ping of pings) {
    const ms = parseStoredTime(ping.created_at);
    if (Number.isNaN(ms) || ms < cutoff) continue;
    if (ping.kind === "success") healthy++;
    else if (ping.kind === "fail") failed++;
  }

  const concluded = healthy + failed;
  if (concluded === 0) return null;

  return Math.round((healthy / concluded) * 10000) / 100;
}

/** Whether an alert should be raised, and why. Alerting on every evaluation is spam. */
export function shouldAlert(
  evaluation: Evaluation,
  lastAlertedAt: string | null,
  now: Date = new Date(),
  cooldownMinutes = 30
): boolean {
  if (evaluation.state !== "down") return false;
  if (!lastAlertedAt) return true;

  const ms = parseStoredTime(lastAlertedAt);
  if (Number.isNaN(ms)) return true;

  const since = (now.getTime() - ms) / 60000;
  return since >= cooldownMinutes;
}

export interface MonitorSummary {
  period_minutes: number;
  grace_minutes: number;
  paused: number;
}

export function summarise(
  monitors: MonitorSummary[],
  lastPings: Map<number, LastPing>,
  ids: number[],
  now: Date = new Date()
): Record<MonitorState, number> {
  const counts: Record<MonitorState, number> = {
    pending: 0,
    up: 0,
    late: 0,
    down: 0,
    paused: 0,
    running: 0,
  };

  ids.forEach((id, index) => {
    const monitor = monitors[index];
    if (!monitor) return;
    const state = evaluate(monitor, lastPings.get(id) ?? null, now).state;
    counts[state]++;
  });

  return counts;
}

/** Build the cURL command a user pastes into their crontab. */
export function checkInCommand(origin: string, slug: string, token: string): string {
  const base = String(origin).replace(/\/+$/, "");
  // The token goes in the path, not a query string: a query string lands in access logs
  // and Referer headers, and a cron token is a write credential for this monitor.
  return `curl -fsS -m 10 "${base}/api/ping/${slug}/${token}" > /dev/null`;
}

export function failCommand(origin: string, slug: string, token: string): string {
  const base = String(origin).replace(/\/+$/, "");
  return `curl -fsS -m 10 "${base}/api/ping/${slug}/${token}?kind=fail" > /dev/null`;
}
