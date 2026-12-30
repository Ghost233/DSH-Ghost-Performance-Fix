import test from "node:test";
import assert from "node:assert/strict";
import { Context, resolveHost } from "../runtime.js";
import { setupMemory } from "../memory.js";
const { SqliteSessionQueryEngine } = await import(resolveHost("dsh-session-query-sqlite"));
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, usage) {
  const ctx = new Context(), live = new Map();
  const flags = new class extends Set {
    add(key) { super.add(key); ctx.emit("loader/volatile-update"); return this; }
    clear() { super.clear(); ctx.emit("loader/volatile-update"); }
  }();
  const header = id => ({ version: 4, id, createdAt: 1, cwd: "/sample", isSeeded: false });
  const events = Object.freeze(Array.from({length: 12}, (_, seq) => Object.freeze({
    type: "tool/call", seq, time: seq + 1, data: Object.freeze({ name: "test", arguments: "private" + seq }),
  })));
  const data = id => ({ header: header(id), inheritedEventCount: 0, seq: events.length,
    readonlyView() { return this; }, snapshotEvents: () => events, readEvents: async () => events });
  live.set("a", data("a"));
  ctx.provide("sessions", { get: id => live.get(id), list: () => [...live.values()] });
  ctx.provide("sessionProjections", { register: () => () => {} });
  ctx.provide("sessionPersistence", { identity: Symbol(), stat: async id => ({ header: header(id), revision: "1" }) });
  const store = { open: async id => data(id) };
  ctx.provide("sessionData", store);
  const db = new SqliteSessionQueryEngine(ctx, { path: ":memory:", openAt: "never" });
  let status;
  const fiber = ctx.plugin({ name: "memory-test", apply(c) { status = setupMemory(c, k => flags.has(k), usage); } });
  t.after(async () => { await fiber.dispose(); await db.close(); await ctx.fiber.dispose(); });
  return { db, flags, live, store, ctx, fiber, ready: async () => { await fiber.await(); await tick(); return status; } };
}
test("live window preserves validation, identity, detached results and native full reads", async t => {
  const { db, flags, ready, live, ctx, fiber } = fixture(t);
  const status = await ready(), query = ctx.get("sessionQuery");
  const req = { sessionId: "a", seq: 6, before: 2, after: 1 };
  const expected = await query.readEvent(req), full = await query.readSession("a");
  let copies = 0; const original = db._corpus.load;
  db._corpus.load = function(...args) { copies++; return original.apply(this, args); };
  flags.add("memoryCopy"); flags.add("memoryStats");
  const hit = await query.readEvent(req);
  assert.deepEqual(hit, expected); assert.equal(hit.events[2], hit.target);
  assert.notEqual(hit.target.data, live.get("a").snapshotEvents()[6].data);
  assert.deepEqual(await query.readSession("a"), full); assert.equal(copies, 0);
  assert.equal(status().stats.reused, 2);
  await assert.rejects(query.readEvent({...req, seq: 12}), {code:"SESSION_QUERY_EVENT_NOT_FOUND"});
  await assert.rejects(query.readEvent({...req, before: -1}), {code:"SESSION_QUERY_INVALID_WINDOW"});
  await assert.rejects(query.readEvent(req, AbortSignal.abort()), {name:"AbortError"});
  assert.equal(status().flags.memoryCopy, true);
  assert.ok(!JSON.stringify(status()).includes("private"));
  flags.clear(); await query.readEvent(req); assert.equal(copies, 1);
  await fiber.dispose(); assert.equal(db._readEvent, SqliteSessionQueryEngine.prototype._readEvent);
});
test("cold observations queue, cancel promptly and keep pinned leases intact", async t => {
  const { db, flags, store, ready } = fixture(t, () => .76); await ready();
  flags.add("memoryQueue"); flags.add("memoryCache");
  const open = store.open, calls = []; let release;
  store.open = async id => { calls.push(id); if (id === "b") await new Promise(r => { release = r; }); return open(id); };
  const read = (id, signal) => db.observeSession(id, {projectionMode:"none", signal});
  const first = read("b"); await tick();
  const ac = new AbortController(), next = read("c", ac.signal), tail = read("d");
  await tick(); assert.deepEqual(calls, ["b"]); ac.abort();
  await assert.rejects(next, {code:"SESSION_QUERY_ABORTED"});
  release(); const b = await first, d = await tail;
  assert.deepEqual(calls, ["b","d"]); assert.equal(db._observations.cache.size, 2);
  const retained = b.retain(); b[Symbol.dispose](); d[Symbol.dispose]();
  assert.equal(db._observations.cache.size, 1); assert.equal(retained.events.length, 12);
  retained[Symbol.dispose](); flags.clear(); const e = await read("e"); e[Symbol.dispose]();
  assert.equal(db._observations.cache.size, 2);
});
test("pressure only drops idle entries and normal capacity recovers", async t => {
  let pressure = false;
  const { db, flags, ready } = fixture(t, () => pressure ? .90 : .30); const status = await ready();
  flags.add("memoryPressure"); flags.add("memoryStats");
  const read = id => db.observeSession(id, { projectionMode: "none" });
  const b = await read("b"); (await read("c"))[Symbol.dispose]();
  assert.equal(status().stats.cached, 2);
  pressure = true; const d = await read("d");
  assert.deepEqual([...db._observations.cache.keys()], ["b", "d"]);
  d[Symbol.dispose](); assert.equal(status().stats.cached, 1);
  b[Symbol.dispose](); assert.equal(status().stats.cached, 0);
  assert.equal(status().stats.evicted, 3);
  pressure = false; (await read("e"))[Symbol.dispose]();
  assert.equal(status().stats.cached, 1); assert.equal(status().stats.counters.observe.calls, 4);
  flags.clear(); assert.equal(status().stats, undefined);
});
test("cold failure releases queue, same revision reuses cache, live reads bypass waiting", async t => {
  const { db, flags, ready, store } = fixture(t); await ready(); flags.add("memoryQueue");
  const read = id => db.observeSession(id, { projectionMode: "none" });
  let rejectOpen, calls = 0; const open = store.open;
  store.open = id => { calls++; return id === "b" ? new Promise((_,r) => { rejectOpen = r; }) : open(id); };
  const first = read("b"), second = read("c"), third = read("c"); await tick();
  assert.equal(calls, 1); const live = await read("a"); assert.equal(live.source, "live"); live[Symbol.dispose]();
  rejectOpen(new Error("storage")); await assert.rejects(first, {code:"SESSION_QUERY_PERSISTENCE_FAILED"});
  const leases = await Promise.all([second, third]);
  assert.equal(calls, 2); for (const lease of leases) lease[Symbol.dispose]();
});
test("real SessionStore appends leave the read cut immutable", async t => {
  const { SessionStore } = await import(resolveHost("dsh-session-store"));
  const { ArraySessionData, SessionDataService } = await import(resolveHost("dsh-session-data"));
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  const data = new SessionDataService(ctx), store = new SessionStore(ctx);
  ctx.provide("sessionProjections", {register: () => () => {}});
  const db = new SqliteSessionQueryEngine(ctx, { path: ":memory:", openAt: "never" });
  const header = Object.freeze({ version: 4, id: "a", createdAt: 1, cwd: "/sample", isSeeded: false });
  const raw = new ArraySessionData({ header, inheritedEventCount: 0, events: [] }, data);
  const session = store.prepare(raw, { mode: "create" }); const leave = store.enter(session); store.announce(session);
  const append = text => session.append("user/message", {id:text,role:"user",source:{kind:"user"},content:[{type:"text",text}]}, {surfaceOp:"append"});
  append("first"); const req = {sessionId:"a",seq:0,after:1};
  const expected = await db.readEvent(req); const expectedFull = await db.readSession("a");
  const { apply, Config } = await import("../index.js");
  const fiber = ctx.plugin({name:"fix",apply,Config},{memoryCopy:true}); await fiber.await(); await tick();
  const query = ctx.get("sessionQuery"), cut = query.readEvent(req), full = query.readSession("a"); append("later");
  assert.deepEqual(await cut, expected); assert.deepEqual(await full, expectedFull);
  assert.equal((await query.readEvent(req)).events.length, 2);
  await fiber.dispose(); leave(); await db.close();
});
test("query engine owns session identity, not the installing scope", async t => {
  const {ctx, db, fiber, ready} = fixture(t); await ready(); await fiber.dispose();
  const expected = await db.readSession("a"), child = ctx.isolate("sessions");
  child.provide("sessions", { get() { throw new Error("foreign session registry"); } });
  const fix = child.plugin({name:"isolated",apply(c){ setupMemory(c, () => true); }});
  await fix.await(); await tick();
  assert.deepEqual(await db.readSession("a"), expected);
  assert.deepEqual((await db.readEvent({sessionId:"a", seq:0})).target, expected.events[0]);
  (await db.observeSession("a", {projectionMode:"none"}))[Symbol.dispose]();
  await fix.dispose();
});

