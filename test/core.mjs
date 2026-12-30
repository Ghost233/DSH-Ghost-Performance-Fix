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

test("all 22 native settings are independently switchable, initially off", t => {
  const ctx = ctxFor(t), config = Config({});
  apply(ctx, config);
  const service = ctx.get("ghostPerformanceFix");
  assert.equal(Object.keys(config).length, 22);
  for (const key of ["toolSdk", "compactCards", "compactRoutes"]) {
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
