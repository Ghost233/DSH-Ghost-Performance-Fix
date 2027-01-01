import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { Context, resolveHost } from "../runtime.js";
import { setupFork, forkKeys } from "../fork.js";
const { JsonlSessionPersistence: Store } = await import(resolveHost("dsh-session-persistence-jsonl"));
async function fixture(t, compression="zstd") {
  const ctx = new Context(), root = await mkdtemp(join(tmpdir(),"fix-fork-"));
  t.after(async () => { await ctx.fiber.dispose(); await rm(root,{recursive:true,force:true}); });
  const db = new Store(ctx,{root,compression});
  const head = {version:4,id:"parent",createdAt:1,cwd:"/test",isSeeded:false,delegationDepth:0};
  const rows = Array.from({length:521},(_,seq)=>({seq,time:seq+1,type:"sample/test",ignorable:true,data:{text:"你好".repeat(900)+seq}}));
  const parent = await db.create(head); await parent.append(rows); await parent.close();
  const marker = {type:"session/end-seed",seq:500,time:600,data:{inherited:true}};
  const path = id => db.locate({...head,id}).path;
  const flags = new Set(forkKeys); let report, calls=0;
  const commands = {async forkSession(id,plan) {
    calls++; const {child, beforeWrite} = await plan({cursor:520}); beforeWrite?.();
    const handle = await ctx.get("sessionPersistence").create({...head,id:child,isSeeded:true},
      {inheritedEventCount:500,parentSource:{sessionId:id,endSeq:500,continuation:[marker]}});
    await handle.close(); return child;
  }};
  ctx.provide("sessionController",{commands});
  const fiber = ctx.plugin({name:"fork-test",apply(c){report=setupFork(c,key=>flags.has(key))}});
  await fiber.await(); await new Promise(r=>setImmediate(r));
  const fork = (child,plan=()=>({child}))=>commands.forkSession("parent",plan);
  return {db,flags,report,fork,fiber,path,commands,calls:()=>calls,expected:[...rows.slice(0,500),marker]};
}

for (const codec of ["zstd","none"]) test(`streamed ${codec} fork reopens without Fix and leaves parent unchanged`,async t=>{
  const {db,report,fork,fiber,path,expected}=await fixture(t,codec);
  const before=await readFile(path("parent"));
  assert.equal(await fork("child"),"child");
  const stats=report().stats; assert.ok(stats.batches>1); assert.equal(stats.events,501);
  assert.ok(stats.peakMiB>0); assert.equal(stats.completed,1);
  await fiber.dispose(); assert.equal(db.materialize,Store.prototype.materialize);
  const child=await db.open("child","read");assert.equal(child.inheritedEventCount,500);
  assert.deepEqual((await child.read()).events,expected); await child.close();
  assert.deepEqual(await readFile(path("parent")),before);
});
test("failure mid-stream removes only the new temp and permits retry",async t=>{
  const {db,fork,path,report}=await fixture(t);
  const original=db.generationFormat.encodeEvent;
  db.generationFormat.encodeEvent=e=>{if(e.seq===310)throw Error("injected");return original(e)};
  await assert.rejects(fork("retry"),/injected/);
  assert.deepEqual((await readdir(dirname(path("retry")))).filter(x=>x!=="session.lock"),[]);
  assert.equal(await db.stat("retry"),undefined);assert.equal(report().stats.failed,1);
  db.generationFormat.encodeEvent=original;await fork("retry");assert.ok(await db.stat("retry"));
});
test("guard rejects before observing and busy gate releases on failure", async t=>{
  const {db,fork,calls,report}=await fixture(t);
  const real=db.stat;db.stat=async()=>({sizeBytes:2**40});
  await assert.rejects(fork("huge"),/内存/);assert.equal(calls(),0);db.stat=real;
  let release;const pending=new Promise(r=>release=r);
  const first=fork("one",async()=>{await pending;throw Error("plan failed")});
  await assert.rejects(fork("two"),/分叉/);release();await assert.rejects(first,/plan failed/);
  await fork("three");assert.equal(report().stats.blocked,2);
});
test("switches off preserve native encoding and later method owners",async t=>{
  const {db,flags,fork,report,fiber,commands}=await fixture(t);flags.clear();
  await fork("native");assert.equal(report().stats.completed,0);
  flags.add("forkStats");await fork("stats");assert.equal(report().stats.completed,1);
  assert.equal(report().stats.batches,0);
  const later=()=>{};db.materialize=later;commands.forkSession=later;await fiber.dispose();
  assert.equal(db.materialize,later);assert.equal(commands.forkSession,later);
});

