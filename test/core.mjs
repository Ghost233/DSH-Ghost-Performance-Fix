import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Context, resolveHost } from "../runtime.js";
import { Config, apply } from "../index.js";
import { apply as timeline } from "../timeline.js";
const { updateVolatile } = await import(resolveHost("cosmokit"));
const { composeEntries, loadOverlayPatches } = await import(resolveHost("dsh-app-boot"));
const { interpolate } = await import(resolveHost("cordis-plugin-loader"));
const patch = loadOverlayPatches("dsh", fileURLToPath(new URL("../cordis.patch.yml", import.meta.url)));
const ctxFor = t => { const ctx = new Context(); t.after(() => ctx.fiber.dispose()); return ctx; };

test("all 22 native settings are independently switchable, initially off", t => {
  const ctx = ctxFor(t), config = Config({});
  apply(ctx, config);
  const service = ctx.get("ghostPerformanceFix");
  assert.equal(Object.keys(config).length, 22);
  for (const key of ["inventory", "configuration", "timeline", "terminal", "gateway", "compactCards", "compactRoutes"]) {
    assert.ok(Object.keys(config).includes(key));
  }
  for (const key of Object.keys(config)) {
    assert.equal(service.enabled(key), false);
    updateVolatile(config[key], Config({ [key]: true })[key]);
    assert.deepEqual(Object.keys(config).filter(k => service.enabled(k)), [key]);
    updateVolatile(config[key], Config({})[key]);
    assert.equal(service.enabled(key), false);
  }
});

test("only Settings reads are reused, never past the next microtask", async t => {
  const ctx = ctxFor(t);
  apply(ctx, Config({configuration:true}));
  let reads = 0;
  const editor = {configuration: () => [{id:++reads}]};
  const caller = {fiber:{entry:{options:{name:"@deepseek-ai/dsh-settings"}}}};
  const access = () => ctx.waterfall("internal/get", caller, "configEditor", new Error(), () => editor);
  assert.equal(access().configuration()[0].id, 1);
  assert.equal(access().configuration()[0].id, 1);
  await Promise.resolve();
  assert.equal(access().configuration()[0].id, 2);
  ctx.emit("app-boot/config-reload");
  assert.equal(access().configuration()[0].id, 3);
  caller.fiber.entry.options.name = "other";
  assert.equal(access(), editor);
});

test("isolated Timeline reads only locale and invalidates on changes", t => {
  const ctx = ctxFor(t), cfg = Config({timeline:true});
  apply(ctx,cfg);
  let reads = 0, preference = "zh";
  ctx.provide("settings", {describe() { reads++; return [{ns:"locale",value:{preference}}, {ns:"other"}]; }});
  const scope = ctx.isolate("settings");
  timeline(scope);
  const read = () => scope.get("settings").describe({redactSecrets:true});
  assert.equal(read().length,1); assert.equal(read()[0].value.preference,"zh"); assert.equal(reads,1);
  preference = "fr"; ctx.emit("settings/document-updated", "locale", 1);
  assert.equal(read()[0].value.preference,"fr");
  updateVolatile(cfg.timeline,Config({}).timeline);
  assert.equal(read().length,2); assert.equal(read().length,2); assert.equal(reads,4);
});

test("native layers keep the original terminal and gateway with independent thresholds", async t => {
  const ctx = ctxFor(t);
  const layers = ["base","web-app","timeline","experimental-terminal-bundle"].map(n =>
    loadOverlayPatches("dsh", fileURLToPath(new URL("../cordis.patch.yml", resolveHost("dsh-"+n)))));
  const flatten = items => items.flatMap(item => item.group ? [item,...flatten(item.config)] : [item]);
  const rows = flatten(composeEntries([...layers,patch]));
  const row = id => rows.find(r => r.id===id);
  ctx.provide("loader", {entries: () => rows.map(options => ({options}))});
  const options = row("ghost-performance-fix");
  const terminal = row("optional-terminal-panel"), gateway = row("typert-gateway");
  const { Config: panel } = await import(resolveHost("dsh-terminal-panel"));
  const { default: Gateway } = await import(resolveHost("dsh-api-gateway"));
  const read = () => [panel(interpolate(ctx,terminal.config)).probeIntervalMs,Gateway.Config(interpolate(ctx,gateway.config)).streamOutboxBytes];
  assert.deepEqual(read(),[1000,1048576]);
  options.config = {terminal:true}; assert.deepEqual(read(),[2000,1048576]);
  options.config = {gateway:true}; assert.deepEqual(read(),[1000,262144]);
  options.disabled = true; assert.deepEqual(read(),[1000,1048576]);
  assert.equal(row("timeline-experimental").isolate.settings,row("ghost-performance-locale").isolate.settings);
  assert.equal(row("plugin-inventory").disabled,true);
});
test("Timeline reads the active locale without describing other namespaces", t => {
  const ctx=ctxFor(t); apply(ctx,Config({timeline:true}));
  let preference="zh", reads=0;
  const entry={options:{id:"locale",name:"@deepseek-ai/dsh-client-locale"},fiber:{uid:1,state:2,effectiveConfig:{preference:{get:()=>preference}}}};
  ctx.provide("loader",{entries:()=>[entry]});
  ctx.provide("settings",{describe(){reads++;return [{ns:"locale",value:{preference:"fallback"}}]}});
  const scope=ctx.isolate("settings");timeline(scope);
  const value=()=>scope.get("settings").describe({redactSecrets:true})[0].value.preference;
  assert.equal(value(),"zh"); preference="fr";assert.equal(value(),"fr");assert.equal(reads,0);
  entry.disabled=true;assert.equal(value(),"fallback");assert.equal(reads,1);
});
