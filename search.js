import { createHash } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { resolveHost } from "./runtime.js";

// Optional provider. Profiles without SQLite must still load the rest of Fix.
const host = await (async () => {
  try {
    const { SqliteSessionQueryEngine } = await import(resolveHost("dsh-session-query-sqlite"));
    const query = await import(resolveHost("dsh-session-query"));
    return { Engine: SqliteSessionQueryEngine, ...query };
  } catch { return null; }
})();

function check(signal) {
  if (signal?.aborted) throw new host.SessionQueryError("session-search aborted", "SESSION_QUERY_ABORTED");
}

// Reproduce the native fingerprint byte for byte. Keep only the rolling hash
// and weak references, never event text or rows of search results.
async function fingerprint(cut, cache, pause) {
  const { session, header, inheritedEventCount, events } = cut;
  const prefix = JSON.stringify({ header, inheritedEventCount }).slice(0,-1) + ',"events":[';
  const previous = cache?.get(session);
  let start = 0, hash;
  if (previous?.prefix === prefix && previous.length <= events.length) {
    const prior = previous.events.deref();
    if (prior === events) return { digest: previous.fingerprint };
    if (prior && prior.every((e, i) => e === events[i])) {
      hash = previous.hash.copy();
      start = prior.length;
    }
  }
  hash ??= createHash("sha256").update(prefix);
  let bytes = 0;
  for (let i = start; i < events.length; i++) {
    const json = JSON.stringify(events[i]);
    if (i) hash.update(",");
    hash.update(json);
    bytes += json.length;
    if (pause && (bytes >= 262144 || i % 128 === 127)) { await pause(); bytes = 0; }
  }
  const fingerprint = hash.copy().update("]}").digest("base64url");
  cache?.set(session, { prefix, length: events.length, events: new WeakRef(events), hash, fingerprint });
  return { digest: fingerprint, start, previous: previous?.fingerprint };
}

async function observe(engine, indexed, signal, target, cache, batch) {
  const fallback = () => engine._observeStable(indexed, signal);
  const binding = engine._persistenceBinding, store = binding.service;
  if (engine._lastPersistenceIdentity !== undefined && engine._lastPersistenceIdentity !== binding.identity) return fallback();
  if (target !== undefined && store && typeof store.stat !== "function") return fallback();
  const sessions = engine.ctx.sessions;
  const list = () => target === undefined ? sessions.list() : [sessions.get(target)].filter(Boolean);
  const initial = new Map(list().map(s => [s.id, s]));
  const stable = () => {
    const current = list();
    return engine._persistenceBinding === binding && initial.size === current.length && current.every(s => initial.get(s.id) === s);
  };
  const pause = batch ? async () => { check(signal); await yieldTurn(); check(signal); } : null;
  // Delegate revision checks, interrupted-turn recovery and cold projection to
  // the original observer. Live sessions are handled separately below.
  const disk = store && { identity: binding.identity, service: {
    async list(options) {
      if (target === undefined) return store.list(options);
      const item = await store.stat(target, options);
      if (item && item.header.id !== target) throw new Error("Session metadata id mismatch");
      return item ? [item] : [];
    },
    async open(...args) { if (pause) await pause(); return store.open(...args); },
  } };
  const view = { _lastPersistenceIdentity: engine._lastPersistenceIdentity, _persistenceBinding: disk ?? binding,
    ctx: { sessions: { list: () => [], get: id => initial.get(id) } } };
  const { persisted } = await engine._observeStable.call(view, indexed, signal);
  check(signal);
  if (!stable()) return fallback();
  const rows = engine._requireDb().prepare("SELECT id, fingerprint, persisted FROM temp.live_sessions").all();
  const live = new Map(), existing = new Map(rows.map(row => [row.id, row]));
  // Native reconciliation treats omission as deletion. Carry forward untouched
  // metadata so unrelated persistent and temporary index rows are never removed.
  if (target !== undefined) {
    if (store) for (const [id, row] of indexed) if (id !== target) persisted.set(id, row);
    for (const row of rows) if (row.id !== target) {
      if (!row.persisted && persisted.has(row.id)) return fallback();
      if (row.persisted) persisted.set(row.id, indexed.get(row.id) ?? {});
      live.set(row.id, { header: { id: row.id }, fingerprint: row.fingerprint });
    }
  }
  // Capture every immutable snapshot synchronously at the same cut before yielding.
  const cuts = [];
  for (const session of initial.values()) {
    const header = structuredClone(session.header), events = session.snapshotEvents();
    if (header.id !== session.id || !Object.isFrozen(events)) return fallback();
    const durable = persisted.get(session.id);
    if (durable) host.assertSessionHeadersCompatible(header, durable.header);
    cuts.push({ session, header, inheritedEventCount: session.inheritedEventCount, events });
  }
  for (const cut of cuts) {
    if (pause) await pause();
    const { header, inheritedEventCount, events } = cut;
    const { digest, start, previous } = await fingerprint(cut, cache, pause);
    const row = existing.get(header.id);
    const unchanged = row?.fingerprint === digest && row.persisted === Number(persisted.has(header.id));
    // A replacement can shadow older events. Reproject the changed session as
    // a unit with the Host classifier; never assume an append-only FTS surface.
    const documents = unchanged ? undefined : host.buildSessionEventSearchDocuments(header.id, events);
    const appendFrom = start && row?.fingerprint === previous && start < events.length &&
      events.slice(start).every(e => e.surfaceOp === undefined || e.surfaceOp === "append") ? start : 0;
    live.set(header.id, { header, inheritedEventCount, documents, fingerprint: digest, appendFrom, previous });
  }
  check(signal);
  if (!stable()) return fallback();
  return { persistenceBinding: binding, persisted, live };
}