test("a later wrapper cannot keep memory optimizations alive after disposal", async t => {
  const {db, flags, live, fiber, ready} = fixture(t); const status = await ready(); flags.add("memoryCopy");
  const wrapped = db._readEvent; db._readEvent = function(...args) { return wrapped.apply(this,args); };
  const state = status().flags; await fiber.dispose();
  live.get("a").readEvents = async () => { throw new Error("disposed hook called"); };
  assert.equal((await db.readEvent({sessionId:"a",seq:1})).target.seq,1);
  assert.equal(state.memoryCopy,null); assert.equal(state.memoryCache,false);
});

test("read-only method prevents partial installation", async t => {
  const {db,ctx,fiber,ready} = fixture(t); await ready(); await fiber.dispose();
  const reader = db._observations; Object.defineProperty(reader,"read",{value:reader.read,writable:false});
  let state; const fix = ctx.plugin({name:"guard",apply(c){state=setupMemory(c,()=>true);}});
  await fix.await(); await tick(); await fix.dispose();
  assert.equal(db._readEvent, SqliteSessionQueryEngine.prototype._readEvent);
  assert.equal(Object.hasOwn(db,"readSession"),false); assert.equal(state().flags.memoryCopy,null);
});

test("nested reads finish before unrelated queued work", async t => {
  const {db, flags, store, ready} = fixture(t); await ready(); flags.add("memoryQueue");
  const open=store.open, calls=[];
  const read=id=>db.observeSession(id,{projectionMode:"none",signal:AbortSignal.timeout(1500)});
  store.open=async id=>{calls.push(id); if(id==="b") (await read("c"))[Symbol.dispose](); return open(id);};
  const leases = await Promise.all([read("b"),read("d")]);
  leases.forEach(l=>l[Symbol.dispose]()); assert.deepEqual(calls,["b","c","d"]);
});

