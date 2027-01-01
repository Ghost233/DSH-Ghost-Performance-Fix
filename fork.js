import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { getHeapStatistics } from "node:v8";
import { constants, zstdCompress } from "node:zlib";
import { hostVersion, resolveHost } from "./runtime.js";

export const forkKeys = ["forkGuard", "forkStream", "forkSingle", "forkYield", "forkStats"];
const MiB = 1024 * 1024;
const compress = promisify(zstdCompress);
const checksum = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
const raw = value => value?.[Symbol.for("cordis.original")] ?? value;
const host = await (async () => {
  if (!["0.4.0-rc.1", "0.4.0-rc.2", "0.4.1-alpha.1", "0.4.1-alpha.2"].includes(hostVersion)) return;
  try {
    const { JsonlSessionPersistence: Store } = await import(resolveHost("dsh-session-persistence-jsonl"));
    const { RemoteError } = await import(resolveHost("dsh-typert-protocol"));
    if (Store && RemoteError) return { Store, RemoteError };
  } catch { /* Optional dependencies on other installations. */ }
})();

// Preserve the native header, one JSONL record per event, and checksummed frames.
// A single large record is never split. No batch spans a publish boundary.
async function* chunks(db, meta, inherited, events, job) {
  yield await db.encodeMaterialization(meta, inherited, []);
  let lines = [], bytes = 0;
  for (let i = 0; i < events.length; i++) {
    const line = JSON.stringify(db.generationFormat.encodeEvent(events[i])) + "\n";
    lines.push(line); bytes += Buffer.byteLength(line);
    if (bytes < 2 * MiB && lines.length < 256 && i + 1 < events.length) continue;
    const text = lines.join("");
    lines = []; bytes = 0;
    job.sample(); job.batches++;
    yield db.compression === "none" ? Buffer.from(text) : await compress(text, checksum);
    if (job.forkYield) await yieldTurn();
  }
}

// Only the temp opened here belongs to this call. Native materializePosix/Win32
// still owns collision checks, atomic publication, directory sync and final cleanup.
async function writeTemp(path, stream) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  const file = await open(tmp, "wx", 0o600);
  try {
    try { await file.writeFile(stream); await file.sync(); }
    finally { await file.close(); }
    return tmp;
  } catch (error) {
    try { await unlink(tmp); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Fork temporary file cleanup failed"); }
    throw error;
  }
}

function install(commands, db, enabled) {
  const methods = ["materialize", "encodeMaterialization", "writeSyncedTempFile", "materializePosix", "materializeWin32"];
  if (!(db instanceof host.Store) || db.generationFormat?.currentVersion !== 4 ||
      !["none", "zstd"].includes(db.compression) || typeof db.generationFormat.encodeEvent !== "function" ||
      !methods.every(k => typeof db[k] === "function" && !Object.hasOwn(db,k) && db[k] === host.Store.prototype[k]) ||
      typeof commands?.forkSession !== "function" || !Object.isExtensible(commands) || !Object.isExtensible(db)) return;
  const original = commands.forkSession, descriptor = Object.getOwnPropertyDescriptor(commands,"forkSession");
  const materialize = db.materialize, jobs = new AsyncLocalStorage();
  const stats = {completed:0, failed:0, blocked:0, events:0, batches:0, peakMiB:0, ms:0};
  let active = 0, stopped = false;
  function detachWriter() {
    if (db.materialize === publish) delete db.materialize;
  }
  function publish(meta, inherited, events) {
    const job = jobs.getStore();
    if (!job?.running || !meta.isSeeded) return materialize.call(this,meta,inherited,events);
    job.events = events.length; job.sample();
    if (!job.forkStream) return materialize.call(this,meta,inherited,events);
    // Scope the two substitutions to this one initial write, never to other appends.
    const writer = new Proxy(this, {get(target,key) {
      if (key === "encodeMaterialization") return () => chunks(db,meta,inherited,events,job);
      if (key === "writeSyncedTempFile") return writeTemp;
      return target[key];
    }});
    return materialize.call(writer,meta,inherited,events);
  }
  async function fork(id, plan) {
    if (stopped || db.materialize !== publish) return original.call(this,id,plan);
    // Snapshot only enabled options. The native path needs no job or timer.
    let job;
    for (const key of forkKeys) {
      if (enabled(key)) (job ??= {})[key] = true;
    }
    if (!job) return original.call(this,id,plan);
    const start = job.forkStats ? performance.now() : 0;
    let blocked = false, peak = 0;
    function refuse(message) {
      blocked = true;
      throw new host.RemoteError("session/fork-unavailable", message, {sessionId:id});
    }
    function check(estimate) {
      const {heap_size_limit, used_heap_size} = getHeapStatistics();
      if (used_heap_size + estimate + Math.min(1024*MiB,heap_size_limit/5) > heap_size_limit)
        refuse("分叉预计内存不足，请新建会话接续。Insufficient heap for this fork. Start a new session.");
    }
    job.sample = () => { if (job.forkStats) peak = Math.max(peak,getHeapStatistics().used_heap_size); };
    job.events = job.batches = 0; job.running = true; active++;
    try {
      if (job.forkSingle && active > 1) refuse("已有分叉正在进行，请稍后再试。Another fork is in progress.");
      job.sample();
      if (job.forkGuard) {
        check(0);
        const source = await db.stat(id);
        // Compressed size is a heuristic for decoding, replay and detached copies.
        check((source?.sizeBytes ?? 0) * (db.compression === "zstd" ? 24 : 4));
      }
      const result = await jobs.run(job, () => original.call(this,id,async source => {
        const choice = await plan(source);
        job.sample();
        if (job.forkGuard) {
          const count = choice.cut?.kind === "exact" ? choice.cut.seq + 1 : source.cursor + 1;
          check(count * 16384);
        }
        if (job.forkYield) await yieldTurn();
        return choice;
      }));
      if (job.forkStats) stats.completed++;
      return result;
    } catch (error) {
      if (job.forkStats) stats[blocked ? "blocked" : "failed"]++;
      throw error;
    } finally {
      active--; job.running = false;
      if (stopped && !active) detachWriter();
      if (job.forkStats && !blocked) {
        job.sample();
        Object.assign(stats,{events:job.events,batches:job.batches,peakMiB:Math.round(peak/MiB),ms:Math.round(performance.now()-start)});
      }
    }
  }
  function stop() {
    stopped = true;
    if (commands.forkSession === fork) {
      if (descriptor) Object.defineProperty(commands,"forkSession",descriptor);
      else delete commands.forkSession;
    }
    if (!active) detachWriter();
  }
  try { db.materialize = publish; commands.forkSession = fork; }
  catch { stop(); return; }
  return {stop, report: () => commands.forkSession === fork && db.materialize === publish
    ? {flags:Object.fromEntries(forkKeys.map(k=>[k,enabled(k)])), stats:{...stats, active}} : {}};
}

export function setupFork(ctx, enabled) {
  let current;
  if (host) ctx.inject(["sessionController","sessionPersistence"], scope => scope.effect(() => {
    const binding = install(raw(scope.get("sessionController"))?.commands, raw(scope.get("sessionPersistence")), enabled);
    if (!binding) return;
    current = binding;
    return () => { binding.stop(); if (current === binding) current = undefined; };
  }));
  return () => current?.report() ?? {};
}
