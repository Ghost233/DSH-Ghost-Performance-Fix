import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import BackgroundInventory from "../inventory.js";

const anchor = join(process.env.DSH_INSTALL_DIR, "package.json");
const runtime = createRequire(anchor);
const { Context } = runtime("@deepseek-ai/cordis");
const { remoteMethods } = runtime("@deepseek-ai/dsh-typert-protocol");
const { readPluginMeta, composeEntries, loadOverlayPatches } = runtime("@deepseek-ai/dsh-app-boot");
const { PluginInventoryGateway } = runtime("@deepseek-ai/dsh-host-plugin-inventory");
const baseUrl = pathToFileURL(anchor).href;

test("compose exactly one inventory provider", () => {
  const original = { id: "plugin-inventory", name: "@deepseek-ai/dsh-host-plugin-inventory" };
  const patches = loadOverlayPatches("dsh", join(import.meta.dirname, "../cordis.patch.yml"));
  const rows = composeEntries([[{insert:[original]}], patches]);
  assert.deepEqual(rows.filter(row => !row.disabled && row.id.includes("inventory")).map(row => row.name), ["dsh-ghost-performance-fix/inventory"]);
});

test("real Host projection, metadata, live status, concurrency and cleanup", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const names = ["@deepseek-ai/dsh-host-plugin-inventory", "@deepseek-ai/dsh-app-boot", "missing-ghost-example"];
  const entries = Array.from({ length: 80 }, (_, i) => ({ id: String(i), options: { name: names[i%3] },
    parent: { tree: { ctx: { baseUrl } } }, fiber: { state: 2 } }));
  ctx.provide("loader", { entries: () => entries });
  let reads = 0;
  ctx.provide("pluginPackages", { metaOf(...args) { reads++; return readPluginMeta(...args); } });
  ctx.provide("agentPresets", { compositionInventory: async () => [{ rows: [{ moduleName: names[0], fiberState: 2 }] }] });
  const scope = ctx.extend({ baseUrl });
  const native = new PluginInventoryGateway(scope.isolate("pluginInventory"));
  const service = new BackgroundInventory(scope);
  assert.deepEqual(remoteMethods(service), remoteMethods(native));
  assert.equal(remoteMethods(service)[0].method, "list");
  const start = performance.now();
  const expected = await native.list();
  const sync = performance.now() - start;
  assert.ok(expected.entries[0].meta.title.zh);
  assert.ok(expected.agentPresets[0].rows[0].meta.title.zh);
  assert.deepEqual(await service.list(), expected);
  let active = true;
  ctx.provide("ghostPerformanceFix", { enabled: key => active && key === "inventory" });
  const before = reads;
  let beats = 0;
  const timer = setInterval(() => beats++, 5);
  t.after(() => clearInterval(timer));
  const [result, other] = await Promise.all([scope.get("pluginInventory").list(), service.list()]);
  assert.deepEqual(result, expected);
  assert.deepEqual(other, expected);
  assert.ok(beats > 0);
  entries[0].disabled = true;
  const warmStart = performance.now();
  assert.equal((await service.list()).entries[0].enabled, false);
  assert.equal(reads, before);
  console.log({ sync, warm: performance.now()-warmStart, beats, mainThreadMetaReads: reads-before });
  active = false;
  assert.deepEqual(await service.list(), await native.list());
  active = true;
  const fallbackReads = reads;
  // Force the same failure path used on thread startup or timeout.
  service.reader.read = async () => { throw new Error("worker unavailable"); };
  assert.deepEqual(await service.list(), await native.list());
  assert.ok(reads > fallbackReads);
  await ctx.fiber.dispose();
  assert.equal(service.reader.worker, undefined);
});