test("adaptive cache avoids alternating misses, cools down with hysteresis and respects native leases", async t => {
  let ratio=0.42; const {db,flags,store,ready}=fixture(t,()=>ratio); const status=await ready();
  flags.add("memoryCache"); flags.add("memoryPressure"); flags.add("memoryStats"); flags.add("memoryQueue");
  let opens=0; const open=store.open; store.open=id=>{opens++;return open(id);};
  const read=async id=>(await db.observeSession(id,{projectionMode:"none"}))[Symbol.dispose]();
  for(let i=0;i<12;i++) await read(i%2?"b":"c"); assert.equal(opens,2);
  for (const [usage, expected] of [[.49,5],[.50,3],[.65,2],[.75,1],[.85,0],[.83,0],[.78,1],[.69,2],[.59,3],[.44,5]]) {
    ratio=usage; for(const id of "bcdef") await read(id); assert.equal(status().stats.cached,expected, String(usage));
  }
});
test("window cancellation never starts queued I/O and stats include waiting for observations", async t => {
  const {db,flags,store,ready}=fixture(t); const status=await ready();
  flags.add("memoryQueue"); const open=store.open; let release;
  store.open=async id=>{if(id==="b") await new Promise(r=>release=r); return open(id);};
  const read=id=>db.observeSession(id,{projectionMode:"none"});
  const pending=read("b"); await tick(); flags.add("memoryStats");
  const next=read("c"), ac=new AbortController(); let io=0;
  db._corpus.load=()=>{io++; throw new Error("unexpected I/O");};
  const window=db.readEvent({sessionId:"x",seq:0},ac.signal); ac.abort();
  await assert.rejects(window,{name:"AbortError"}); assert.equal(io,0);
  await new Promise(r=>setTimeout(r,20)); release();
  (await pending)[Symbol.dispose](); (await next)[Symbol.dispose]();
  const stats=status().stats; assert.equal(stats.errors,1); assert.equal(stats.queued,2);
  assert.ok(stats.counters.observe.maxWaitMs >= 10);
  assert.ok(stats.counters.observe.maxMs >= stats.counters.observe.maxWaitMs);
  stats.counters.observe.calls=999; assert.equal(status().stats.counters.observe.calls,1);
});

