import { memoryKeys } from "./memory.js";
import { listKeys } from "./listing.js";
import { forkKeys } from "./fork.js";
import { hostVersion as version } from "./runtime.js";

// Display labels. The fork adapter separately checks its private API version.
export const verifiedVersions = { fork: "0.4.0-rc.1", listing: "0.4.0-rc.1", memory: "0.4.0-rc.1", dsh: "0.4.0-rc.1", history: "0.4.0-rc.1", search: "0.4.0-rc.1", liveCompact: "10.3.8" };
export const groups = [
  { id: "dsh", name: "DeepSeek Harness", keys: ["inventory", "configuration", "timeline", "terminal", "gateway", "toolSdk", "streamYield"] },
  { id: "history", name: "DeepSeek Harness · Session history", keys: ["historyOpen","historyOlder","historyGuard"] },
  { id: "search", name: "DeepSeek Harness · Session search", keys: ["searchLocal","searchReuse","searchYield"] },
  { id: "liveCompact", name: "Live Compact SQLite", keys: ["compactCards", "compactRoutes", "compactStorage"] },
  { id: "memory", name: "DeepSeek Harness · Session memory", keys: memoryKeys },
  { id: "listing", name: "DeepSeek Harness · Session discovery", keys: listKeys },
  { id: "fork", name: "DeepSeek Harness · Session forks", keys: forkKeys },
];

function packageVersion(ctx, entry) {
  // Match startup-diagnostics: ask the installed runtime resolution rather
  // than reading the package directory on disk, which can change underneath
  // the running Host.
  const name = entry?.options?.name;
  const source = entry?.parent?.tree?.ctx?.baseUrl;
  if (typeof name !== "string" || !name || typeof source !== "string") return null;
  try {
    const value = ctx.get("pluginPackages")?.packageOf(name, source)?.version;
    return typeof value === "string" ? value : null;
  } catch { return null; }
}

export function readStatus(ctx, enabled, observed = new Map(), history = () => null, search = () => null, memory = () => ({}), sdk, listing = () => ({}), fork = () => ({})) {
  const entries = [...(ctx.get("loader")?.entries() ?? [])];
  // Loader resolves conditional expressions and inherited disablement on the entry.
  const active = id => entries.find(e => e.options.id === id && e.fiber?.uid && !e.disabled);
  const compact = active("compaction-spine");
  const running = compact?.options.name === "dsh-live-compact";
  const compactVersion = running ? packageVersion(ctx, compact) : null;
  function lastRead(key) {
    return running && observed.get(key) === enabled(key) ? observed.get(key) : null;
  }
  function threshold(id, key, on, off) {
    const value = active(id)?.fiber.effectiveConfig?.[key];
    return value === on ? true : value === off ? false : null;
  }
  const snapshot = memory();
  const discovery = listing();
  const forks = fork();
  const flags = {
    ...Object.fromEntries(memoryKeys.map(k => [k, snapshot.flags?.[k] ?? null])),
    ...Object.fromEntries(listKeys.map(k => [k, discovery.flags?.[k] ?? null])),
    ...Object.fromEntries(forkKeys.map(k => [k, forks.flags?.[k] ?? null])),
    inventory: active("ghost-performance-inventory") ? enabled("inventory") : null,
    configuration: active("settings") ? enabled("configuration") : null,
    timeline: active("timeline-experimental") && active("ghost-performance-locale") ? enabled("timeline") : null,
    terminal: threshold("optional-terminal-panel", "probeIntervalMs", 2000, 1000),
    gateway: threshold("typert-gateway", "streamOutboxBytes", 262144, 1048576),
    toolSdk: (sdk ? sdk.active() : active("tool-registry-ptc")) ? enabled("toolSdk") : null,
    streamYield: active("llm") ? enabled("streamYield") : null,
    historyOpen: history("historyOpen"),
    historyOlder: history("historyOlder"),
    historyGuard: history("historyGuard"),
    searchLocal: search("searchLocal"),
    searchReuse: search("searchReuse"),
    searchYield: search("searchYield"),
    compactCards: lastRead("compactCards"),
    compactRoutes: lastRead("compactRoutes"),
    compactStorage: lastRead("compactStorage"),
  };
  const actual = { fork: version, listing: packageVersion(ctx, active("session-persistence-jsonl")), memory: packageVersion(ctx, active("session-query-sqlite")), dsh: version, history: version, search: version, liveCompact: compactVersion };
  return { version, nativeSearch: !!ctx.get("sessionSearch"), compactRunning: running, compactVersion,
    targets: groups.map(group => ({ ...group, actualVersion: actual[group.id], verifiedVersion: verifiedVersions[group.id],
      ...(group.id === "liveCompact" ? { running } : {}) })),
    fork: forks.stats, listing: discovery.stats, sdk: sdk?.stats(), memory: snapshot.stats, flags };
}

export function registerStatus(ctx, enabled, observed, history, search, memory, sdk, listing, fork) {
  return ctx.webServer.register({
    kind: "exact", path: "/api/ghost-performance-fix/status", auth: "required",
    handler(req, res, peer) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      if (peer?.principal?.kind !== "owner") res.statusCode = 403;
      else if (req.method !== "GET") res.statusCode = 405;
      else {
        try { return res.end(JSON.stringify(readStatus(ctx, enabled, observed, history, search, memory, sdk, listing, fork))); }
        catch { res.statusCode = 503; }
      }
      res.end("{}");
    },
  });
}
