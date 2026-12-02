/**
 * Status derivation.
 *
 * The defining correctness rule of a status page is that the component status and
 * the incident list cannot disagree. If there is an open critical incident naming
 * "API" and the API row says "operational", the page is lying, and people make
 * decisions on it.
 *
 * So a component's displayed status is DERIVED from the incidents currently open
 * against it, not independently stored and updated by hand. The stored `status`
 * column is kept as a manual override for planned maintenance and for the initial
 * value, but any open incident wins over it. That precedence is the whole design:
 *
 *     open incident impact  >  manual override  >  operational
 *
 * Within multiple open incidents the worst impact wins. A partial outage does not
 * become "minor" because a lesser incident was filed afterwards.
 */

export const COMPONENT_STATUSES = [
  "operational",
  "degraded_performance",
  "partial_outage",
  "major_outage",
  "under_maintenance",
] as const;
export type ComponentStatus = (typeof COMPONENT_STATUSES)[number];

export const IMPACTS = ["minor", "major", "critical"] as const;
export type Impact = (typeof IMPACTS)[number];

export const INCIDENT_STATUSES = [
  "investigating",
  "identified",
  "monitoring",
  "resolved",
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const SUBSCRIBER_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How bad a component status is. Higher is worse. */
export const COMPONENT_SEVERITY: Record<ComponentStatus, number> = {
  operational: 0,
  under_maintenance: 1,
  degraded_performance: 2,
  partial_outage: 3,
  major_outage: 4,
};

export const COMPONENT_LABEL: Record<ComponentStatus, string> = {
  operational: "Operational",
  degraded_performance: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  under_maintenance: "Under maintenance",
};

export const IMPACT_LABEL: Record<Impact, string> = {
  minor: "Minor",
  major: "Major",
  critical: "Critical",
};

export const INCIDENT_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
};

/**
 * What impact does an open incident have on a component?
 *
 * A critical incident is a major outage. A major incident is a partial outage. A
 * minor incident is degraded performance. Anything else (a maintenance window
 * incident, whose impact field is not one of the three) leaves the component as it
 * was.
 */
export function impactToComponentStatus(impact: string): ComponentStatus | null {
  switch (impact) {
    case "critical":
      return "major_outage";
    case "major":
      return "partial_outage";
    case "minor":
      return "degraded_performance";
    default:
      return null;
  }
}

export interface OpenIncidentForComponent {
  impact: string;
}

/**
 * Derive one component's status.
 *
 * @param stored   the manual override column
 * @param open     open incidents attached to this component, not resolved
 */
export function deriveComponentStatus(
  stored: string,
  open: OpenIncidentForComponent[]
): ComponentStatus {
  let worst: ComponentStatus = (COMPONENT_STATUSES as readonly string[]).includes(
    stored
  )
    ? (stored as ComponentStatus)
    : "operational";

  for (const incident of open) {
    const fromIncident = impactToComponentStatus(incident.impact);
    if (!fromIncident) continue;
    if (COMPONENT_SEVERITY[fromIncident] > COMPONENT_SEVERITY[worst]) {
      worst = fromIncident;
    }
  }

  return worst;
}

/**
 * The banner at the top of the page.
 *
 * Same rule one level up: the page says "Major outage" if any component is in a
 * major outage, because a visitor does not care that the outage is scoped.
 */
export function overallStatus(statuses: ComponentStatus[]): {
  status: ComponentStatus;
  label: string;
} {
  if (statuses.length === 0) {
    return { status: "operational", label: "All systems operational" };
  }

  let worst: ComponentStatus = "operational";
  for (const s of statuses) {
    if (COMPONENT_SEVERITY[s] > COMPONENT_SEVERITY[worst]) worst = s;
  }

  const label =
    worst === "major_outage"
      ? "Major service outage"
      : worst === "partial_outage"
        ? "Partial service outage"
        : worst === "degraded_performance"
          ? "Degraded performance"
          : worst === "under_maintenance"
            ? "Scheduled maintenance in progress"
            : "All systems operational";

  return { status: worst, label };
}

/** Uptime for a component over the last N days, from resolved incident durations. */
export function uptimePercent(
  incidents: { impact: string; created_at: string; resolved_at: string | null }[],
  days = 30
): number {
  const windowMs = days * 24 * 3600_000;
  const now = Date.now();
  const start = now - windowMs;

  let downtime = 0;
  for (const inc of incidents) {
    const started = new Date(inc.created_at.replace(" ", "T") + "Z").getTime();
    const ended = inc.resolved_at
      ? new Date(inc.resolved_at.replace(" ", "T") + "Z").getTime()
      : now;

    const from = Math.max(started, start);
    const to = Math.min(ended, now);
    if (to <= from) continue;

    // A critical incident does not remove the service entirely for its whole
    // duration; weighting by impact keeps the number meaningful instead of
    // reporting a 99.2% service as 40%.
    const weight = inc.impact === "critical" ? 1 : inc.impact === "major" ? 0.5 : 0.2;
    downtime += (to - from) * weight;
  }

  const pct = 100 - (downtime / windowMs) * 100;
  return Math.max(0, Math.min(100, Number(pct.toFixed(3))));
}

export function validateImpact(raw: unknown): Impact | null {
  return (IMPACTS as readonly string[]).includes(String(raw))
    ? (String(raw) as Impact)
    : null;
}

export function validateIncidentStatus(raw: unknown): IncidentStatus | null {
  return (INCIDENT_STATUSES as readonly string[]).includes(String(raw))
    ? (String(raw) as IncidentStatus)
    : null;
}

export function validateComponentStatus(raw: unknown): ComponentStatus | null {
  return (COMPONENT_STATUSES as readonly string[]).includes(String(raw))
    ? (String(raw) as ComponentStatus)
    : null;
}
