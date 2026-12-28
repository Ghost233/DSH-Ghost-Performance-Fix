import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Context, resolveHost } from "../runtime.js";
import { Config, apply } from "../index.js";
const { updateVolatile } = await import(resolveHost("cosmokit"));
const { composeEntries, loadOverlayPatches } = await import(resolveHost("dsh-app-boot"));
const { interpolate } = await import(resolveHost("cordis-plugin-loader"));
const patch = loadOverlayPatches("dsh", fileURLToPath(new URL("../cordis.patch.yml", import.meta.url)));
const ctxFor = t => { const ctx = new Context(); t.after(() => ctx.fiber.dispose()); return ctx; };

test("all 26 native settings are independently switchable, initially off", t => {
  const ctx = ctxFor(t), config = Config({});
  apply(ctx, config);
  const service = ctx.get("ghostPerformanceFix");
  assert.equal(Object.keys(config).length, 26);
  for (const key of ["configuration", "compactCards", "compactRoutes"]) {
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

test("retained configuration reader stops caching when switched off or unloaded",async t=>{
  const ctx=ctxFor(t),config=Config({configuration:true});apply(ctx,config);
  let reads=0;const editor={configuration:()=>++reads};
  const caller={fiber:{entry:{options:{name:"@deepseek-ai/dsh-settings"}}}};
  const retained=ctx.waterfall("internal/get",caller,"configEditor",new Error(),()=>editor);
  assert.equal(retained.configuration(),retained.configuration());
  updateVolatile(config.configuration,Config({}).configuration);
  assert.notEqual(retained.configuration(),retained.configuration());
  updateVolatile(config.configuration,Config({configuration:true}).configuration);
  const fix=ctx.get("ghostPerformanceFix");await ctx.fiber.dispose();
  assert.equal(fix.enabled("configuration"),false);
  assert.notEqual(retained.configuration(),retained.configuration());
});

test("legacy preferences leave native terminal and gateway overrides intact", async t => {
  const ctx = ctxFor(t);
  const layers = ["base","web-app","timeline","experimental-terminal-bundle"].map(n =>
    loadOverlayPatches("dsh", fileURLToPath(new URL("../cordis.patch.yml", resolveHost("dsh-"+n)))));
  const flatten = items => items.flatMap(item => item.group ? [item,...flatten(item.config)] : [item]);
  const custom = [{id:"typert-gateway",config:{streamOutboxBytes:2097152}},
    {id:"optional-terminal-panel",config:{probeIntervalMs:3500}}];
  const rows = flatten(composeEntries([...layers,custom,patch]));
  const row = id => rows.find(r => r.id===id);
  ctx.provide("loader", {entries: () => rows.map(options => ({options}))});
  const options = row("ghost-performance-fix");
  const terminal = row("optional-terminal-panel"), gateway = row("typert-gateway");
  const { Config: panel } = await import(resolveHost("dsh-terminal-panel"));
  const { default: Gateway } = await import(resolveHost("dsh-api-gateway"));
  const read = () => [panel(interpolate(ctx,terminal.config)).probeIntervalMs,Gateway.Config(interpolate(ctx,gateway.config)).streamOutboxBytes];
  assert.deepEqual(read(),[3500,2097152]);
  options.config = {terminal:true}; assert.deepEqual(read(),[3500,2097152]);
  options.config = {gateway:true}; assert.deepEqual(read(),[3500,2097152]);
  options.disabled = true; assert.deepEqual(read(),[3500,2097152]);
  assert.equal(row("ghost-performance-locale"),undefined);
  assert.equal(row("ghost-performance-inventory"),undefined);
});
