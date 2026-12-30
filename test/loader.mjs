import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { Context, resolveHost } from "../runtime.js";
import { readStatus } from "../status.js";
import { Config } from "../index.js";
const { default: Loader } = await import(resolveHost("cordis-plugin-loader"));
const { loadOverlayPatches, composeEntries } = await import(resolveHost("dsh-app-boot"));

test("desktop disablement survives Web warmup and removing the override restores the provider", t => {
  const id = "session-search-sqlite";
  const layers = ["dsh-base", "dsh-web-app"].map(pkg =>
    loadOverlayPatches("dsh", join(process.env.DSH_INSTALL_DIR, "..", pkg, "cordis.patch.yml")));
  const provider = extra => composeEntries([...layers, extra]).find(row => row.id === id);
  if (!provider([])) return t.skip("legacy host");
  const off = provider([{id, disabled:true}]);
  assert.equal(off.config.warmup, true);
  assert.equal(off.disabled, true);
  assert.equal(provider([]).disabled ?? false, false);
});

test("native inventory survives Fix activation, disablement, and removal during a read", async t => {
  const dir = dirname(import.meta.dirname);
  const root = realpathSync(mkdtempSync(join(tmpdir(),"fix-native-")));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.equal(realpathSync(root),root);
    rmSync(root,{recursive:true});
  });
  mkdirSync(join(root,"node_modules"));
  symlinkSync(dir,join(root,"node_modules/dsh-ghost-performance-fix"),"dir");
  symlinkSync(join(process.env.DSH_INSTALL_DIR,".."),join(root,"node_modules/@deepseek-ai"),"dir");
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(join(root,"package.json")).href}).await();
  const loader=ctx.get("loader");
  const native=[{insert:[{id:"plugin-inventory",name:"@deepseek-ai/dsh-host-plugin-inventory"}]}];
  const patch=loadOverlayPatches("dsh",join(dir,"cordis.patch.yml"));
  const legacy=[{id:"ghost-performance-fix",config:{inventory:true,timeline:true,terminal:true,gateway:true,configuration:true,searchLocal:true,searchReuse:true,searchYield:true,toolSdk:true}}];
  const load=async layers=>{await loader.root.update(composeEntries(layers));await loader.await()};
  const inventory=()=>ctx.get("pluginInventory")[Symbol.for("cordis.original")];
  await load([native]);
  const original=inventory();assert.ok(original);
  await load([native,patch,legacy]);
  assert.ok(inventory()===original);
  const fix=ctx.get("ghostPerformanceFix");
  assert.equal(fix.enabled("toolSdk"),true);
  for(const key of ["inventory","timeline","terminal","gateway","configuration","searchLocal","searchReuse","searchYield"]) assert.equal(fix.enabled(key),false);
  const entry=loader.resolve("ghost-performance-fix");
  await entry.update({disabled:true});await loader.await();
  assert.ok(inventory()===original);
  await entry.update({disabled:false});await loader.await();
  let resume;
  ctx.provide("agentPresets",{compositionInventory:()=>new Promise(resolve=>{resume=resolve})});
  const pending=original.list();
  await new Promise(resolve=>setImmediate(resolve));
  await load([native]);
  resume([]);assert.ok((await pending).entries.length);
  assert.ok(inventory()===original);
  assert.equal(ctx.get("ghostPerformanceFix"),undefined);
});

test("official SettingsForms sees all switches and keeps native configuration reads", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const dir = dirname(import.meta.dirname);
  const root = realpathSync(mkdtempSync(join(tmpdir(),"ghost-forms-test-")));
  t.after(() => {assert.equal(realpathSync(root),root); rmSync(root,{recursive:true});});
  ctx.logger = {error:e=>assert.fail(String(e)), warn:e=>assert.fail(String(e))};
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(join(process.env.DSH_INSTALL_DIR,"package.json")).href}).await();
  await new Promise(resolve => setImmediate(resolve));
  const loader=ctx.get("loader");
  ctx.provide("profileContext",{home:root,dir:root,patchPath:join(root,"cordis.patch.yml")});
  let reads=0;
  ctx.provide("configEditor",{ configuration() {
    reads++;
    return [{entry:loader.resolve("ghost-performance-fix"),inherited:{},override:{}}];
  }});
  await loader.root.update([
    {id:"ghost-performance-fix",name:pathToFileURL(join(dir,"index.js")).href,config:{configuration:true,searchLocal:true,searchReuse:true,searchYield:true,toolSdk:true,inventory:true,timeline:true,terminal:true,gateway:true}},
    {id:"settings",name:"@deepseek-ai/dsh-settings",disabled:{__jsExpr:"!ctx.get('profileContext')"}},
  ]);
  await loader.await();
  assert.equal(loader.resolve("settings").disabled, false);
  assert.equal(readStatus(ctx, ctx.get("ghostPerformanceFix").enabled).flags.configuration, undefined);
  const read=()=>ctx.get("settings").describe({redactSecrets:true})[0];
  const before=reads;
  const form=read();
  assert.equal(form.ns,"ghost-performance-fix");
  assert.equal(Object.keys(form.value).length,Object.keys(Config({})).length);
  assert.equal(form.value.toolSdk,true);
  assert.equal("gateway" in form.value || "terminal" in form.value || "inventory" in form.value || "timeline" in form.value,false);
  read(); assert.equal(reads-before,2);
  await Promise.resolve(); read(); assert.equal(reads-before,3);
});

test("Loader changes only the required memory methods and restores native ownership", async t=>{
  const ctx=new Context();t.after(()=>ctx.fiber.dispose());
  const {SqliteSessionQueryEngine}=await import(resolveHost("dsh-session-query-sqlite"));
  ctx.provide("sessions",{get:()=>undefined,list:()=>[]});
  ctx.provide("sessionProjections",{register:()=>()=>{}});
  const db=new SqliteSessionQueryEngine(ctx,{path:":memory:",openAt:"never",preparedSessionCacheSize:2});
  t.after(()=>db.close());
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(join(process.env.DSH_INSTALL_DIR,"package.json")).href}).await();
  const loader=ctx.get("loader");
  const name=new URL("../index.js",import.meta.url).href;
  const targets=[db,db,db._observations,db._observations];
  const methods=["_readEvent","readSession","read","evictPastCapacity"];
  const native=methods.map((k,i)=>targets[i][k]);
  await loader.root.update([{id:"fix",name,config:{}}]);await loader.await();
  const entry=loader.resolve("fix"),uid=entry.fiber.uid;
  const check=expected=>{
    assert.equal(entry.fiber.uid,uid);
    assert.deepEqual(methods.filter((k,i)=>targets[i][k]!==native[i]),expected);
    assert.equal(db._observations.cacheCapacity,2);
  };
  check([]);
  const keys=["memoryCopy","memoryQueue","memoryStats","memoryBudget","memoryCache","memoryPressure"];
  for(let mask=63;mask>=0;mask--){
    const config=Object.fromEntries(keys.map((key,i)=>[key,!!(mask & (1<<i))]));
    await entry.update({config});await loader.await();
    const reads=config.memoryQueue || config.memoryStats;
    const required=[config.memoryCopy || reads,config.memoryCopy || reads,reads || config.memoryBudget,
      config.memoryCache || config.memoryPressure];
    check(methods.filter((_,i)=>required[i]));
  }
});
