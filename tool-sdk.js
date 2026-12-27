import { resolveHost } from "./runtime.js";

const { PtcToolRegistry } = await import(resolveHost("dsh-tool-registry-ptc"));
const ARRAY = Symbol(), OBJECT = Symbol(), END = Symbol();

// Compare a typed sequence against the last successful render. Never build a
// serialized key on hits. Strings are immutable and compared without escaping.
function signature(registry, step, previous) {
  const runtime = registry.options?.runtime ?? registry.ctx?.get?.("ptcRuntime");
  if (runtime?.language !== "typescript") return;
  const seen = new Set();
  let next, index = 0;
  function emit(token) {
    if (!next && (!previous || !Object.is(previous[index], token))) {
      next = previous ? previous.slice(0, index) : [];
    }
    if (next) next.push(token);
    index++;
  }
  function visit(value) {
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return emit(value);
    if (typeof value !== "object" || seen.has(value)) throw new TypeError("invalid schema");
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError("exotic schema");
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) throw new TypeError("invalid array");
    seen.add(value);
    emit(array ? ARRAY : OBJECT);
    for (let i = 0; i < (array ? value.length : keys.length); i++) {
      const key = keys[i];
      if (typeof key !== "string" || (array && key !== String(i))) throw new TypeError("invalid key");
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc?.enumerable || !("value" in desc)) throw new TypeError("non-data property");
      if (!array) emit(key);
      visit(desc.value);
    }
    emit(END);
    seen.delete(value);
  }
  const bindings = registry.bindings(step.agent, step);
  const format = runtime.programFormat;
  visit(format === undefined ? "function-body" : format);
  emit(runtime.sandboxMode !== undefined);
  for (const def of bindings) {
    visit(readData(def, "name"));
    visit(readData(def, "description"));
    visit(readData(def, "parameters"));
    emit(readData(def, "deferLoading") === true);
    visit(readData(readData(def, "output"), "schema"));
  }
  emit(END);
  return next ?? previous;
}

function readData(object, key) {
  if (!Object.hasOwn(object, key)) {
    if (key in object) throw new TypeError("inherited property");
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !("value" in descriptor)) throw new TypeError("accessor property");
  return descriptor.value;
}

export function setupToolSdk(enabled, options = {}) {
  const target = options.target ?? PtcToolRegistry.prototype;
  const original = target.renderSdk;
  let caches = new WeakMap(), disposed = false, hits = 0, misses = 0, bypass = 0;
  function renderSdk(step) {
    if (disposed || !enabled("toolSdk")) return original.call(this, step);
    const prior = caches.get(this);
    let tokens;
    try { tokens = signature(this, step, prior?.tokens); } catch { /* native validation below */ }
    if (!tokens) { bypass++; return original.call(this, step); }
    if (tokens === prior?.tokens) { hits++; return prior.text; }
    misses++;
    const text = original.call(this, step);
    caches.set(this, { tokens, text });
    return text;
  }
  target.renderSdk = renderSdk;
  function stop() {
    disposed = true;
    if (target.renderSdk === renderSdk) target.renderSdk = original;
    caches = new WeakMap();
  }
  stop.active = () => !disposed && target.renderSdk === renderSdk;
  stop.stats = () => ({ hits, misses, bypass });
  return stop;
}
