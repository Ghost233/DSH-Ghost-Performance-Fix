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

test("native Loader mounts the real package and changes flags without service replacement", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"ghost-inventory-test-")));
  const dir = dirname(import.meta.dirname);
  mkdirSync(join(root,"node_modules"));
  symlinkSync(dir,join(root,"node_modules/dsh-ghost-performance-fix"),"dir");
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.equal(realpathSync(root),root);
    rmSync(root,{recursive:true});
  });
  ctx.logger = { error: e => assert.fail(String(e)), warn: e => assert.fail(String(e)) };
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(join(root,"package.json")).href}).await();
  await new Promise(resolve => setImmediate(resolve));
  const loader = ctx.get("loader");
  ctx.provide("settings", {describe: () => [{ns:"locale", value:{preference:"zh"}},{ns:"other"}]});
  const rows=composeEntries([loadOverlayPatches("dsh",join(dir,"cordis.patch.yml"))]);
  await loader.root.update(rows);
  await loader.await();
  for (const e of loader.entries()) { await e.fiber?.await(); assert.equal(e.fiber?.state, 2); }
  const service=ctx.get("ghostPerformanceFix");
  assert.equal(service.enabled("inventory"),false);
  const entry=loader.resolve("ghost-performance-fix");
  await entry.update({config:{inventory:true,timeline:true}});
  assert.equal(service.enabled("inventory"),true);
  const language=loader.resolve("ghost-performance-locale").ctx.get("settings");
  assert.equal(language.describe({redactSecrets:true}).length,1);
  assert.equal(ctx.get("settings").describe().length,2);
  assert.ok(ctx.get("pluginInventory"));
  await entry.update({config:{}});
  assert.equal(service.enabled("inventory"),false);
  assert.equal(language.describe({redactSecrets:true}).length,2);
});

test("official SettingsForms sees all switches and reuses only synchronous reads", async t => {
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
    {id:"ghost-performance-fix",name:pathToFileURL(join(dir,"index.js")).href,config:{configuration:true}},
    {id:"settings",name:"@deepseek-ai/dsh-settings",disabled:{__jsExpr:"!ctx.get('profileContext')"}},
  ]);
  await loader.await();
  assert.equal(loader.resolve("settings").disabled, false);
  assert.equal(readStatus(ctx, ctx.get("ghostPerformanceFix").enabled).flags.configuration, true);
  const read=()=>ctx.get("settings").describe({redactSecrets:true})[0];
  const before=reads;
  const form=read();
  assert.equal(form.ns,"ghost-performance-fix");
  assert.equal(Object.keys(form.value).length,Object.keys(Config({})).length);
  assert.equal(form.value.configuration,true);
  read(); assert.equal(reads-before,1);
  await Promise.resolve(); read(); assert.equal(reads-before,2);
});