// Only the per-connection TEMP index can take this path. The native method
// still owns header bindings, FTS escaping, insertion and transaction rollback.
function replaceLive(engine, entry, generation, persisted) {
  if (!entry.appendFrom || !engine._requireDb().isTransaction) {
    return engine._replaceLiveSession(entry, generation, persisted);
  }
  const delta = { ...entry, documents: entry.documents.filter(doc => doc.seq >= entry.appendFrom) };
  const writer = new Proxy(engine, { get(db, key) {
    if (key !== "_deleteSession") return db[key];
    return (source, id) => {
      if (source !== "live" || id !== entry.header.id) throw new Error("Unexpected index target");
      const result = db._requireDb().prepare("DELETE FROM temp.live_sessions WHERE id = ? AND fingerprint = ?").run(id, entry.previous);
      if (result.changes !== 1) throw new Error("Live session changed before append");
    };
  } });
  engine._replaceLiveSession.call(writer, delta, generation, persisted);
}

export function installSearch(engine, enabled) {
  if (!host?.Engine || !(engine instanceof host.Engine) ||
      !["_observeStable", "_reconcile", "_requireDb", "_deleteSession", "_replaceLiveSession",
        "searchSessions", "searchEvents"].every(k => typeof engine[k] === "function")) return;
  const restorers = [], checks = [];
  let cache = new WeakMap();
  const stop = () => { cache = undefined; restorers.forEach(restore => restore()); };
  for (const key of ["searchEvents", "searchSessions"]) {
    const original = engine[key], own = Object.getOwnPropertyDescriptor(engine, key);
    function search(request, ...args) {
      const current = cache;
      if (!current) return original.call(this, request, ...args);
      const local = key === "searchEvents" && enabled("searchLocal");
      const reuse = enabled("searchReuse"), batch = enabled("searchYield");
      if (!local && !reuse && !batch) return original.call(this, request, ...args);
      const target = local && request ? Object.getOwnPropertyDescriptor(request, "sessionId")?.value : undefined;
      if (local && typeof target !== "string") return original.call(this, request, ...args);
      // Scope the observation to this invocation only, including while queued.
      // Native validation, serialization, transaction, query and cursors stay in charge.
      const receiver = new Proxy(this, { get(db, name) {
        if (name === "_observeStable") return (indexed, signal) => observe(db, indexed, signal, target, reuse ? current : null, batch);
        if (reuse && name === "_replaceLiveSession") return (...values) => replaceLive(db, ...values);
        return db[name];
      } });
      return original.call(receiver, request, ...args);
    }
    const attached = () => Object.getOwnPropertyDescriptor(engine, key)?.value === search;
    checks.push(attached);
    restorers.push(() => {
      if (!attached()) return;
      if (own) Object.defineProperty(engine, key, own); else delete engine[key];
    });
    try {
      if ((own && !own.writable) || !Reflect.set(engine, key, search) || !attached()) return stop();
    } catch { return stop(); }
  }
  stop.active = () => !!cache && checks.every(check => check());
  return stop;
}

export function setupSearch(ctx, enabled) {
  // Web mounts a disabled root and a separate first-search engine inside
  // optional-session-search. Resolve each provider in its own Loader scope.
  const installed = new Map();
  let disposed = false, queued = false;
  function refresh() {
    queued = false;
    if (disposed || !host?.Engine) return;
    const providers = new Set();
    // The dedicated provider owns both tool and sidebar searches. Never modify its index.
    const entries = [...(ctx.get("loader")?.entries() ?? [])];
    const native = ctx.get("sessionSearch") || entries.some(entry =>
      entry.options?.id === "session-search-sqlite" && entry.options.name === "@deepseek-ai/dsh-session-search-sqlite");
    function add(scope) {
      if (native) return;
      const query = scope?.get("sessionQuery");
      const engine = query?.[Symbol.for("cordis.original")] ?? query;
      if (engine instanceof host.Engine && engine.config?.openAt !== "never" && !engine._closed) providers.add(engine);
    }
    add(ctx);
    for (const entry of entries) {
      if (entry.options?.name === "@deepseek-ai/dsh-session-query-sqlite" && !entry.disabled) add(entry.ctx);
    }
    for (const [engine, stop] of installed) {
      if (providers.has(engine)) continue;
      stop();
      installed.delete(engine);
    }
    for (const engine of providers) {
      if (installed.has(engine)) continue;
      const stop = installSearch(engine, enabled);
      if (stop) installed.set(engine, stop);
    }
  }
  function schedule() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(refresh);
  }
  ctx.on("internal/service", name => {
    if (name === "sessionSearch" || name === "sessionQuery" || name === "loader") schedule();
  }, { global: true });
  ctx.on("app-boot/config-reload", schedule, { global: true });
  ctx.effect(() => {
    schedule();
    return () => {
      disposed = true;
      for (const stop of installed.values()) stop();
      installed.clear();
    };
  });
  return key => installed.size && [...installed.values()].every(stop => stop.active()) ? enabled(key) : null;
}
