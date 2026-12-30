import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { apply, Config } from "../index.js";
import { Context,resolveHost } from "../runtime.js";
const { updateVolatile } = await import(resolveHost("cosmokit"));
const [original, patched] = process.argv.slice(2);
if (!original || !patched) throw new Error("expected original and patched checkout directories");
const load = (dir, file) => import(pathToFileURL(resolve(dir,file)).href);
const { buildCard: old } = await load(original, "plan.js");
const { buildCard: current } = await load(patched, "plan.js");
const { default: Spine } = await load(patched, "index.js");
const ctx = new Context();
const config = Config({compactCards:true, compactRoutes:true, compactStorage:true});
apply(ctx,config);
const fix = ctx.get("ghostPerformanceFix");
let reads=0;
const engine={ hostService: name=>ctx.get(name), listedProviders:()=>[], providerLayers:()=> {reads++;return [];},
  configurableProviders:()=>[],profilePatchText:()=>"", accountLaunchURL:()=>"",catalogProviders:()=>[] };
const route=()=>Spine.prototype.providerRoute.call(engine,{session:{requestHeader:()=>({config:{provider:"sample",baseURL:"https://example.com"}})}});
const before=route(); assert.equal(reads,0);
updateVolatile(config.compactRoutes,Config({}).compactRoutes);
assert.deepEqual(route(),before); assert.equal(reads,1);
const texts=["foo", " a ", "\r\n", "", "another", "中文内容", "trailing ","  leading", "foo\n a ", "foo\r\nanother", "TODO: must keep", "user request", "x\ry", "error: failure"];
let seed=221;const pick=a=>a[(seed=seed*16807%2147483647)%a.length];
for(let i=0;i<250;i++){
 const live=[pick(texts), "x".repeat(i%2?35000:300), ...Array.from({length:15},()=>pick(texts)),pick(texts)].join(i%3?"\n":"\r\n");
 const spans=Array.from({length:22},(_,seq)=>({seq,text:pick(texts),role:pick(["user","assistant","tool"]),source:{kind:pick(["user","other"])},pluginNotice:seq===3}));
 assert.deepEqual(current("",live,spans,{cardFix:fix}),old("",live,spans));
} console.log("250 equivalent");
// Exercise the installed SQLite bridge with a disposable connection.
const { DatabaseSync } = await import("node:sqlite");
const { bindCompactStorage, prepareStorageStatement } = await load(patched, "sqlite-store.js");
const db = new DatabaseSync(":memory:");
const release = bindCompactStorage(() => fix);
try {
  db.exec("CREATE TABLE pin_state(dir TEXT PRIMARY KEY, seq INTEGER); INSERT INTO pin_state VALUES ('a', 7)");
  const prepare = () => prepareStorageStatement(db, "SELECT seq FROM pin_state WHERE dir = ?");
  const stmt = prepare();
  assert.equal(stmt.get("a").seq, 7);
  assert.equal(prepare(), stmt);
  updateVolatile(config.compactStorage, Config({}).compactStorage);
  assert.notEqual(prepare(), stmt);
  assert.equal(prepare().get("a").seq, 7);
} finally { release(); db.close(); }
console.log("SQLite statement reuse and disable verified");
await ctx.fiber.dispose();
