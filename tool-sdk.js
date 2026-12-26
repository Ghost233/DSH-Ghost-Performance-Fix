import { resolveHost } from "./runtime.js";

const { PtcToolRegistry } = await import(resolveHost("dsh-tool-registry-ptc"));
const DEFAULT_LIMIT = 32;

// Strictly encode lossless JSON values with explicit type tags. Returning no
// key (instead of a lossy JSON.stringify) keeps undefined, functions, symbols,
// accessors, cycles and exotic objects on the original validation/render path.
function encode(value, seen) {
  if (value === null) return "null";
  const type = typeof value;
  if (type === "string") return "s" + JSON.stringify(value);
  if (type === "boolean") return value ? "b1" : "b0";
  if (type === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non-finite number");
    return "n" + (Object.is(value, -0) ? "-0" : String(value));
  }
  if (type !== "object") throw new TypeError("non-JSON value");
  if (seen.has(value)) throw new TypeError("circular value");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError("non-plain array");
      }
      let encoded = "[";
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new TypeError("non-data array entry");
        encoded += encode(descriptor.value, seen) + ",";
      }
      return encoded + "]";
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("exotic object");
    let encoded = "{";
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") throw new TypeError("symbol key");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new TypeError("non-data property");
      encoded += JSON.stringify(key) + ":" + encode(descriptor.value, seen) + ",";
    }
    return encoded + "}";
  } finally {
    seen.delete(value);
  }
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

// Fingerprint everything renderSdk reads. The runtime language check mirrors
// requireRuntimeLanguage: unknown or non-TypeScript runtimes fall back to the
// original method so it retains its exact error/behavior. Any schema,
// description, binding or runtime change misses the cache, so the unchanged
// host path validates and renders the current tool set again.
function sdkKey(registry, toolStep) {
  const runtime = registry.options?.runtime ?? registry.ctx?.get?.("ptcRuntime");
  if (!runtime || runtime.language !== "typescript") return undefined;
  const bindings = registry.bindings(toolStep.agent, toolStep);
  // Runtime providers expose these as prototype getters; snapshot their
  // current values once, exactly as renderSdk will read them for this call.
  const format = runtime.programFormat;
  const sandboxMode = runtime.sandboxMode;
  const definitions = bindings.map(definition => {
    if (!definition || typeof definition !== "object") throw new TypeError("invalid tool definition");
    const output = readData(definition, "output");
    if (!output || typeof output !== "object") throw new TypeError("missing output declaration");
    return [
      readData(definition, "name"),
      readData(definition, "description"),
      readData(definition, "parameters"),
      readData(definition, "deferLoading") === true,
      readData(output, "schema"),
    ];
  });
  return encode([format === undefined ? "function-body" : format, sandboxMode !== undefined, definitions], new Set());
}

// Reuse only successful SDK renders for byte-identical current inputs. Each
// registry instance owns a bounded LRU cache; unloading restores the original
// method and drops all per-registry caches. Tool argument validation is
// untouched, and invalid inputs are never fingerprinted into a cache hit.
export function setupToolSdk(enabled, options = {}) {
  const target = options.target ?? PtcToolRegistry.prototype;
  const limit = options.limit ?? DEFAULT_LIMIT;
  const original = target.renderSdk;
  let caches = new WeakMap();

  function renderSdk(toolStep) {
    if (!enabled("toolSdk")) return original.call(this, toolStep);
    let key;
    try { key = sdkKey(this, toolStep); }
    catch { return original.call(this, toolStep); }
    if (key === undefined) return original.call(this, toolStep);
    let cache = caches.get(this);
    if (!cache) caches.set(this, cache = new Map());
    if (cache.has(key)) {
      const text = cache.get(key);
      cache.delete(key);
      cache.set(key, text);
      return text;
    }
    const text = original.call(this, toolStep);
    cache.set(key, text);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
    return text;
  }

  target.renderSdk = renderSdk;
  return () => {
    if (target.renderSdk === renderSdk) target.renderSdk = original;
    caches = new WeakMap();
  };
}
