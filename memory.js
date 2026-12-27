import { getHeapStatistics } from "node:v8";
import { resolveHost } from "./runtime.js";

const Engine = await (async () => {
  try { return (await import(resolveHost("dsh-session-query-sqlite"))).SqliteSessionQueryEngine; }
  catch { return null; }
})();
const keys = ["memoryCopy", "memoryQueue", "memoryCache", "memoryPressure", "memoryStats"];
const heap = () => getHeapStatistics().used_heap_size;
const mib = bytes => Math.round(bytes / 1048576);

// Queue before the native revision check, never between stat and open.
// Re-enter the original method with the aborted signal to preserve its error type.
function serial(onWait) {
  const waiting = new Set();
  let busy = false;
  function advance() {
    busy = false;
    waiting.values().next().value?.();
  }
  return (run, signal) => new Promise((resolve, reject) => {
    function start() {
      waiting.delete(start);
      signal?.removeEventListener("abort", start);
      const cancelled = signal?.aborted;
      if (!cancelled) busy = true;
      const result = Promise.resolve().then(run);
      if (!cancelled) result.then(advance, advance);
      result.then(resolve, reject);
    }
    if (!busy || signal?.aborted) return start();
    waiting.add(start);
    onWait();
    signal?.addEventListener("abort", start, { once: true });
  });
}

export function setupMemory(ctx, enabled, underPressure = () => heap() >= getHeapStatistics().heap_size_limit * 0.7) {
  let current;
  ctx.inject(["sessionQuery"], scope => scope.effect(() => {
    const service = scope.get("sessionQuery");
    const db = service?.[Symbol.for("cordis.original")] ?? service;
    if (!Engine || !(db instanceof Engine)) return;
    const reader = db._observations, corpus = db._corpus;
    if (!(reader?.cache instanceof Map) || !Number.isInteger(reader.cacheCapacity) ||
        typeof corpus?.load !== "function" || typeof reader.read !== "function" ||
        typeof reader.evictPastCapacity !== "function" || !Object.isExtensible(reader) || !Object.isExtensible(db)) return;
    const queue = serial(() => { if (enabled("memoryStats")) queued++; }), hooks = [], counters = {};
    const limit = getHeapStatistics().heap_size_limit;
    let reused = 0, queued = 0, evicted = 0;
    function hook(target, key, wrap) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      const fn = wrap(target[key]);
      target[key] = fn;
      const active = () => target[key] === fn;
      hooks.push({ active, restore() {
        if (!active()) return;
        if (descriptor) Object.defineProperty(target, key, descriptor); else delete target[key];
      }});
    }
    async function measure(key, run) {
      if (!enabled("memoryStats")) return run();
      const row = counters[key] ??= { calls: 0, errors: 0, maxMs: 0, maxHeapDeltaMiB: 0, maxEvents: 0 };
      row.calls++;
      const start = performance.now(), before = heap();
      try {
        const value = await run();
        if (value.source !== "live") row.maxEvents = Math.max(row.maxEvents, value.events?.length ?? 0);
        return value;
      } catch (error) { row.errors++; throw error; }
      finally {
        row.maxMs = Math.max(row.maxMs, Math.round(performance.now() - start));
        row.maxHeapDeltaMiB = Math.max(row.maxHeapDeltaMiB, mib(heap() - before));
      }
    }

    // Both native methods detach the returned events with snapshotSessionEvent.
    // Only substitute their private load for one call. Other corpus clients still
    // receive detached logs, including any calls running concurrently.
    const methods = ["_readEvent", "readSession"];
    const compatible = methods.every(k => typeof db[k] === "function" && db[k] === Engine.prototype[k]);
    if (!compatible) return;
    for (const key of methods) hook(db, key, original => function(...args) {
      if (!enabled("memoryCopy") && !enabled("memoryQueue") && !enabled("memoryStats")) return original.apply(this, args);
      return measure(key, () => {
        const session = scope.get("sessions")?.get(args[0]);
        if (!session) {
          const read = () => original.apply(this, args);
          return enabled("memoryQueue") ? queue(read, args[4]) : read();
        }
        if (!enabled("memoryCopy") || typeof session.readEvents !== "function") return original.apply(this, args);
        const load = async (id, signal) => {
          signal?.throwIfAborted();
          const header = structuredClone(session.header), inheritedEventCount = session.inheritedEventCount;
          const events = await session.readEvents();
          signal?.throwIfAborted();
          if (!Object.isFrozen(events)) return corpus.load(id, signal);
          if (enabled("memoryStats")) reused++;
          return { header, inheritedEventCount, events };
        };
        const receiver = new Proxy(this, { get: (target, k) => k === "_corpus" ? { load } : target[k] });
        return original.apply(receiver, args);
      });
    });

    hook(reader, "read", original => function(id, options) {
      if (!enabled("memoryQueue") && !enabled("memoryStats")) return original.call(this, id, options);
      const read = () => measure("observe", () => original.call(this, id, options));
      if (!enabled("memoryQueue") || scope.get("sessions")?.get(id)) return read();
      return queue(read, options?.signal);
    });
    // Keep the native LRU, store guard and lease refcounts. Never change the
    // configured capacity, even temporarily, or remove a live Session.
    hook(reader, "evictPastCapacity", original => function(keep) {
      let capacity = this.cacheCapacity;
      if (enabled("memoryCache")) capacity = Math.min(capacity, 1);
      if (enabled("memoryPressure") && underPressure()) capacity = 0;
      if (capacity === this.cacheCapacity) return original.call(this, keep);
      const before = this.cache.size;
      const result = original.call({ cache: this.cache, cacheCapacity: capacity }, keep);
      if (enabled("memoryStats")) evicted += before - this.cache.size;
      return result;
    });
    const timer = setInterval(() => {
      if (reader.cache.size && (enabled("memoryPressure") || enabled("memoryCache"))) reader.evictPastCapacity();
    }, 5000);
    timer.unref();
    current = () => ({
      flags: Object.fromEntries(keys.map(k => [k, hooks.every(h => h.active()) ? enabled(k) : null])),
      ...(enabled("memoryStats") ? { stats: { heapMiB: mib(heap()), limitMiB: mib(limit), cached: reader.cache.size, reused, queued, evicted, counters } } : {}),
    });
    return () => { clearInterval(timer); current = undefined; for (const h of hooks) h.restore(); };
  }));
  return () => current?.() ?? { flags: Object.fromEntries(keys.map(k => [k, null])) };
}