test("failure of pressure sampling leaves native reads working and reports unknown", async t => {
  const {db, flags, ready}=fixture(t,()=>{throw new Error("unavailable")}); const status=await ready();
  flags.add("memoryPressure"); flags.add("memoryCopy");
  (await db.observeSession("x",{projectionMode:"none"}))[Symbol.dispose]();
  assert.equal(status().flags.memoryPressure,null); assert.equal(status().flags.memoryCopy,true);
  assert.equal(db._observations.cache.size,1);
});

test("a later installation failure rolls back earlier methods", async t => {
  const {db,ctx,fiber,ready}=fixture(t); await ready(); await fiber.dispose();
  const original = db._observations;
  db._observations=new Proxy(original,{defineProperty(target,k,d){
    if(k==="evictPastCapacity") throw new Error("conflict");
    return Reflect.defineProperty(target,k,d);
  }});
  let status;const fix=ctx.plugin({name:"rollback",apply(c){status=setupMemory(c,()=>true);}});
  await fix.await(); await tick();
  assert.equal(status().flags.memoryCopy,null);
  for(const key of ["_readEvent","readSession"])assert.equal(Object.hasOwn(db,key),false);
  assert.equal(Object.hasOwn(original,"read"),false); await fix.dispose();
});

test("adaptive cache never increases the host limit, pressure control remains independent",async t=>{
  let ratio=.1;const {db,flags,ctx,ready}=fixture(t,()=>ratio);await ready();
  db._observations.cacheCapacity=2;flags.add("memoryCache");
  for(const id of "bcde")(await db.observeSession(id,{projectionMode:"none"}))[Symbol.dispose]();
  assert.equal(db._observations.cache.size,2);ratio=.91;ctx.emit("loader/volatile-update");await tick();
  assert.equal(db._observations.cache.size,1);flags.add("memoryPressure");ctx.emit("loader/volatile-update");await tick();
  assert.equal(db._observations.cache.size,0); assert.equal(db._observations.cacheCapacity,2);
});
test("a validated cached observation passes a blocked open; stale revisions still queue", async t => {
  const {db,ctx,store,flags,ready}=fixture(t); const status=await ready();
  flags.add("memoryQueue");flags.add("memoryStats");
  const read=id=>db.observeSession(id,{projectionMode:"none"});
  const calls=[],open=store.open;let release;
  store.open=async id=>{calls.push(id);if(id==="slow")await new Promise(r=>release=r);return open(id)};
  (await read("cached"))[Symbol.dispose]();const slow=read("slow");await tick();
  let hit=false;const cached=read("cached").then(l=>{hit=true;l[Symbol.dispose]();});await tick();
  const early=hit, p=ctx.get("sessionPersistence"),stat=p.stat;
  p.stat=async id=>({...await stat(id),revision:"2"});
  const stale=read("cached");await tick();assert.deepEqual(calls,["cached","slow"]);
  release();await cached;for(const l of await Promise.all([slow,stale]))l[Symbol.dispose]();
  assert.equal(early,true);assert.deepEqual(calls,["cached","slow","cached"]);
  assert.equal(status().stats.fastHits,1);
});
async function budgetFixture(t) {
  const f = fixture(t), status = await f.ready();
  t.mock.timers.enable({apis:["Date"], now:100000});
  const cache = f.db._observations.cache;
  const add = (key, events) => cache.set(key, {refs:0, events});
  const trim = async () => { f.ctx.emit("loader/volatile-update"); await tick(); };
  const expire = async () => { await trim(); t.mock.timers.tick(31000); await trim(); };
  for (const key of ["memoryCache", "memoryPressure", "memoryBudget"]) f.flags.add(key);
  return {cache, add, expire, status, flags:f.flags};
}

