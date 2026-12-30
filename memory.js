import { AsyncLocalStorage } from "node:async_hooks";
import { getHeapStatistics } from "node:v8";
import { resolveHost } from "./runtime.js";

const { Engine, QueryError } = await (async () => {
  try {
    const { SqliteSessionQueryEngine: Engine } = await import(resolveHost("dsh-session-query-sqlite"));
    const { SessionQueryError: QueryError } = await import(resolveHost("dsh-session-query"));
    return { Engine, QueryError };
  } catch { return {}; }
})();
export const memoryKeys = ["memoryCopy", "memoryQueue", "memoryCache", "memoryPressure", "memoryStats", "memoryBudget"];
const heap = () => getHeapStatistics().used_heap_size;
const mib = bytes => Math.round(bytes / 1048576);

// Only descendants of the *current* call may bypass its queue. A timer from
// an older call must not inherit permission to bypass a later owner.
function serial(onWait) {
  const context = new AsyncLocalStorage(), waiting = new Set();
  let owner;
  const queue = (run, signal, cancel) => {
    if (signal?.aborted) return cancel();
    if (owner && context.getStore() === owner) return run();
    return new Promise((resolve, reject) => {
      const resume = owner ? AsyncLocalStorage.bind(start) : start;
      function abort() {
        waiting.delete(resume);
        try { resolve(cancel()); } catch (error) { reject(error); }
      }
      function start() {
        waiting.delete(resume);
        signal?.removeEventListener("abort", abort);
        owner = Symbol();
        const done = () => { owner = undefined; waiting.values().next().value?.(); };
        const result = context.run(owner, async () => run());
        result.then(done, done);
        result.then(resolve, reject);
      }
      if (!owner) return start();
      waiting.add(resume);
      onWait();
      signal?.addEventListener("abort", abort, { once: true });
    });
  };
  queue.busy = () => !!owner && context.getStore() !== owner;
  return queue;
}

// Estimate immutable event snapshots without retaining them or serializing payloads.
const snapshotBytes = new WeakMap();
const MAX_EVENTS = 64, MAX_ARRAY_ITEMS = 32, MAX_VISITS = 8192;
const CACHE_BYTES = 256 * 1024 * 1024;

// Keep every observed value, but exclude the largest from the mean applied
// to unseen items. A single unusual suffix must not represent the whole log.
function sampleBytes(items, count, measure) {
  const length = items.length;
  let sum = 0, largest = 0;
  for (let i = 0; i < count; i++) {
    const index = count === 1 ? 0 : Math.floor(i * (length - 1) / (count - 1));
    const bytes = measure(items[index]);
    sum += bytes;
    largest = Math.max(largest, bytes);
  }
  return count < 2 ? sum : sum + (length - count) * (sum - largest) / (count - 1);
}

function estimateBytes(events) {
  if (!events.length) return 0;
  if (snapshotBytes.has(events)) return snapshotBytes.get(events);
  const count = Math.min(events.length, MAX_EVENTS);
  const perEvent = Math.min(256, Math.floor(MAX_VISITS / count));
  let remaining;
  function size(value, depth) {
    if (typeof value === "string") return 16 + 2 * value.length;
    if (!value || typeof value !== "object") return 8;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return 32 + value.byteLength;
    if (depth >= 12 || remaining <= 0) return 32;
    if (Array.isArray(value)) {
      const samples = Math.min(value.length, MAX_ARRAY_ITEMS, remaining);
      // Reserve one visit for each sibling before descending into nested arrays.
      remaining -= samples;
      return 32 + 8 * value.length + sampleBytes(value, samples, item => size(item, depth + 1));
    }
    let bytes = 32;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      remaining--;
      bytes += 16 + size(value[key], depth + 1);
      if (remaining <= 0) break;
    }
    return bytes;
  }
  const bytes = Math.ceil(sampleBytes(events, count, event => {
    remaining = perEvent - 1;
    return size(event, 0);
  }));
  snapshotBytes.set(events, bytes);
  return bytes;
}

