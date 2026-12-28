import test from "node:test";
import assert from "node:assert/strict";
import { Context, resolveHost } from "../runtime.js";
import { installSearch } from "../search.js";
const { SqliteSessionQueryEngine: Engine } = await import(resolveHost("dsh-session-query-sqlite"));
const make = id => {
  let events = Object.freeze([]);
  const s = { id, inheritedEventCount: 0, header: { version: 4, id, createdAt: 1, cwd: "/sample", isSeeded: false },
    reads: 0, snapshotEvents() { this.reads++; return events; },
    append(text) { const seq = events.length; events = Object.freeze([...events, Object.freeze({
      type: "tool/call", seq, time: seq + 1, data: { name: "test", arguments: text },
    })]); } };
  s.append("needle one"); s.append("needle two");
  return s;
};
function fixture(t, flags, persistence, openAt = "first-search") {
  const ctx = new Context(), live = new Map(["a","b"].map(id => [id, make(id)]));
  ctx.provide("sessions", {list: () => [...live.values()], get: id => live.get(id)});
  ctx.provide("sessionProjections", { register: () => () => {} });
  if (persistence) ctx.provide("sessionPersistence", persistence);
  const db = new Engine(ctx, {path: ":memory:", openAt});
  const stop = installSearch(db, k => flags.has(k));
  t.after(async () => {stop(); await db.close(); await ctx.fiber.dispose();});
  return {ctx,db,live,stop};
}
const all = () => new Set(["searchLocal","searchReuse","searchYield"]);
const events = (db,sessionId,options={}) => db.searchEvents({sessionId,query:"needle",...options});
const globalSearch = db => db.searchSessions({query:"needle"});
test("read-only second search method leaves both native methods intact", t=>{
  const {db,stop}=fixture(t,all());stop();
  const first=db.searchEvents, second=db.searchSessions;
  Object.defineProperty(db,"searchSessions",{value:second,configurable:true,writable:false});
  assert.equal(installSearch(db,()=>true),undefined);
  assert.equal(db.searchEvents,first);assert.equal(db.searchSessions,second);
});

test("retained legacy search delegates after removal",async t=>{
  const {db,stop,live}=fixture(t,all());
  const previous=db.searchEvents.bind(db);
  db.searchEvents=(...args)=>previous(...args);
  await events(db,"a");const before=live.get("b").reads;
  stop();await events(db,"a");assert.ok(live.get("b").reads>before);
});

