import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveHost } from "../runtime.js";
import { setupToolSdk } from "../tool-sdk.js";

const { PtcToolRegistry } = await import(resolveHost("dsh-tool-registry-ptc"));
const { defineTool } = await import(resolveHost("dsh-tools"));
const STEP = { agent: { id: "sample-agent" } };

function runtime(overrides = {}) {
  return { language: "typescript", programFormat: "function-body", sandboxMode: undefined, ...overrides };
}

function definition(name = "sample", description = "sample tool", parameters = { type: "object", properties: { value: { type: "string" } } }) {
  return { name, description, parameters, output: { schema: { type: "string" }, render: () => [] } };
}

function registry(definitions, rt, useOptions = true) {
  if (rt === undefined && useOptions) rt = runtime();
  return {
    options: useOptions ? { runtime: rt } : {},
    ctx: { get: name => name === "ptcRuntime" ? rt : undefined },
    bindings: () => definitions,
  };
}

function install(enabled, options) {
  const actual = PtcToolRegistry.prototype.renderSdk;
  let calls = 0;
  PtcToolRegistry.prototype.renderSdk = function (toolStep) {
    calls++;
    return actual.call(this, toolStep);
  };
  const stop = setupToolSdk(enabled, options);
  return {
    calls: () => calls,
    stop() {
      stop();
      PtcToolRegistry.prototype.renderSdk = actual;
    },
  };
}

function render(target, step = STEP) {
  return PtcToolRegistry.prototype.renderSdk.call(target, step);
}

test("identical TypeScript SDK inputs reuse one render and changes regenerate", () => {
  const spy = install(key => key === "toolSdk");
  try {
    const definitions = [definition()];
    const firstRegistry = registry(definitions);
    const first = render(firstRegistry);
    assert.equal(spy.calls(), 1);
    assert.equal(render(firstRegistry), first);
    assert.equal(spy.calls(), 1);
    definitions[0].description = "updated capability";
    const second = render(firstRegistry);
    assert.equal(spy.calls(), 2);
    assert.notEqual(second, first);
    assert.match(second, /updated capability/);
    definitions[0].parameters.properties.value.description = "explicit field";
    const third = render(firstRegistry);
    assert.equal(spy.calls(), 3);
    assert.notEqual(third, second);
    const ctxRegistry = registry([definition("ctxTool")], runtime(), false);
    const ctxFirst = render(ctxRegistry);
    assert.equal(render(ctxRegistry), ctxFirst);
    assert.equal(spy.calls(), 4);
  } finally { spy.stop(); }
});

test("invalid or non-JSON schema mutations never reuse an earlier valid signature", () => {
  const spy = install(key => key === "toolSdk");
  try {
    const definitions = [definition("sample", "desc", { type: "object", properties: { value: { type: "string", description: "fine" } } })];
    const target = registry(definitions);
    const valid = render(target);
    assert.equal(spy.calls(), 1);
    assert.match(valid, /value\?: string/);
    let calls = 1;
    for (const invalid of [undefined, () => "ignored", Symbol("hidden"), 1n, NaN]) {
      definitions[0].parameters.properties.value.description = invalid;
      const result = render(target);
      assert.equal(spy.calls(), ++calls);
      assert.notEqual(result, valid);
      assert.match(result, /args: unknown/);
      assert.ok(!result.includes("value?: string"));
    }
    definitions[0].parameters.properties.value.description = "fine";
    assert.match(render(target), /value\?: string/);
  } finally { spy.stop(); }
});

test("missing and non-TypeScript runtimes stay on the original path", () => {
  const spy = install(key => key === "toolSdk");
  try {
    const python = registry([definition()], runtime({ language: "python" }), false);
    assert.throws(() => render(python), /unsupported PTC runtime language/);
    assert.equal(spy.calls(), 1);
    assert.throws(() => render(python), /unsupported PTC runtime language/);
    assert.equal(spy.calls(), 2);
    const missing = registry([definition()], undefined, false);
    assert.throws(() => render(missing), /requires a PTC runtime/);
    assert.equal(spy.calls(), 3);
    const fixed = registry([definition()], runtime({ language: "python" }), true);
    render(fixed); render(fixed);
    assert.equal(spy.calls(), 5);
  } finally { spy.stop(); }
});

test("SDK caches are isolated per registry, bounded and restored on unload", () => {
  const spy = install(key => key === "toolSdk", { limit: 2 });
  try {
    const definitions = [definition()];
    const first = registry(definitions), second = registry(definitions);
    const text = render(first);
    render(first);
    assert.equal(spy.calls(), 1);
    assert.equal(render(second), text);
    render(second);
    assert.equal(spy.calls(), 2);
    const mutable = definition("mutable");
    const bounded = registry([mutable]);
    render(bounded);
    mutable.description = "second"; render(bounded);
    mutable.description = "third"; render(bounded);
    mutable.description = "sample tool"; render(bounded);
    assert.equal(spy.calls(), 6);
  } finally { spy.stop(); }
  assert.equal(PtcToolRegistry.prototype.renderSdk.name, "renderSdk");
});

test("tool argument validation remains active with SDK reuse enabled", async () => {
  const spy = install(key => key === "toolSdk");
  try {
    const target = registry([definition()]);
    render(target); render(target);
    assert.equal(spy.calls(), 1);
    let runs = 0;
    const tool = defineTool({ name: "sample", description: "sample",
      parameters: { value: { type: "number" } },
      output: { schema: { type: "number" }, render: () => [] },
      async execute(args) { runs++; return args.value; } });
    await assert.rejects(() => tool.execute({ value: "bad" }, {}), error => error.name === "ToolArgsError");
    assert.equal(runs, 0);
    assert.equal(await tool.execute({ value: 7 }, {}), 7);
    assert.equal(runs, 1);
  } finally { spy.stop(); }
});
test("cache compares ordered fields without string encoding and tracks the installed method", () => {
  const target = registry([definition()]);
  const stop = setupToolSdk(() => true);
  try {
    const expected = render(target);
    const stringify = JSON.stringify; let calls = 0;
    try {
      JSON.stringify = (...args) => { calls++; return stringify(...args); };
      assert.equal(render(target), expected);
    } finally { JSON.stringify = stringify; }
    assert.equal(calls, 0); assert.equal(stop.active(), true);
    const d = target.bindings()[0]; d.parameters.properties.value.enum = ["a,b", "c"];
    const prev = render(target); d.parameters.properties.value.enum = ["a", "b,c"];
    assert.notEqual(render(target), prev);
  } finally { stop(); }
  assert.equal(stop.active(), false);
});
test("SDK status counts reuse, ordered schema misses and safe fallback", () => {
  const stop=setupToolSdk(()=>true); const defs=[definition()]; const reg=registry(defs);
  try {
    const text=render(reg);assert.equal(render(reg),text);
    defs[0].parameters={properties:{value:{type:"string"}},type:"object"};render(reg);
    defs[0].parameters.properties.value.description=undefined;render(reg);
    assert.deepEqual(stop.stats(),{hits:1,misses:2,bypass:1});
  } finally {stop();}
});