test("fork options stay fixed during planning and refresh on the next call", async t => {
  const {fork, flags, report} = await fixture(t);
  await fork("streamed", () => { flags.clear(); return {child:"streamed"}; });
  assert.ok(report().stats.batches > 1);
  await fork("native");
  assert.equal(report().stats.completed, 1);
  flags.add("forkStats");
  await fork("measured");
  assert.equal(report().stats.completed, 2);
  assert.equal(report().stats.batches, 0);
});

test("unload during planning finishes the streamed write before detaching",async t=>{
  const {fork,fiber,db}=await fixture(t);
  await fork("inflight",async()=>{
    await fiber.dispose();
    return {child:"inflight",beforeWrite(){assert.notEqual(db.materialize,Store.prototype.materialize)}};
  });
  assert.equal(db.materialize,Store.prototype.materialize);
  assert.ok(await db.stat("inflight"));
});
test("second guard checks the selected cut and yields before the actual fork",async t=>{
  const {fork,report,flags}=await fixture(t);
  await assert.rejects(fork("limit",()=>({child:"limit",cut:{kind:"exact",seq:2**30}})),/内存/);
  assert.equal(report().stats.blocked,1);
  flags.delete("forkStream");flags.delete("forkGuard");
  let yielded=false;
  await assert.rejects(fork("throw",()=>{throw Error("plan error")}),/plan error/);
  await fork("good",()=>{setImmediate(()=>yielded=true);return {child:"good",beforeWrite(){assert.equal(yielded,true)}}});
  assert.equal(yielded,true);assert.equal(report().stats.batches,0);
});
test("parallel forks stay isolated when the single-fork limit is off",async t=>{
  const {fork,flags,report,expected,db}=await fixture(t);
  flags.delete("forkSingle");flags.delete("forkYield");
  await Promise.all([fork("left"),fork("right")]);
  assert.equal(report().stats.completed,2);assert.equal(report().stats.active,0);
  for(const id of ["left","right"]){
    const reader=await db.open(id,"read");assert.deepEqual((await reader.read()).events,expected);await reader.close();
  }
});
test("incompatible controller leaves persistence alone",async t=>{
  const {db,fiber}=await fixture(t);await fiber.dispose();
  assert.equal(db.materialize,Store.prototype.materialize);
  const other=new Context();t.after(()=>other.fiber.dispose());
  other.provide("sessionController",{commands:{}});other.provide("sessionPersistence",db);
  const report=setupFork(other,()=>true);await new Promise(r=>setImmediate(r));
  assert.equal(report().flags,undefined);assert.equal(db.materialize,Store.prototype.materialize);
});

for (const codec of ["none","zstd"]) test(`unload at second batch preserves ${codec} parent and child`,async t=>{
  const {db,fork,fiber,path,expected}=await fixture(t,codec);
  const before=await readFile(path("parent"));
  const encode=db.generationFormat.encodeEvent;
  let disposal;
  db.generationFormat.encodeEvent=function(event){
    if(event.seq===310) disposal=fiber.dispose();
    return encode.call(this,event);
  };
  try { await fork("during");assert.ok(disposal);await disposal; }
  finally { db.generationFormat.encodeEvent=encode; }
  assert.equal(db.materialize,Store.prototype.materialize);
  const child=await db.open("during","read");
  try { assert.deepEqual((await child.read()).events,expected); } finally { await child.close(); }
  assert.deepEqual(await readFile(path("parent")),before);
});
