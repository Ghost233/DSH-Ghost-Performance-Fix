import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { registerStatus } from "../status.js";
import { Config, apply } from "../index.js";
import { Context, resolveHost } from "../runtime.js";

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

function mount(scope, status) {
  let page, props, labels;
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [status], useEffect() {} };
  const primitives = { SettingsFormModel, SettingsForm: "form", Switch: "switch" };
  const ctx = { effect: fn => fn(), locale: { register: (_, data) => { labels = data.zh; } },
    configForms: { get: ns => { assert.equal(ns, "ghost-performance-fix"); return scope; }, whileServed: (_, fn) => fn() },
    slots: { inject: (_, fn) => fn(), register(entry, Page) {
      assert.equal(entry.name, "plugins.bundle.config"); assert.equal(entry.key, pkg.name);
      const actions = entry.inject();
      props = { ...actions, t: k => labels[k], usePerformanceFix: fn => fn(actions.hooks.performanceFix.getSnapshot()) };
      page = () => Page(props);
    } } };
  runInNewContext(client, { window: { __ModuleLoader__: { load({ id, factory }) {
    assert.equal(id, pkg.name); factory(key => key === "react" ? react : primitives).apply(ctx);
  } } } });
  return () => {
    const form = page();
    const walk = n => [n, ...(n.children ?? []).flatMap(walk)];
    const nodes = walk(form);
    return { ...form.props, switches: nodes.filter(n => n.type === "switch").map(n => n.props),
      click: label => nodes.find(n => n.type === "button" && n.children[0] === label).props.onClick(),
      text: nodes.filter(n => typeof n === "string").join(" ") };
  };
}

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
  const view = () => mount(scope, { version: pkg.engines.dsh, flags: base, compactRunning: false });
  const save = async page => { page().onSave(); await new Promise(resolve => setImmediate(resolve)); };
  for (const [i, key] of keys.entries()) {
    const page = view(); assert.equal(page().switches.length, 7);
    page().switches[i].onChange(true); assert.equal(page().state.dirty, true);
    page().click("放弃修改"); assert.equal(page().state.dirty, false);
    page().switches[i].onChange(true); await save(page); assert.deepEqual(user, { [key]: true });
    const reopened = view(); assert.equal(reopened().switches[i].checked, true);
    if (["terminal", "gateway"].includes(key)) assert.match(reopened().text, /等待重启/);
    assert.match(reopened().text, /Live Compact 未运行/);
    reopened().switches[i].onChange(false); revision++; await save(reopened);
    assert.equal(reopened().state.failed, true); assert.equal(user[key], true);
    reopened().click("放弃修改"); reopened().click("恢复默认"); await save(reopened); assert.deepEqual(user, {});
  }
});

test("owner-only status reads effective thresholds without exposing unrelated configuration", () => {
  let route;
  const entries = () => [{ options: { id: "typert-gateway" }, fiber: { uid: 1, effectiveConfig: { streamOutboxBytes: 262144, private: 123 } } }];
  registerStatus({ webServer: { register: r => { route = r; } }, get: () => ({ entries }) }, () => true);
  const res = { setHeader() {}, end(text) { this.data = JSON.parse(text); } };
  const call = (method, kind) => route.handler({ method }, res, { principal: { kind } });
  call("GET", "guest"); assert.equal(res.statusCode, 403); assert.deepEqual(res.data, {});
  call("POST", "owner"); assert.equal(res.statusCode, 405);
  call("GET", "owner"); assert.equal(res.data.flags.gateway, true); assert.equal(res.data.flags.terminal, null);
  assert.equal(res.data.flags.compactCards, null); assert.ok(!JSON.stringify(res.data).includes("private"));
});

test("compact status follows independent consumer reads and resets on replacement", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const entry = { options: { id: "compaction-spine", name: "dsh-live-compact" }, fiber: { uid: 1 } };
  ctx.provide("loader", { entries: () => [entry] });
  let route;
  ctx.provide("webServer", { register(r) { route = r; return () => {}; } });
  const config = Config({ compactCards: true });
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
  assert.equal(fix.enabled("compactCards"), true);
  assert.equal(status().flags.compactCards, true);
  const { updateVolatile } = await import(resolveHost("cosmokit"));
  updateVolatile(config.compactCards, Config({}).compactCards);
  assert.equal(status().flags.compactCards, null);
  ctx.emit("internal/plugin", { entry });
  assert.equal(status().flags.compactRoutes, null);
  // The loader may disable a child through its parent even without a local override.
  entry.disabled = true;
  assert.equal(status().compactRunning, false);
});