test("a single large output is not multiplied across a cold log", async t => {
  const {cache, add, expire} = await budgetFixture(t);
  for (const pos of [9998, 9999]) {
    const events = Array(10000).fill({text:"ok"});
    events[pos] = {text:"x".repeat(1024 * 1024)};
    add(pos, Object.freeze(events));
  }
  await expire();
  assert.equal(cache.size, 2);
});

test("long arrays sample across the tail without enumerating indices", async t => {
  const {cache, add, expire} = await budgetFixture(t);
  let reads = 0, scans = 0;
  const data = new Proxy(Array(5000).fill("中".repeat(40), 256), {
    ownKeys(target) { scans++; return Reflect.ownKeys(target); },
    get(target, key) { if (key !== "length") reads++; return target[key]; },
  });
  add("wide", Object.freeze(Array(1000).fill({data})));
  await expire();
  assert.equal(scans, 0);
  assert.ok(reads > 0 && reads <= 64 * 32);
  assert.equal(cache.has("wide"), false);
});

test("nested arrays share one snapshot visit budget and reuse the estimate", async t => {
  const {add, expire} = await budgetFixture(t);
  let reads = 0;
  const nested = (value) => new Proxy(Array(100).fill(value), {
    get(target, key) { if (key !== "length") reads++; return target[key]; },
  });
  add("nested", Object.freeze(Array(100).fill(nested(nested(nested(1))))));
  await expire();
  assert.ok(reads > 0 && reads <= 8192);
  const first = reads;
  await expire();
  assert.equal(reads, first);
});

test("binary views use byte length, not numeric property enumeration", async t => {
  const {cache, add, expire} = await budgetFixture(t);
  const buffer = Buffer.alloc(128 * 1024);
  add("binary", Object.freeze(Array(3000).fill({buffer})));
  await expire();
  assert.equal(cache.has("binary"), false);
});

test("malformed entries cannot disable other policies or block valid eviction", async t => {
  const {cache, add, expire, status, flags} = await budgetFixture(t);
  flags.add("memoryStats");
  cache.set("unreadable", {refs:0, get events() { throw new Error("unavailable"); }});
  add("wrong", "not an event array");
  add("throws", [{get data() { throw new Error("invalid field"); }}]);
  add("valid", Object.freeze(Array(6000).fill({text:"x".repeat(32768)})));
  await expire();
  for (const key of ["memoryCache", "memoryPressure", "memoryBudget"]) assert.equal(status().flags[key], true);
  assert.equal(status().stats.cachedEvents, 1);
  assert.equal(cache.has("valid"), false);
  assert.ok(cache.has("wrong") && cache.has("throws"));
});

test("byte budget trims large idle logs below the event limit and protects active leases", async t => {
  const {db,ctx,flags,store,ready} = fixture(t); await ready();
  t.mock.timers.enable({apis:["Date"],now:100000});
  const open = store.open;
  const large = Object.freeze({data:{text:"x".repeat(32768)}});
  store.open = async id => ({...await open(id), snapshotEvents: () =>
    Object.freeze(Array.from({length: 3000}, () => large))});
  const read = id => db.observeSession(id, {projectionMode:"none"});
  const trim = async () => { ctx.emit("loader/volatile-update"); await tick(); };
  flags.add("memoryBudget");
  const pinned = await read("p");
  (await read("cold"))[Symbol.dispose]();
  await trim(); t.mock.timers.tick(29000); await trim();
  assert.equal(db._observations.cache.size, 2);
  t.mock.timers.tick(2000); await trim();
  assert.deepEqual([...db._observations.cache.keys()], ["p"]);
  pinned[Symbol.dispose](); await trim(); t.mock.timers.tick(31000); await trim();
  assert.equal(db._observations.cache.size, 1);
});

