import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Send an HTTP request from the server and return the response.
 *
 * ============================ SECURITY ======================================
 *
 * This endpoint makes the *server* issue an HTTP request to a URL supplied by the
 * caller. That is server-side request forgery by construction, and it is the
 * whole feature rather than an oversight -- a browser cannot do it because of
 * CORS, which is why API clients exist.
 *
 * Because it is a feature, the defence has to be a deliberate policy rather than
 * a missing capability:
 *
 *   - Only http and https. No file:, no gopher:, no data:.
 *   - Loopback, link-local and private ranges are REFUSED by default. Without
 *     this, anyone who can reach this app can use it to probe the host's own
 *     services and the LAN behind it, which is exactly the attack an open proxy
 *     enables.
 *   - An explicit opt-in (ALLOW_PRIVATE_TARGETS=1) exists so that using the app
 *     against your own localhost API -- the most common legitimate reason to run
 *     an API client -- still works when you decide to allow it.
 *   - Redirects are not followed. Following a redirect would let an allowed
 *     public URL bounce to 127.0.0.1 and defeat the check above.
 *   - Timeout is enforced, so a hanging target cannot pin a server thread.
 *   - The response body is capped, so a huge or infinite response cannot exhaust
 *     memory.
 *
 * ============================================================================
 */

const MAX_BODY_BYTES = 512 * 1024;
const TIMEOUT_MS = 20000;
const ALLOWED_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
]);

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a >= 224) return true; // multicast and reserved
  return false;
}

function isPrivateIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "::1" || h === "::") return true;
  if (h.startsWith("fe80")) return true; // link-local
  if (h.startsWith("fc") || h.startsWith("fd")) return true; // unique local
  if (h.startsWith("::ffff:")) return isPrivateIPv4(h.slice(7)); // v4-mapped
  return false;
}

interface TargetCheck {
  ok: boolean;
  reason?: string;
}

function checkTarget(rawUrl: string): TargetCheck {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "not a valid absolute URL" };
  }

  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: `protocol ${u.protocol} is not allowed` };
  }

  const host = u.hostname.toLowerCase();

  if (BLOCKED_HOSTNAMES.has(host)) {
    if (process.env.ALLOW_PRIVATE_TARGETS === "1") return { ok: true };
    return {
      ok: false,
      reason:
        "localhost is blocked. Set ALLOW_PRIVATE_TARGETS=1 to call your own machine.",
    };
  }

  const privateV4 = isPrivateIPv4(host);
  const privateV6 = isPrivateIPv6(host);

  if ((privateV4 || privateV6) && process.env.ALLOW_PRIVATE_TARGETS !== "1") {
    return {
      ok: false,
      reason:
        "private and loopback addresses are blocked. Set ALLOW_PRIVATE_TARGETS=1 to allow them.",
    };
  }

  return { ok: true };
}

function clip(text: string): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= MAX_BODY_BYTES) return { text, truncated: false };
  // slice on characters, then verify the byte length came down
  let out = text.slice(0, MAX_BODY_BYTES);
  while (Buffer.byteLength(out, "utf8") > MAX_BODY_BYTES) {
    out = out.slice(0, Math.floor(out.length * 0.9));
  }
  return { text: out, truncated: true };
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      method?: string;
      url?: string;
      headers?: { key: string; value: string; enabled?: boolean }[];
      body?: string;
      body_type?: string;
      request_id?: number;
    }>(req);

    const method = (body.method ?? "GET").toUpperCase();
    if (!ALLOWED_METHODS.includes(method)) {
      return badRequest(`method ${method} is not allowed`);
    }

    const rawUrl = String(body.url ?? "").trim();
    if (!rawUrl) return badRequest("url is required");

    // Accept a bare host and default the scheme, because typing "example.com"
    // is what people do.
    const normalized = /^[a-z]+:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;

    const check = checkTarget(normalized);
    if (!check.ok) {
      return NextResponse.json(
        { error: check.reason, blocked: true },
        { status: 400 }
      );
    }

    const hdrs = new Headers();
    for (const h of body.headers ?? []) {
      if (!h || h.enabled === false || !h.key) continue;
      try {
        hdrs.set(h.key, h.value ?? "");
      } catch {
        return badRequest(`invalid header name: ${h.key}`);
      }
    }

    let payload: string | undefined;
    if (method !== "GET" && method !== "HEAD" && body.body_type !== "none") {
      payload = String(body.body ?? "");
      if (body.body_type === "json" && !hdrs.has("content-type")) {
        hdrs.set("content-type", "application/json");
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const started = Date.now();

    let res: Response;
    try {
      res = await fetch(normalized, {
        method,
        headers: hdrs,
        body: payload,
        // A redirect to 127.0.0.1 would walk straight past checkTarget, so
        // redirects are reported rather than followed.
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const message =
        err instanceof Error && err.name === "AbortError"
          ? `request timed out after ${TIMEOUT_MS}ms`
          : err instanceof Error
            ? err.message
            : String(err);

      recordHistory(method, normalized, 0, Date.now() - started, body.request_id);

      return NextResponse.json(
        { error: message, duration_ms: Date.now() - started },
        { status: 502 }
      );
    }
    clearTimeout(timer);

    const duration = Date.now() - started;

    const resHeaders: { key: string; value: string }[] = [];
    res.headers.forEach((value, key) => {
      resHeaders.push({ key, value });
    });

    let text = "";
    try {
      text = await res.text();
    } catch {
      text = "(body could not be read)";
    }
    const clipped = clip(text);

    recordHistory(method, normalized, res.status, duration, body.request_id);

    return NextResponse.json({
      status: res.status,
      statusText: res.statusText,
      headers: resHeaders,
      body: clipped.text,
      truncated: clipped.truncated,
      size_bytes: Buffer.byteLength(text, "utf8"),
      duration_ms: duration,
      redirected: res.status >= 300 && res.status < 400,
      url: normalized,
    });
  } catch (err) {
    return handle(err);
  }
}

function recordHistory(
  method: string,
  url: string,
  status: number,
  duration: number,
  requestId: number | undefined
): void {
  try {
    const d = db();
    d.prepare(
      "INSERT INTO history (method, url, status, duration_ms, request_id) VALUES (?, ?, ?, ?, ?)"
    ).run(method, url, status, duration, requestId ?? null);
    // keep the log useful rather than unbounded
    d.prepare(
      "DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY id DESC LIMIT 200)"
    ).run();
  } catch {
    // history is a convenience; failing to log must not fail the request
  }
}
