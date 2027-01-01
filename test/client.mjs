import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { registerStatus, readStatus, verifiedVersions } from "../status.js";
import { Config, apply } from "../index.js";
import { Context, resolveHost, hostVersion } from "../runtime.js";
const { updateVolatile } = await import(resolveHost("cosmokit"));

test("late web server registration is removed on unload", async () => {
  const ctx = new Context();
  let path;
  apply(ctx, Config({}));
  ctx.provide("webServer", { register(route) { path = route.path; return () => { path = undefined; }; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(path, "/api/ghost-performance-fix/status");
  await ctx.fiber.dispose();
  assert.equal(path, undefined);
});

// Use the Station model with a synchronous snapshot store and isolated user layer.
const source = readFileSync(join(process.env.DSH_INSTALL_DIR, "../dsh-client-ui-primitives/src/client/settings-form/form-model.ts"), "utf8");
const code = stripTypeScriptTypes(source.replace(/^import .*dsh-client-store.*$/m,
  "const createSnapshotStore = value => ({ getSnapshot: () => value, set: next => { value = next } });"), { mode: "transform" });
const { SettingsFormModel } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const client = readFileSync(new URL("../" + pkg.exports["./client"], import.meta.url), "utf8");
const keys = Object.keys(Config({}));

function mount(scope, status, locale = "zh", manager) {
  let page, props, labels;
  const hooks = []; let slot;
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) { const i=slot++; if (!(i in hooks)) hooks[i]=i===0 ? status : initial; return [hooks[i], value=>{hooks[i]=value}]; },
    useEffect(fn) { const i=slot++; if (manager && !hooks[i]) { hooks[i]=true; fn(); } } };
  const primitives = { SettingsFormModel, SettingsForm: "form", Switch: "switch" };
  const ctx = { remote: {pluginManager:manager}, effect: fn => fn(), locale: { register: (_, data) => { labels = data[locale]; } },
    configForms: { get: ns => { assert.equal(ns, "ghost-performance-fix"); return scope; }, whileServed: (_, fn) => fn() },
    slots: { inject: (_, fn) => fn(), register(entry, Page) {
      assert.equal(entry.name, "plugins.bundle.config"); assert.equal(entry.key, pkg.name);
      const actions = entry.inject();
      props = { ...actions, t: k => labels[k], usePerformanceFix: fn => fn(actions.hooks.performanceFix.getSnapshot()) };
      page = () => {slot=0;return Page(props)};
    } } };
  runInNewContext(client, { AbortController, fetch:async()=>({ok:true,json:async()=>status}), window: { __ModuleLoader__: { load({ id, factory }) {
    assert.equal(id, pkg.name); factory(key => key === "react" ? react : primitives).apply(ctx);
  } } } });
  return () => {
    const form = page();
    const walk = n => n == null ? [] : [n, ...(n.children ?? []).flatMap(walk)];
    const nodes = walk(form);
    return { ...form.props, nodes, switches: nodes.filter(n => n.type === "switch").map(n => n.props),
      click: label => nodes.find(n => n.type === "button" && n.children[0] === label).props.onClick(),
      text: nodes.filter(n => typeof n === "string").join(" ") };
  };
}


test("package descriptions point to the independent full-text switch", () => {
  for (const [locale, current, retired] of [
    ["zh", /停用会话全文搜索/, /局部索引|活跃索引复用|分批搜索/],
    ["en", /disable session full-text search/i, /targeted search|live index reuse|cooperative indexing/i],
  ]) {
    const file = new URL(`../locale/${locale}.json`, import.meta.url);
    const {meta} = JSON.parse(readFileSync(file, "utf8"));
    assert.match(meta.description, current);
    assert.doesNotMatch(meta.description, retired);
  }
});

test("search provider writes immediately and preserves unrelated drafts", async () => {
  const calls = []; let writable = true, outcome = "applied";
  const scope = { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", writable, revision: 1, user: {}, base: {}, value: {} }) };
  const provider = { entryId: "include:session-search-sqlite", patchId: "session-search-sqlite", moduleName: "@deepseek-ai/dsh-session-search-sqlite", enabled: true, fiberPhase: "active" };
  const manager = { listPlugins: async () => ({ok:true, value:[{...provider}]}),
    async setPluginEnabled(id, enabled) {
      calls.push([id,enabled]);
      if (outcome === "applied") Object.assign(provider,{enabled, fiberPhase: enabled ? "active" : null});
      return {ok:true,value:{application:outcome}};
    } };
  const view = mount(scope, {}, "zh", manager);
  view(); await new Promise(r=>setImmediate(r));
  const toggle = () => view().switches.find(x=>x.label === "停用会话全文搜索");
  assert.equal(toggle().checked,false);
  view().switches[0].onChange(true);
  await toggle().onChange(true);
  assert.equal(toggle().checked,true); assert.equal(view().state.dirty,true);
  assert.equal(view().switches.length, keys.length + 1);
  assert.ok(view().switches.every(control => !control.disabled));
  view().click("恢复默认"); assert.equal(toggle().checked,true);
  outcome = "failed"; await toggle().onChange(false);
  assert.equal(toggle().checked,true); assert.match(view().text,/切换失败/);
  outcome = "restart-required"; await toggle().onChange(false); assert.match(view().text,/等待重启/);
  outcome = "applied"; await toggle().onChange(false); assert.equal(toggle().checked,false);
  assert.deepEqual(calls, [false,true,true,true].map(value=>[provider.entryId,value]));
  writable=false; const locked=mount(scope,{},"zh",manager);locked();await new Promise(r=>setImmediate(r));
  assert.equal(locked().switches.find(x=>x.label === "停用会话全文搜索").disabled,true);
  provider.moduleName="other";writable=true;const other=mount(scope,{},"zh",manager);other();await new Promise(r=>setImmediate(r));
  assert.equal(other().switches.length,keys.length);
});

test("all switches describe risk and impact before enabling, in both locales", () => {
  const base = Object.fromEntries(keys.map(k => [k, false]));
  const scope = { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", writable: true, revision: 1, user: {}, base, value: base }) };
  for (const locale of ["zh", "en"]) {
    const { nodes, switches } = mount(scope, null, locale)();
    const ids = nodes.filter(n => n.props?.id).map(n => n.props.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(switches.length, keys.length);
    for (const [i, control] of switches.entries()) {
      const [badge, description] = control.describedBy.split(" ");
      const tag = nodes.find(n => n.props?.id === badge);
      const info = nodes.find(n => n.props?.id === description).children[0].children[0];
      assert.equal(description, "ghost-performance-fix" + keys[i]);
      assert.ok(control.label && info.length > 20);
      const label = locale === "zh" ? "无需重启" : "No restart";
      assert.equal(tag.children[0], label);
      const medium = ["forkGuard", "forkStream", "statParallel", "listParallel", "memoryBudget", "memoryCopy", "memoryQueue", "memoryCache", "memoryPressure", "toolSdk", "historyGuard", "compactRoutes"].includes(keys[i]);
      const index = medium ? 1 : 0;
      const risk = (locale === "zh" ? ["低风险", "中风险", "高风险"] : ["Low risk", "Medium risk", "High risk"])[index];
      assert.equal(tag.props.style.background, ["#daf6ed", "#fff0cb", "#ffe3e8"][index]);
      assert.ok(tag.props["aria-label"].includes(risk) && tag.props.title.includes(label));
    }
  }
});

test("bundle page saves each boolean, reloads, discards, reports conflicts and clears overrides", async () => {
  assert.equal(pkg.dsh.client.platform, "web");
  const base = Object.fromEntries(keys.map(k => [k, false]));
  const user = {}; let revision = 1;
  const scope = { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", writable: true, revision, user, base, value: { ...base, ...user } }),
    async mutate(ops, expected) {
      if (expected !== revision) return false;
      for (const { op, path: [key], value } of ops) {
        if (op === "set") user[key] = value; else delete user[key];
      }
      revision++; return true;
    } };
  const targets = [
    { id: "dsh", name: "DeepSeek Harness", actualVersion: hostVersion, verifiedVersion: verifiedVersions.dsh },
    { id: "liveCompact", name: "Live Compact SQLite", actualVersion: null, verifiedVersion: verifiedVersions.liveCompact, running: false },
  ];
  const view = () => mount(scope, { version: hostVersion, flags: base, compactRunning: false, targets });
  const save = async page => { page().onSave(); await new Promise(resolve => setImmediate(resolve)); };
  const first = view();
  assert.match(first().text, /DeepSeek Harness/);
  assert.match(first().text, /会话与历史传输/);
  assert.doesNotMatch(first().text, /会话搜索/);
  assert.match(first().text, /Live Compact SQLite/);
  assert.ok(first().text.includes(`实际版本 ${hostVersion} · 验证版本 ${verifiedVersions.dsh}`));
  for (const locale of ["zh", "en"]) {
    const page = mount(scope, { memory: {reused: 1, queued: 0, evicted: 0, heapMiB: 120, limitMiB: 500, calls: 2, maxMs: 34, maxWaitMs: 21, maxRunMs: 13, cached: 2, errors: 1, maxEvents: 3, maxHeapDeltaMiB: 19}, flags: base, targets }, locale)();
    assert.ok(page.text.includes("120 / 500 MiB") && page.text.includes("34 ms") && page.text.includes("21 ms") && page.text.includes("19 MiB") && !page.text.includes("undefined"));
    assert.ok(page.switches.every(control => !control.disabled));
  }
  assert.ok(first().text.includes(`实际版本 未运行 · 验证版本 ${verifiedVersions.liveCompact}`));
  for (const [i, key] of keys.entries()) {
    const page = view(); assert.equal(page().switches.length, keys.length);
    page().switches[i].onChange(true); assert.equal(page().state.dirty, true);
    page().click("放弃修改"); assert.equal(page().state.dirty, false);
    page().switches[i].onChange(true); await save(page); assert.deepEqual(user, { [key]: true });
    const reopened = view(); assert.equal(reopened().switches[i].checked, true);
    assert.match(reopened().text, /Live Compact 未运行/);
    reopened().switches[i].onChange(false); revision++; await save(reopened);
    assert.equal(reopened().state.failed, true); assert.equal(user[key], true);
    reopened().click("放弃修改"); reopened().click("恢复默认"); await save(reopened); assert.deepEqual(user, {});
  }
});

test("owner-only status omits removed thresholds without exposing unrelated configuration", () => {
  let route;
  const entries = () => [{ options: { id: "typert-gateway" }, fiber: { uid: 1, effectiveConfig: { streamOutboxBytes: 262144, private: 123 } } }];
  registerStatus({ webServer: { register: r => { route = r; } }, get: () => ({ entries }) }, () => true);
  const res = { setHeader() {}, end(text) { this.data = JSON.parse(text); } };
  const call = (method, kind) => route.handler({ method }, res, { principal: { kind } });
  call("GET", "guest"); assert.equal(res.statusCode, 403); assert.deepEqual(res.data, {});
  call("POST", "owner"); assert.equal(res.statusCode, 405);
  call("GET", "owner"); assert.ok(!("gateway" in res.data.flags || "terminal" in res.data.flags));
  for (const key of ["configuration", "searchLocal", "searchReuse", "searchYield"]) assert.ok(!(key in res.data.flags));
  assert.equal(res.data.flags.toolSdk, null); assert.equal(res.data.flags.streamYield, null);
  assert.equal(res.data.flags.compactCards, null); assert.equal(res.data.flags.compactStorage, null);
  assert.ok(!JSON.stringify(res.data).includes("private"));
});

test("compact status follows independent consumer reads and resets on replacement", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const entry = { options: { id: "compaction-spine", name: "dsh-live-compact" }, fiber: { uid: 1 } };
  ctx.provide("loader", { entries: () => [entry] });
  let route;
  ctx.provide("webServer", { register(r) { route = r; return () => {}; } });
  const config = Config({ compactCards: true, compactStorage: true });
  apply(ctx, config);
  await new Promise(resolve => setImmediate(resolve));
  const fix = ctx.get("ghostPerformanceFix");
  function status() {
    const res = { setHeader() {}, end(s) { this.value = JSON.parse(s); } };
    route.handler({ method: "GET" }, res, { principal: { kind: "owner" } });
    return res.value;
  }
  assert.equal(status().flags.compactCards, null);
  assert.equal(status().flags.compactCards, null);
  assert.equal(fix.enabled("compactRoutes"), false);
  assert.equal(status().flags.compactRoutes, false);
  assert.equal(status().flags.compactCards, null);
  assert.equal(status().flags.compactStorage, null);
  assert.equal(fix.enabled("compactStorage"), true);
  assert.equal(status().flags.compactStorage, true);
  assert.equal(status().flags.compactCards, null);
  updateVolatile(config.compactStorage, Config({}).compactStorage);
  assert.equal(status().flags.compactStorage, null);
  assert.equal(fix.enabled("compactCards"), true);
  assert.equal(status().flags.compactCards, true);
  updateVolatile(config.compactCards, Config({}).compactCards);
  assert.equal(status().flags.compactCards, null);
  ctx.emit("internal/plugin", { entry });
  assert.equal(status().flags.compactRoutes, null);
  // Pending and failed fibers can still have an id. Only active services count.
  entry.fiber.isReady = false;
  assert.equal(status().compactRunning, false);
  assert.equal(status().compactVersion, null);
  entry.fiber.isReady = true;
  assert.equal(status().compactRunning, true);
  // The loader may disable a child through its parent even without a local override.
  entry.disabled = true;
  assert.equal(status().compactRunning, false);
});

test("status groups targets with actual and verified versions without gating switches", () => {
  const calls = [];
  const packages = { packageOf(name, source) { calls.push([name, source]); return { version: "10.99.0-test" }; } };
  const entries = [
    { options: { id: "tool-registry-ptc" }, fiber: { uid: 1 } },
    { options: { id: "llm" }, fiber: { uid: 2 } },
    { options: { id: "compaction-spine", name: "dsh-live-compact" },
      parent: { tree: { ctx: { baseUrl: "file:///profile/package.json" } } }, fiber: { uid: 3 } },
  ];
  const ctx = { get: name => name === "loader" ? { entries: () => entries } : name === "pluginPackages" ? packages : undefined };
  const enabled = key => key === "toolSdk";
  const status = readStatus(ctx, enabled);
  const dsh = status.targets.find(target => target.id === "dsh");
  const compact = status.targets.find(target => target.id === "liveCompact");
  assert.equal(status.version, hostVersion);
  assert.equal(status.compactRunning, true);
  assert.equal(status.compactVersion, "10.99.0-test");
  assert.equal(dsh.actualVersion, hostVersion);
  assert.equal(dsh.verifiedVersion, verifiedVersions.dsh);
  assert.deepEqual(pkg.engines.dsh.split(" || "), ["0.4.0-alpha.1", "0.4.0-rc.1", "0.4.0-rc.2", "0.4.1-alpha.1", "0.4.1-alpha.2"]);
  assert.equal(dsh.verifiedVersion, "0.4.1-alpha.2");
  assert.ok(dsh.keys.includes("toolSdk") && dsh.keys.includes("streamYield"));
  assert.equal(compact.actualVersion, "10.99.0-test");
  assert.equal(compact.verifiedVersion, "10.5.0");
  assert.equal(compact.running, true);
  assert.deepEqual(compact.keys, ["compactCards", "compactRoutes", "compactStorage"]);
  assert.deepEqual(calls, [["dsh-live-compact", "file:///profile/package.json"]]);
  assert.equal(status.flags.toolSdk, true);
  assert.equal(status.flags.streamYield, false);
  assert.equal(status.flags.compactCards, null);
  // Actual/verified versions never enable or replace a requested switch.
  assert.equal(readStatus(ctx, () => false).flags.toolSdk, false);
});
