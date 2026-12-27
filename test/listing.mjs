import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { Context, resolveHost } from "../runtime.js";
import { setupListing } from "../listing.js";
const { JsonlSessionPersistence: Store } = await import(resolveHost("dsh-session-persistence-jsonl"));
async function fixture(t, concurrency=3) {
  const ctx=new Context(), root=await mkdtemp(join(tmpdir(),"fix-list-"));
  const db=new Store(ctx,{root,compression:"none",listConcurrency:concurrency});
  const add=async(id,cwd)=>{
    const header={id,cwd,createdAt:1,version:4,delegationDepth:0,isSeeded:false};
    const path=db.locate(header).path;await mkdir(dirname(path),{recursive:true});
    await writeFile(path,JSON.stringify(db.generationFormat.encodeHeader(header,0))+"\n");return path;
  };
  t.after(async()=>{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true})});
  for(let i=0;i<12;i++) await add("s"+i,"/p"+i);
  const baseline=await db.list(), expected=await db.stat("s9");
  const flags=new Set();let report;
  const fiber=ctx.plugin({name:"listing-test", apply(c){report=setupListing(c,k=>flags.has(k))}});
  await fiber.await();await new Promise(r=>setImmediate(r));
  return {ctx,db,flags,report,fiber,add,baseline,expected};
}
test("same-turn lists share only discovery, isolate cancellation and see subsequent changes",async t=>{
  const {db,ctx,flags,report,baseline,add}=await fixture(t);flags.add("listBatch");
  const store=ctx.get("sessionPersistence");let scans=0;const scan=db.listArtifacts;
  db.listArtifacts=function(...a){scans++;return scan.apply(this,a)};
  const ac=new AbortController();const a=store.list({signal:ac.signal}),b=store.list(),c=store.list();ac.abort();
  await assert.rejects(a,{name:"AbortError"}); const [x,y]=await Promise.all([b,c]);
  assert.deepEqual(x,baseline);assert.deepEqual(y,baseline);assert.equal(scans,1);
  x[0].header.cwd="changed";assert.notEqual(y[0].header.cwd,x[0].header.cwd);
  await add("new","/new");assert.equal((await store.list()).length,13);assert.equal(scans,2);
  assert.ok(report().stats.joined>=1);flags.clear();await Promise.all([db.list(),db.list()]);assert.equal(scans,4);
});
test("native limit is reversible and custom limits stay unchanged",async t=>{
  for(const n of [3,2]) {
    const {db,flags,fiber,baseline}=await fixture(t,n);flags.add("listParallel");
    assert.deepEqual(await db.list(),baseline);assert.equal(db.listLimit.concurrency,n===3?8:n);
    flags.clear();await db.list();assert.equal(db.listLimit.concurrency,n);
    flags.add("listParallel");await db.list();await fiber.dispose();assert.equal(db.listLimit.concurrency,n);
    assert.equal(db.list,Store.prototype.list);assert.equal(db.stat,Store.prototype.stat);
  }
});
test("stat preserves missing, abort and duplicate rejection; writes keep original lookup",async t=>{
  const {db,ctx,flags,expected,add,report}=await fixture(t);flags.add("statParallel");
  const store=ctx.get("sessionPersistence");
  assert.deepEqual(await store.stat("s9"),expected);assert.equal(await store.stat("missing"),undefined);
  await assert.rejects(store.stat("s9",{signal:AbortSignal.abort()}),{name:"AbortError"});
  assert.equal(db.findLog,Store.prototype.findLog);assert.ok(report().stats.lookups>=2);
  await add("s9","/second");await assert.rejects(store.stat("s9"),/duplicate JSONL/);
});
test("all callers cancelling cannot poison a fresh call in the same turn", async t=>{
  const {db,flags,baseline}=await fixture(t); flags.add("listBatch");
  const controller=new AbortController();const old=db.list({signal:controller.signal});controller.abort();
  const fresh=db.list(); await Promise.all([assert.rejects(old,{name:"AbortError"}),fresh.then(x=>assert.deepEqual(x,baseline))]);
});
test("failed shared scan clears on retry and later calls see new files", async t=>{
  const {db,flags,baseline,add}=await fixture(t);flags.add("listBatch");
  const native=db.listArtifacts;let release;const barrier=new Promise(r=>release=r);
  db.listArtifacts=async function(signal){await barrier;throw new Error("read failed")};
  const a=db.list(),b=db.list();await new Promise(r=>setImmediate(r));db.listArtifacts=native;
  await add("more","/p0");const c=await db.list();release();
  for(const p of [a,b])await assert.rejects(p,/read failed/); assert.equal(c.length,baseline.length+1);
});
test("parallel metadata lookup retains native legacy layout refusal and original error ordering", async t=>{
  const {db,flags,add}=await fixture(t);const path=await add("check","/xyz");
  await writeFile(join(dirname(dirname(path)),"check.jsonl"),"legacy");
  const error=()=>db.stat("check").then(()=>assert.fail("legacy accepted"),e=>e.message);
  const expected=await error();flags.add("statParallel");assert.match(expected,/flat-file/);assert.equal(await error(),expected);
});
test("later owner of the concurrency limit survives disposal",async t=>{
  const {db,flags,fiber}=await fixture(t);flags.add("listParallel");await db.list();
  db.listLimit.concurrency=6;await fiber.dispose();assert.equal(db.listLimit.concurrency,6);
});

test("compressed logs: native lookups, detached lists and changed headers stay equivalent",async t=>{
  const {zstdCompressSync}=await import("node:zlib");
  const ctx=new Context(),root=await mkdtemp(join(tmpdir(),"fix-zstd-"));
  t.after(async()=>{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true})});
  const db=new Store(ctx,{root,compression:"zstd"});
  const flags=new Set(), status=setupListing(ctx,k=>flags.has(k));await new Promise(r=>setImmediate(r));
  const row={id:"示例",cwd:"/示例",createdAt:1,version:4,isSeeded:false,delegationDepth:0};
  const path=db.locate(row).path;await mkdir(dirname(path),{recursive:true});
  const write=()=>writeFile(path,zstdCompressSync(Buffer.from(JSON.stringify(db.generationFormat.encodeHeader(row,0))+"\n")));
  await write();const original=await db.list();assert.equal(original.length,1);const stored=await db.stat(row.id);
  for(const k of ["listBatch","listParallel","statParallel"])flags.add(k);
  assert.deepEqual(await db.list(),original);assert.deepEqual(await db.stat(row.id),stored);
  row.createdAt=123456;await write();assert.equal((await db.list())[0].header.createdAt,123456);
  assert.equal((await db.stat(row.id)).header.createdAt,123456);assert.equal(status().stats.concurrency,8);
});
