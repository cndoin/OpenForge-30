import { NextResponse } from "next/server";
import { handle } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * The tracking script, served from this app so a site can include one line:
 *
 *   <script defer data-domain="example.com" src="https://analytics.example/script.js"></script>
 *
 * Served from a route handler rather than /public so that it is versioned with
 * the ingest endpoint it talks to. A script and an endpoint that drift apart
 * produce silent data loss, which is the failure mode analytics must not have.
 */
export async function GET() {
  const script = `(function () {
  "use strict";

  // data-domain identifies the site. Without it there is nothing to attribute a
  // pageview to, so the script does nothing rather than posting garbage.
  var thisScript = document.currentScript;
  var domain = thisScript && thisScript.getAttribute("data-domain");
  if (!domain) return;

  function origin() {
    return thisScript && thisScript.src ? new URL(thisScript.src).origin : "";
  }

  function device() {
    var w = window.innerWidth || 0;
    if (w < 640) return "mobile";
    if (w < 1024) return "tablet";
    return "desktop";
  }

  function browser() {
    var ua = navigator.userAgent || "";
    if (/Edg\\//.test(ua)) return "Edge";
    if (/OPR\\//.test(ua)) return "Opera";
    if (/Chrome\\//.test(ua)) return "Chrome";
    if (/Safari\\//.test(ua)) return "Safari";
    if (/Firefox\\//.test(ua)) return "Firefox";
    return "Other";
  }

  // A random id kept in localStorage. This is what makes "unique visitors"
  // possible without cookies and without fingerprinting: it is a number we
  // invented, not a property of the device.
  function visitorId() {
    try {
      var k = "pl_visitor";
      var v = localStorage.getItem(k);
      if (!v) {
        v = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(k, v);
      }
      return v;
    } catch (e) {
      // private mode or storage disabled: treat every view as a new visitor
      return "";
    }
  }

  function send() {
    var payload = {
      domain: domain,
      path: location.pathname,
      referrer: document.referrer || "",
      device: device(),
      browser: browser(),
      visitor_id: visitorId(),
    };

    var url = origin() + "/api/event";
    var body = JSON.stringify(payload);

    // sendBeacon survives the page being navigated away from, which is exactly
    // when the last pageview happens. fetch(keepalive) is the fallback.
    if (navigator.sendBeacon) {
      var blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon(url, blob)) return;
    }
    try {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        keepalive: true,
        mode: "cors",
      });
    } catch (e) {
      /* analytics must never break the host page */
    }
  }

  // Count client-side navigations too. Without this an SPA records exactly one
  // pageview for a whole session.
  var lastPath = location.pathname;
  function onNavigate() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    send();
  }

  if (document.readyState === "complete") send();
  else window.addEventListener("load", send, { once: true });

  ["pushState", "replaceState"].forEach(function (m) {
    var orig = history[m];
    if (!orig) return;
    history[m] = function () {
      var r = orig.apply(this, arguments);
      onNavigate();
      return r;
    };
  });
  window.addEventListener("popstate", onNavigate);
})();
`;

  return new NextResponse(script, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