test("target-only search preserves unrelated rows, filters, generations and serialization", async t => {
  const flags = new Set(), {db,live} = fixture(t, flags);
  const baseline = await globalSearch(db); assert.equal(baseline.items.length,2);
  const native = await events(db,"a"), b=live.get("b"), calls=b.reads;
  flags.add("searchLocal");
  assert.deepEqual(await events(db,"a"),native); assert.equal(b.reads,calls);
  const first=await events(db,"a",{limit:1}); assert.ok(first.nextCursor);
  b.append("needle third");
  const [second,bPage]=await Promise.all([events(db,"a",{limit:1,cursor:first.nextCursor}), events(db,"b")]);
  assert.deepEqual([...first.items,...second.items],native.items);assert.equal(bPage.items.length,3);
  assert.equal((await globalSearch(db)).items.length,2);
  live.get("a").append("needle new");
  await assert.rejects(events(db,"a",{limit:1,cursor:first.nextCursor}));
  live.delete("a");await assert.rejects(events(db,"a"),e=>e.code==="SESSION_QUERY_SESSION_NOT_FOUND");
  assert.equal((await globalSearch(db)).items.length,1);
});
function storage() {
  const rows = new Map(["c","d"].map(id => [id,make(id)]));
  const snap = s => ({header:s.header,revision:String(s.snapshotEvents().length)});
  const calls = [];
  return {rows,calls,
    async list(){calls.push("list");return [...rows.values()].map(snap);},
    async stat(id){calls.push("stat:"+id);return rows.has(id) ? snap(rows.get(id)) : undefined;},
    async open(id,mode){assert.equal(mode,"read");calls.push("open:"+id);const s=rows.get(id);
      return {header:s.header,inheritedEventCount:0,read:async()=>({events:s.snapshotEvents()}),close:async()=>calls.push("close:"+id)};},
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test("cold stat avoids list, reuses stable revision, preserves other sessions and caller visibility", async t => {
  const disk=storage(), flags=all(), {db,live}=fixture(t,flags,disk);await tick();
  const first=await events(db,"c");assert.equal(first.items.length,2);
  assert.deepEqual(disk.calls,["stat:c","open:c","close:c","stat:c"]);
  disk.calls.length=0;assert.deepEqual(await events(db,"c"),first);assert.deepEqual(disk.calls,["stat:c","stat:c"]);
  assert.equal((await globalSearch(db)).items.length,4);
  disk.rows.get("c").append("needle fresh");assert.equal((await events(db,"c")).items.length,3);
  live.set("c",make("c"));assert.equal((await events(db,"c")).items.length,2);
  live.get("c").header.cwd="/different";await assert.rejects(events(db,"c"),e=>e.code==="SESSION_QUERY_SOURCE_CONFLICT");
  live.delete("c");assert.equal((await events(db,"c")).items.length,3);
  disk.rows.delete("c");await assert.rejects(events(db,"c"),e=>e.code==="SESSION_QUERY_SESSION_NOT_FOUND");
  assert.equal((await events(db,"d")).items.length,2);
  flags.clear();assert.equal((await globalSearch(db)).items.length,3);
});
test("unchanged and appended snapshots keep byte-identical native fingerprints and results", async t=>{
  const flags=all(), {db,live,stop}=fixture(t,flags);
  const sql=()=>db._requireDb().prepare("SELECT id,generation,fingerprint FROM temp.live_sessions ORDER BY id").all();
  for (let i=0;i<3;i++){
    live.get("a").append("needle 中文 "+i);
    flags.add("searchReuse");const optimized=await globalSearch(db),rows=sql();
    assert.deepEqual(await globalSearch(db),optimized);assert.deepEqual(sql(),rows);
    flags.clear();assert.deepEqual(await globalSearch(db),optimized);assert.deepEqual(sql(),rows);
  }
  flags.add("searchReuse");live.set("a",make("a"));assert.equal((await events(db,"a")).items.length,2);
  stop();assert.equal(db.searchEvents,Engine.prototype.searchEvents);
});
test("yield permits cancellation before a transaction, with the previous generation intact", async t=>{
  const {db,live}=fixture(t,all());await globalSearch(db);
  const gen=db._globalGeneration;live.get("a").append("needle added");
  const ac=new AbortController();const pending=db.searchEvents({sessionId:"a",query:"needle"},{signal:ac.signal});
  setImmediate(()=>ac.abort());await assert.rejects(pending,e=>e.code==="SESSION_QUERY_ABORTED");
  assert.equal(db._globalGeneration,gen);assert.equal((await events(db,"a")).items.length,3);
});
test("disabled deployments and invalid requests never bypass engine checks",async t=>{
  const {db}=fixture(t,all(),undefined,"never");
  await assert.rejects(events(db,"a"),e=>e.code==="SESSION_QUERY_SEARCH_DISABLED");assert.equal(db._db,undefined);
  assert.equal(installSearch({},()=>true),undefined);
});
test("append retains indexed prefix and rollback does not publish a partial suffix", async t => {
  const flags=all(), {db,live}=fixture(t,flags);
  await globalSearch(db);const sql=db._requireDb();
  const state=()=>sql.prepare("SELECT rowid,seq FROM temp.live_docs WHERE session_id=? ORDER BY seq").all("a");
  const before=state();const generation=db._globalGeneration;
  const session=live.get("a"), prior=session.snapshotEvents();
  session.append("needle suffix");
  sql.exec("CREATE TEMP TRIGGER reject_header BEFORE INSERT ON live_sessions BEGIN SELECT RAISE(ABORT, 'injected'); END");
  await assert.rejects(events(db,"a"),e=>e.code==="SESSION_QUERY_INDEX_FAILED");
  assert.deepEqual(state(),before);assert.equal(db._globalGeneration,generation);
  sql.exec("DROP TRIGGER reject_header");assert.equal((await events(db,"a")).items.length,3);
  const prefix=state(), pinned=session.snapshotEvents();session.append("needle last");
  assert.equal((await events(db,"a")).items.length,4);
  assert.deepEqual(state().slice(0,pinned.length),prefix);assert.equal(prior.length,2);
});
function message(seq, text, replace=false) {
  return Object.freeze({type:"user/message",seq,time:seq+1,data:{content:[{type:"text",text}]},
    surfaceOp:replace?{op:"replace",startSeq:0,endSeq:0}:"append",...(replace?{sourceEventSeqs:[0]}:{})});
}
test("surface replacements reclassify old hits and global matches remain native",async t=>{
  const flags=all(),{db,live}=fixture(t,flags);let snapshot=Object.freeze([message(0,"needle old")]);
  live.get("a").snapshotEvents=()=>snapshot;
  const view=surface=>events(db,"a",{filters:[{kind:"surface",values:[surface]}]});
  assert.equal((await view("current")).items.length,1);
  snapshot=Object.freeze([...snapshot,message(1,"replacement",true)]);
  assert.equal((await view("current")).items.length,0);assert.equal((await view("shadowed")).items.length,1);
  const actual=await globalSearch(db);flags.clear();assert.deepEqual(await globalSearch(db),actual);
});
test("cold revision races retry and a storage swap never reuses an old source",async t=>{
  const disk=storage(),{db}=fixture(t,all(),disk);await tick();
  const open=disk.open.bind(disk);let once=true;disk.open=async(...args)=>{
    const handle=await open(...args);handle.close=async()=>{if(once){once=false;disk.rows.get("c").append("needle late")}};return handle;};
  assert.equal((await events(db,"c")).items.length,3);assert.equal(disk.calls.filter(x=>x==="open:c").length,2);
  const other=storage();other.rows.delete("c");db._persistenceBinding={identity:Symbol(),service:other};
  await assert.rejects(events(db,"c"),e=>e.code==="SESSION_QUERY_SESSION_NOT_FOUND");assert.ok(other.calls.includes("list"));
});
test("actual Cordis service binding and volatile switches restore native calls on disposal",async t=>{
  const {setupSearch}=await import("../search.js");const {db,ctx,stop,live}=fixture(t,new Set());stop();
  const flags=new Set(["searchLocal"]);let status;
  const fiber=ctx.plugin({name:"search-fix-test",apply(child){status=setupSearch(child,k=>flags.has(k))}});await fiber.await();await tick();
  assert.equal(status("searchLocal"),true);assert.equal(status("searchYield"),false);
  await events(ctx.get("sessionQuery"),"a");assert.equal(live.get("b").reads,0);
  flags.clear();await events(ctx.get("sessionQuery"),"a");assert.equal(live.get("b").reads,1);
  await fiber.dispose();assert.equal(db.searchEvents,Engine.prototype.searchEvents);assert.equal(status("searchLocal"),null);
});
test("real SessionStore and Fix plugin through a Cordis consumer retain native results",async t=>{
  const {SessionStore}=await import(resolveHost("dsh-session-store"));
  const {ArraySessionData,SessionDataService}=await import(resolveHost("dsh-session-data"));
  const {apply,Config}=await import("../index.js");
  const ctx=new Context();t.after(()=>ctx.fiber.dispose());
  const data=new SessionDataService(ctx),store=new SessionStore(ctx);
  ctx.provide("sessionProjections",{register:()=>()=>{}});
  const db=new Engine(ctx,{path:":memory:"});
  for(const id of ["a","b"]){
    const raw=new ArraySessionData({header:Object.freeze(make(id).header),inheritedEventCount:0,events:[]},data);
    const session=store.prepare(raw,{mode:"create"});const leave=store.enter(session);store.announce(session);t.after(leave);
    session.append("user/message",{content:[{type:"text",text:"needle "+id}]},{surfaceOp:"append"});
  }
  const native=await events(db,"a");const before=await globalSearch(db);
  const fiber=ctx.plugin({name:"fix-integration",apply,Config},{searchLocal:true,searchReuse:true,searchYield:true});await fiber.await();await tick();
  const count=db._globalGeneration;const get=()=>ctx.get("sessionQuery");
  assert.deepEqual(await events(get(),"a"),native);assert.deepEqual(await globalSearch(get()),before);assert.equal(db._globalGeneration,count);
  store.get("a").append("user/message",{content:[{type:"text",text:"needle again"}]},{surfaceOp:"append"});
  const result=await events(get(),"a");assert.equal(result.items.length,2);await fiber.dispose();
  assert.deepEqual(await events(get(),"a"),result);await db.close();
});
test("all independent flag combinations return the same result as the native engine",async t=>{
  const flags=new Set(), {db,live}=fixture(t,flags);
  const local=await events(db,"a"),global=await globalSearch(db);
  for(let mask=0;mask<8;mask++){
    flags.clear();[...all()].forEach((key,i)=>{if(mask&(1<<i))flags.add(key);});
    const before=live.get("b").reads;assert.deepEqual(await events(db,"a"),local);
    assert.equal(live.get("b").reads-before,Number(!(mask&1)));
    assert.deepEqual(await globalSearch(db),global);
  }
});
test("desktop root never and isolated tool first-search bind only the working provider", async t => {
  const {setupSearch}=await import("../search.js");const {ctx,db,stop,live}=fixture(t,all(),undefined,"never");stop();
  const scope=ctx.isolate("sessionQuery");const rows=[];ctx.provide("loader",{entries:()=>rows});
  const makeTool=()=>new Engine(scope,{path:":memory:",openAt:"first-search"});
  const entry={ctx:scope,options:{name:"@deepseek-ai/dsh-session-query-sqlite",id:"optional-session-query-sqlite"}};
  const one=makeTool();rows.push(entry);let status;
  const fiber=ctx.plugin({name:"isolated-fix",apply(child){status=setupSearch(child,()=>true)}});await fiber.await();await tick();
  assert.equal(db.searchEvents,Engine.prototype.searchEvents);
  assert.notEqual(one.searchEvents,Engine.prototype.searchEvents);assert.equal(status("searchLocal"),true);
  await events(scope.get("sessionQuery"),"a");assert.equal(live.get("b").reads,0);
  rows.pop();scope.emit("internal/service","sessionQuery",undefined);await tick();
  assert.equal(one.searchEvents,Engine.prototype.searchEvents);assert.equal(status("searchLocal"),null);
  rows.push(entry);scope.emit("internal/service","sessionQuery",one);await tick();
  assert.equal(status("searchLocal"),true);await fiber.dispose();assert.equal(one.searchEvents,Engine.prototype.searchEvents);await one.close();
});

test("disabled dedicated provider never reattaches legacy optimizations", async t => {
  const { setupSearch } = await import("../search.js");
  const { ctx, stop } = fixture(t, all()); stop();
  const entry = {disabled:true,options:{id:"session-search-sqlite",name:"@deepseek-ai/dsh-session-search-sqlite"}};
  ctx.provide("loader", {entries:()=>[entry]});
  const status = setupSearch(ctx,()=>true); await tick();
  assert.equal(status("searchReuse"),null);
});

test("native sessionSearch owns field searches and releases the legacy hook", async t => {
  let path;
  try { path = resolveHost("dsh-session-search-sqlite"); } catch { return t.skip("legacy host"); }
  const { SqliteSessionSearch } = await import(path);
  const { setupSearch } = await import("../search.js");
  const { readStatus } = await import("../status.js");
  const disk = { ...storage(), persistenceId: "fixture", drainFlushed() {} };
  const { ctx, db, stop } = fixture(t, all(), disk);
  stop();
  const status = setupSearch(ctx, () => true);
  await tick();
  assert.equal(status("searchReuse"), true);
  const native = new SqliteSessionSearch(ctx, { indexPath: ":memory:", warmup: false });
  await tick();
  const query = { sessionId: "c", query: "needle", fields: ["tool-call"] };
  const result = await native.searchSession(query);
  assert.equal(result.items.length, 2);
  assert.deepEqual(await native.searchSession(query), result);
  assert.equal((await native.searchSession({ ...query, fields: ["prompt"] })).items.length, 0);
  assert.equal(native.searchSession, SqliteSessionSearch.prototype.searchSession);
  assert.equal(db.searchEvents, Engine.prototype.searchEvents);
  assert.equal(status("searchReuse"), null);
  assert.equal(readStatus(ctx, () => true).nativeSearch, true);
});