test("idle event budget excludes pinned and recently used snapshots, then trims oldest", async t=>{
  const {db,ctx,flags,store,ready}=fixture(t);const status=await ready();
  t.mock.timers.enable({apis:["Date"],now:100000});
  const open=store.open;store.open=async id=>({...await open(id),snapshotEvents:()=>Object.freeze(new Array(30000))});
  flags.add("memoryBudget");flags.add("memoryStats");
  const read=id=>db.observeSession(id,{projectionMode:"none"});
  const pinned=await read("p");(await read("other"))[Symbol.dispose]();(await read("b"))[Symbol.dispose]();
  const trim=async()=>{ctx.emit("loader/volatile-update");await tick()};await trim();
  assert.equal(db._observations.cache.size,3);t.mock.timers.tick(31000);
  (await read("b"))[Symbol.dispose]();await trim();
  assert.deepEqual([...db._observations.cache.keys()],["p","b"]);
  pinned[Symbol.dispose](); await trim();assert.equal(db._observations.cache.size,2);
  t.mock.timers.tick(31000);await trim();assert.equal(status().stats.cachedEvents,30000);
});

test("disposal drains queued reads and new native reads remain independent",async t=>{
  const {db,flags,store,fiber,ready}=fixture(t);await ready();flags.add("memoryQueue");
  let unblock;const open=store.open, started=[];
  store.open=async id=>{started.push(id);if(id==="b")await new Promise(r=>unblock=r);return open(id)};
  const read=id=>db.observeSession(id,{projectionMode:"none"});
  const first=read("b");await tick();const queued=read("c");await tick();
  assert.deepEqual(started,["b"]);await fiber.dispose();
  try { const fresh=await read("d");fresh[Symbol.dispose]();assert.deepEqual(started,["b","d"]); }
  finally { unblock(); }
  for(const lease of await Promise.all([first,queued])) lease[Symbol.dispose]();
  assert.deepEqual(started,["b","d","c"]);
});

test("later owner is never overwritten by memory reactivation",async t=>{
  const {db,ready,flags}=fixture(t);const status=await ready();flags.add("memoryCopy");
  const retained=db._readEvent;const later=db._readEvent=function(...args){return retained.apply(this,args)};
  flags.clear();flags.add("memoryCopy");flags.add("memoryStats");
  assert.equal(db._readEvent,later);assert.equal(status().flags.memoryCopy,null);
  assert.equal(Object.hasOwn(db,"readSession"),false);
  assert.equal(Object.hasOwn(db._observations,"read"),false);
  assert.equal((await db.readEvent({sessionId:"a",seq:1})).target.seq,1);
  assert.equal(status().stats?.reused??0,0);
});

test("one trim timer only while cache policy is enabled",async t=>{
  const intervals=new Set(),set=setInterval,clear=clearInterval;
  t.mock.method(globalThis,"setInterval",(fn,ms,...args)=>{
    const id=set(fn,ms,...args);if(ms===5000)intervals.add(id);return id;
  });
  t.mock.method(globalThis,"clearInterval",id=>{intervals.delete(id);clear(id)});
  const {flags,ready,fiber}=fixture(t);await ready();assert.equal(intervals.size,0);
  flags.add("memoryStats");assert.equal(intervals.size,0);
  flags.add("memoryBudget");flags.add("memoryCache");assert.equal(intervals.size,1);
  flags.clear();assert.equal(intervals.size,0);
  flags.add("memoryPressure");assert.equal(intervals.size,1);
  await fiber.dispose();assert.equal(intervals.size,0);
});