// Lower capacity immediately, but require a five-point drop before growing.
const thresholds = [0.50, 0.65, 0.75, 0.85];
const capacities = [5, 3, 2, 1, 0];
function adaptiveLimit() {
  let level = 0;
  return (ratio, base, adaptive, pressure) => {
    while (level < thresholds.length && ratio >= thresholds[level]) level++;
    while (level && ratio < thresholds[level - 1] - 0.05) level--;
    if (pressure && level === 4) return 0;
    return adaptive ? Math.min(base, capacities[Math.min(level, 3)]) : base;
  };
}

export function setupMemory(ctx, enabled, usage) {
  let current;
  ctx.inject(["sessionQuery"], scope => scope.effect(() => {
    const service = scope.get("sessionQuery");
    const db = service?.[Symbol.for("cordis.original")] ?? service;
    if (!Engine || !QueryError || !(db instanceof Engine)) return;
    const reader = db._observations, corpus = db._corpus;
    if (!(reader?.cache instanceof Map) || !Number.isInteger(reader.cacheCapacity) ||
        typeof corpus?.load !== "function" || !corpus._ctx || !reader.ctx) return;
    const methods = ["_readEvent", "readSession"];
    if (!methods.every(k => typeof db[k] === "function" && db[k] === Engine.prototype[k])) return;
    const hooks = new Map(), counters = {}, capacityFor = adaptiveLimit();
    const limit = getHeapStatistics().heap_size_limit;
    let disposed = false, timer, reused = 0, queued = 0, evicted = 0;
    const on = k => !disposed && enabled(k);
    const queue = serial(() => { if (on("memoryStats")) queued++; });
    function hook(target, key, wrap) {
      const desc = Object.getOwnPropertyDescriptor(target, key), original = target[key];
      if (typeof original !== "function" || (desc ? !desc.writable : !Object.isExtensible(target))) return false;
      const wrapped = wrap(original);
      let installed;
      const active = () => installed !== undefined && Object.getOwnPropertyDescriptor(target, key)?.value === installed;
      function restore() {
        const owned = active();
        installed = undefined;
        if (!owned) return;
        if (desc) Object.defineProperty(target, key, desc); else delete target[key];
      }
      function available() {
        if (installed) return active();
        const now = Object.getOwnPropertyDescriptor(target, key);
        return desc ? now?.value === original && now.writable && now.configurable === desc.configurable && now.enumerable === desc.enumerable
          : !now && target[key] === original && Object.isExtensible(target);
      }
      hooks.set(key, { active, available, restore, sync(wanted) {
        if (!wanted) return restore();
        if (installed) return;
        // A detached reference must stay native even after the next activation.
        installed = function fn(...args) {
          return (!disposed && installed === fn ? wrapped : original).apply(this, args);
        };
        Object.defineProperty(target, key, { ...(desc ?? { configurable:true, writable:true }), value:installed });
      }});
      return true;
    }
    function dispose() {
      disposed = true;
      clearInterval(timer);
      if (current === report) current = undefined;
      for (const hook of hooks.values()) hook.restore();
    }

    const miss = Symbol("cache miss");
    let fastHits = 0;
    async function measure(key, run, cold, signal, cancel, probe) {
      const enqueue = cold && on("memoryQueue");
      const stats = on("memoryStats");
      let began;
      const execute = async begin => {
        if (probe) {
          try {
            const result = await probe();
            if (stats) fastHits++;
            return result;
          } catch (error) { if (error !== miss) throw error; began = undefined; }
        }
        return enqueue ? queue(begin, signal, cancel) : begin();
      };
      if (!stats) return execute(run);
      const row = counters[key] ??= { calls:0, errors:0, maxMs:0, maxWaitMs:0, maxRunMs:0, maxHeapDeltaMiB:0, maxEvents:0 };
      row.calls++;
      const start = performance.now(), before = heap();
      began = probe ? start : undefined;
      try {
        const value = await execute(() => { began = performance.now(); return run(); });
        if (value?.source !== "live") row.maxEvents = Math.max(row.maxEvents, value?.events?.length ?? 0);
        return value;
      } catch (error) { row.errors++; throw error; }
      finally {
        const end = performance.now();
        row.maxMs = Math.max(row.maxMs, Math.round(end - start));
        row.maxWaitMs = Math.max(row.maxWaitMs, Math.round((began ?? end) - start));
        row.maxRunMs = Math.max(row.maxRunMs, Math.round(end - (began ?? end)));
        row.maxHeapDeltaMiB = Math.max(row.maxHeapDeltaMiB, mib(heap() - before));
      }
    }

    // Resolve from the same Cordis context as each native method, never the
    // installing scope. Preserve the immutable cut taken at readEvents() entry.
    for (const key of methods) {
      if (!hook(db, key, original => function(...args) {
        const read = () => original.apply(this, args);
        if (!on("memoryCopy") && !on("memoryQueue") && !on("memoryStats")) return read();
        const session = corpus._ctx.sessions.get(args[0]);
        const signal = key === "_readEvent" ? args[4] : undefined;
        if (!session) return measure(key, read, true, signal, () => signal.throwIfAborted());
        if (!on("memoryCopy") || typeof session.readEvents !== "function") return measure(key, read);
        const load = async (id, abort) => {
          abort?.throwIfAborted();
          if (id !== args[0] || id !== session.header.id) return corpus.load(id, abort);
          const header = structuredClone(session.header), inheritedEventCount = session.inheritedEventCount;
          const events = await session.readEvents();
          abort?.throwIfAborted();
          if (!Array.isArray(events) || !Object.isFrozen(events)) return corpus.load(id, abort);
          if (on("memoryStats")) reused++;
          return { header, inheritedEventCount, events };
        };
        const view = new Proxy(corpus, { get: (target,k) => k === "load" ? load : target[k] });
        const receiver = new Proxy(this, { get: (target,k) => k === "_corpus" ? view : target[k] });
        return measure(key, () => original.apply(receiver, args));
      })) return;
    }
    // Idle ages and size estimates never keep a snapshot alive.
    let idle;
    function cachedEvents() {
      let count = 0;
      for (const entry of reader.cache.values()) {
        try {
          const events = entry.events;
          if (Array.isArray(events)) count += events.length;
        } catch { /* Skip unavailable snapshots in diagnostics too. */ }
      }
      return count;
    }
    function trimEvents() {
      if (!idle || !on("memoryBudget") || !active("read")) return;
      let count = 0, bytes = 0;
      const measured = [];
      for (const [id, entry] of reader.cache) {
        try {
          const events = entry.events;
          if (!Array.isArray(events)) continue;
          const size = estimateBytes(events);
          measured.push({id, entry, size, count: events.length});
          count += events.length;
          bytes += size;
        } catch {
          // Leave an unreadable entry to native eviction without disabling other policies.
          idle.delete(entry);
        }
      }
      const now = Date.now();
      for (const item of measured) {
        const {id, entry} = item;
        if (entry.refs !== 0) { idle.delete(entry); continue; }
        if (!idle.has(entry)) idle.set(entry, now);
        if ((count <= 50000 && bytes <= CACHE_BYTES) || now - idle.get(entry) < 30000) continue;
        if (reader.cache.get(id) !== entry) continue;
        reader.cache.delete(id);
        count -= item.count;
        bytes -= item.size;
        if (on("memoryStats")) evicted++;
      }
    }
    if (!hook(reader, "read", original => function(id, options) {
      const read = () => original.call(this, id, options);
      if (idle) {
        const entry = reader.cache.get(id);
        if (entry) idle.delete(entry);
      }
      if (!on("memoryQueue") && !on("memoryStats")) return read();
      const cancel = () => {
        throw new QueryError("session observation was aborted", "SESSION_QUERY_ABORTED", {cause: options.signal.reason});
      };
      const cold = !reader.ctx.sessions.get(id);
      if (!cold || !reader.cache.has(id) || !on("memoryQueue") || !queue.busy() || typeof reader.loadSource !== "function") {
        return measure("observe", read, cold, options?.signal, cancel);
      }
      // Native read owns stat, identity, revision, projection and lease checks.
      // Abort the probe before opening a log. On miss retry from stat in FIFO order.
      const view = new Proxy(this, { get(target, key) {
        if (key === "loadSource") return () => { throw miss; };
        return target[key];
      }});
      return measure("observe", read, true, options?.signal, cancel, () => original.call(view, id, options));
    })) return;

    let failed = false;
    const active = key => hooks.get(key).active();
    function budget() {
      const adaptive = on("memoryCache"), pressure = on("memoryPressure");
      if (failed || !(adaptive || pressure)) return reader.cacheCapacity;
      return capacityFor(usage ? usage() : heap() / limit, reader.cacheCapacity, adaptive, pressure);
    }
    if (!hook(reader, "evictPastCapacity", original => function(keep) {
      let capacity;
      try { capacity = budget(); } catch { failed = true; }
      if (failed || capacity === this.cacheCapacity) return original.call(this, keep);
      const before = this.cache.size;
      const view = new Proxy(this, { get: (target,k) => k === "cacheCapacity" ? capacity : target[k] });
      try { original.call(view, keep); } catch {
        failed = true;
        return original.call(this, keep);
      }
      if (on("memoryStats")) evicted += before - this.cache.size;
    })) return;
    function trim() {
      try {
        if (disposed || failed || !reader.cache.size) return;
        trimEvents();
        if (active("evictPastCapacity") && reader.cache.size > budget()) reader.evictPastCapacity();
      } catch { failed = true; }
    }
    function report() {
      const reads = methods.every(active), allReads = reads && active("read");
      const cache = !failed && active("evictPastCapacity");
      const flags = { memoryCopy: reads, memoryQueue: allReads, memoryStats: allReads,
        memoryBudget: !failed && active("read"), memoryCache: cache, memoryPressure: cache };
      for (const key of memoryKeys) flags[key] = !on(key) ? false : flags[key] ? true : null;
      if (!on("memoryStats")) return {flags};
      const stats = { heapMiB:mib(heap()), limitMiB:mib(limit), cached:reader.cache.size,
        reused, queued, evicted, fastHits, cachedEvents:cachedEvents(), counters:structuredClone(counters) };
      const rows = Object.values(stats.counters);
      for (const field of ["calls", "errors"]) stats[field] = rows.reduce((n,r) => n + r[field], 0);
      for (const field of ["maxMs", "maxWaitMs", "maxRunMs", "maxEvents", "maxHeapDeltaMiB"]) {
        stats[field] = Math.max(0, ...rows.map(r => r[field]));
      }
      return { flags, stats };
    }
    function sync() {
      if (disposed) return;
      try {
        const allReads = on("memoryQueue") || on("memoryStats");
        const read = hooks.get("read"), eviction = hooks.get("evictPastCapacity");
        const events = on("memoryBudget") && read.available();
        const adaptive = (on("memoryCache") || on("memoryPressure")) && eviction.available();
        // Avoid a partial queue when another plugin owns any of the read methods.
        const reads = (allReads || on("memoryCopy")) && methods.every(k => hooks.get(k).available())
          && (!allReads || read.available());
        for (const key of methods) hooks.get(key).sync(reads);
        read.sync((reads && allReads) || events);
        eviction.sync(adaptive);
        idle = events ? idle ?? new WeakMap() : undefined;
        if (adaptive || events) {
          timer ??= setInterval(trim, 5000).unref();
          queueMicrotask(trim);
        } else {
          clearInterval(timer); timer = undefined;
        }
      } catch { dispose(); }
    }
    scope.on("loader/volatile-update", sync, {global:true});
    current = report; sync();
    return dispose;
  }));
  return () => current?.() ?? { flags: Object.fromEntries(memoryKeys.map(k => [k, null])) };
}
