import { statSync } from "node:fs";
import { join } from "node:path";
import { resolveHost } from "./runtime.js";

const { readProfileManifest, resolveBundleDir, bundlePatchPaths, PROFILE_COMPATIBILITY_FILENAME, PROFILE_PATCH_FILENAME } =
  await import(resolveHost("dsh-app-boot"));

// Retain only routing inputs. Unsupported shapes or credential-bearing URLs
// fall back to the original detached rows for this call, without caching.
function scalar(v) {
  if (v != null && typeof v !== "string") throw new TypeError("dynamic route");
  return v;
}
function address(v) {
  if (!scalar(v)) return v;
  const url = new URL(v);
  if (url.username || url.password || url.search || url.hash || !["https:", "http:"].includes(url.protocol))
    throw new TypeError("private route");
  return v;
}
function pickRecords(value, pick) {
  if (value == null) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(pick));
  if (typeof value !== "object") throw new TypeError("unsupported registry");
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([id, row]) => [id, pick(row)])));
}
function adapter(row) {
  if (row == null) return row;
  const value = row.adapter;
  const api = typeof value === "object" && value !== null
    ? Object.freeze({ id: scalar(value.id) }) : scalar(value);
  return Object.freeze({ id: scalar(row.id), api: scalar(row.api), apiType: scalar(row.apiType), adapter: api });
}
function provider(row) {
  if (row == null) return row;
  return Object.freeze({ ...adapter(row), provider: scalar(row.provider), name: scalar(row.name),
    baseURL: address(row.baseURL), defaultBaseURL: address(row.defaultBaseURL), models: pickRecords(row.models, adapter) });
}
function project(value, depth = 0) {
  if (value == null || typeof value !== "object") return undefined;
  if (depth > 24) throw new TypeError("nested route");
  if (Array.isArray(value)) return Object.freeze(value.map(v => project(v, depth + 1)));
  return Object.freeze({ baseURL: address(value.baseURL), providers: pickRecords(value.providers, provider),
    config: project(value.config, depth + 1), plugins: Array.isArray(value.plugins) ? project(value.plugins, depth + 1) : undefined });
}

function dependencies({ dir, home, installAnchor }) {
  const paths = new Set([join(dir, "package.json"), join(dir, PROFILE_PATCH_FILENAME),
    join(home, PROFILE_PATCH_FILENAME), join(dir, PROFILE_COMPATIBILITY_FILENAME)]);
  const bundles = readProfileManifest("dsh", dir).dsh?.profile?.bundles ?? [];
  for (const name of bundles) {
    const root = resolveBundleDir("dsh", name, installAnchor, dir);
    paths.add(join(root, "package.json"));
    const declaration = readProfileManifest("dsh", root).dsh.bundle;
    for (const path of bundlePatchPaths(root, declaration)) paths.add(path);
  }
  return [...paths];
}
function stamp(path) {
  const s = statSync(path, { bigint: true, throwIfNoEntry: false });
  return s && `${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}:${s.mtimeNs}`;
}

export function providerReader(ctx) {
  let cached;
  const invalidate = () => { cached = undefined; };
  for (const event of ["app-boot/config-reload", "loader/volatile-update", "internal/plugin"])
    ctx.on(event, invalidate, { global: true });
  return function readProviderLayers(editor) {
    const profile = ctx.get("profileContext");
    const raw = () => editor.configuration().map(row => ({
      settingsNs: row.entry?.options?.id, override: row.override, inherited: row.inherited,
    }));
    if (!profile?.dir || !profile.home || !profile.installAnchor || typeof editor.entries !== "function") return raw();
    let paths, stamps, ids;
    try {
      ids = JSON.stringify(editor.entries().map(e => [e.options.id, e.options.name]));
      if (cached && cached.ids === ids && cached.profile === profile &&
          cached.paths.every((p, i) => stamp(p) === cached.stamps[i])) return cached.layers;
      invalidate();
      paths = dependencies(profile);
      stamps = paths.map(stamp);
    } catch { invalidate(); return raw(); }
    const rows = raw();
    try {
      const layers = Object.freeze(rows.map(row => Object.freeze({ settingsNs: row.settingsNs,
        override: project(row.override), inherited: project(row.inherited) })));
      if (paths.every((p, i) => stamp(p) === stamps[i])) cached = { paths, stamps, ids, profile, layers };
      return layers;
    } catch { return rows; }
  };
}
