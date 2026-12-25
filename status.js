import { hostVersion as version } from "./runtime.js";

export function readStatus(ctx, enabled, observed = new Map()) {
  const entries = [...(ctx.get("loader")?.entries() ?? [])];
  // Loader resolves conditional expressions and inherited disablement on the entry.
  const active = id => entries.find(e => e.options.id === id && e.fiber?.uid && !e.disabled);
  const compact = active("compaction-spine");
  const running = compact?.options.name === "dsh-live-compact";
  function lastRead(key) {
    return running && observed.get(key) === enabled(key) ? observed.get(key) : null;
  }
  function threshold(id, key, on, off) {
    const value = active(id)?.fiber.effectiveConfig?.[key];
    return value === on ? true : value === off ? false : null;
  }
  return { version, compactRunning: running, flags: {
    inventory: active("ghost-performance-inventory") ? enabled("inventory") : null,
    configuration: active("settings") ? enabled("configuration") : null,
    timeline: active("timeline-experimental") && active("ghost-performance-locale") ? enabled("timeline") : null,
    terminal: threshold("optional-terminal-panel", "probeIntervalMs", 2000, 1000),
    gateway: threshold("typert-gateway", "streamOutboxBytes", 262144, 1048576),
    compactCards: lastRead("compactCards"),
    compactRoutes: lastRead("compactRoutes"),
  } };
}

export function registerStatus(ctx, enabled, observed) {
  return ctx.webServer.register({
    kind: "exact", path: "/api/ghost-performance-fix/status", auth: "required",
    handler(req, res, peer) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      if (peer?.principal?.kind !== "owner") res.statusCode = 403;
      else if (req.method !== "GET") res.statusCode = 405;
      else {
        try { return res.end(JSON.stringify(readStatus(ctx, enabled, observed))); }
        catch { res.statusCode = 503; }
      }
      res.end("{}");
    },
  });
}
