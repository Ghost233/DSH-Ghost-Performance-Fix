import { resolveHost } from "./runtime.js";

const Store = await (async () => {
  try { return (await import(resolveHost("dsh-session-persistence-jsonl"))).JsonlSessionPersistence; }
  catch { return null; }
})();
export const listKeys = ["listBatch", "listParallel", "statParallel"];

// Share discovery only until the next microtask starts it. Each native list
// captures its own pending entries, constructs its own rows and checks abort.
function batch(stats) {
  let pending;
  return (scan, signal) => {
    signal?.throwIfAborted();
    if (!pending) {
      const controller = new AbortController();
      const group = {controller, count:0};
      group.promise = Promise.resolve().then(() => {
        if (pending === group) pending = undefined;
        controller.signal.throwIfAborted();
        stats.scans++;
        return scan(controller.signal);
      });
      pending = group;
    } else stats.joined++;
    const group = pending;
    group.count++;
    return new Promise((resolve, reject) => {
      function abort() {
        if (--group.count === 0) {
          if (pending === group) pending = undefined;
          group.controller.abort(signal.reason);
        }
        reject(signal.reason);
      }
      signal?.addEventListener("abort", abort, {once:true});
      group.promise.then(resolve, reject).then(() => signal?.removeEventListener("abort", abort));
    });
  };
}

// Delegate every project to native findLog, including legacy, encoding and
// generation checks. Report failures in directory order, not completion order.
async function locate(store, id, signal) {
  const projects = await store.listProjectDirs(signal);
  let match, duplicate = false;
  for (let i=0; i<projects.length; i+=4) {
    signal?.throwIfAborted();
    const results = await Promise.allSettled(projects.slice(i,i+4).map(project => {
      const single = new Proxy(store, {get(target,key) {
        return key === "listProjectDirs" ? () => [project] : target[key];
      }});
      return store.findLog.call(single, id, signal);
    }));
    for (const row of results) {
      if (row.status === "rejected") throw row.reason;
      if (row.value === undefined) continue;
      if (match) duplicate = true;
      match = row.value;
    }
  }
  if (duplicate) throw new Error(`duplicate JSONL session id "${id}" appears in multiple project directories`);
  signal?.throwIfAborted();
  return match;
}

export function setupListing(ctx, enabled) {
  let current;
  ctx.inject(["sessionPersistence"], scope => scope.effect(() => {
    const svc = scope.get("sessionPersistence");
    const db = svc?.[Symbol.for("cordis.original")] ?? svc;
    if (!Store || !(db instanceof Store) || !Object.isExtensible(db)) return;
    const methods = ["list", "stat", "listArtifacts", "findLog", "listProjectDirs"];
    if (!methods.every(k => typeof db[k] === "function" && db[k] === Store.prototype[k] && !Object.hasOwn(db,k))) return;
    const {list,stat,listLimit} = db;
    const stats = {scans:0, joined:0, lookups:0};
    const discover = batch(stats);
    let disposed = false, raised = false, locating = false;
    let adjustable = listLimit?.concurrency === 3 && !!Object.getOwnPropertyDescriptor(listLimit,"concurrency")?.set;
    function sync() {
      if (!adjustable) return;
      if (listLimit.concurrency !== (raised ? 8 : 3)) { adjustable = false; return; }
      const next = !disposed && enabled("listParallel");
      if (next === raised) return;
      try { listLimit.concurrency = next ? 8 : 3; raised = next; }
      catch { adjustable = false; }
    }
    function listing(options) {
      if (disposed) return list.call(this, options);
      sync();
      if (!enabled("listBatch")) return list.call(this, options);
      const scan = signal => discover(s => db.listArtifacts(s), signal);
      return list.call(new Proxy(this, {get: (target,k) => k === "listArtifacts" ? scan : target[k]}), options);
    }
    function metadata(id, options) {
      if (disposed || !enabled("statParallel")) return stat.call(this,id,options);
      const find = async (key, signal) => {
        // At most one fan-out per backend. Concurrent lookups keep their native width.
        if (locating || disposed || db.findLog !== Store.prototype.findLog) return db.findLog(key,signal);
        locating = true; stats.lookups++;
        try { return await locate(db,key,signal); } finally { locating = false; }
      };
      return stat.call(new Proxy(this, {get: (target,k) => k === "findLog" ? find : target[k]}), id, options);
    }
    function report() {
      const lists = db.list === listing;
      return {flags:{listBatch: lists ? enabled("listBatch") : null,
        listParallel: lists && adjustable ? raised : null,
        statParallel: db.stat === metadata ? enabled("statParallel") : null},
        stats:{...stats, concurrency:listLimit?.concurrency}};
    }
    function stop() {
      disposed = true; sync();
      if (current === report) current = undefined;
      if (db.list === listing) delete db.list;
      if (db.stat === metadata) delete db.stat;
    }
    try {
      db.list = listing; db.stat = metadata;
      scope.on("loader/volatile-update", () => queueMicrotask(sync), {global:true});
      current = report; sync(); return stop;
    } catch { stop(); }
  }));
  return () => current?.() ?? {flags:Object.fromEntries(listKeys.map(k=>[k,null]))};
}
