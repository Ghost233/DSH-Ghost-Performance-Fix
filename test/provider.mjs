import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerReader } from "../provider.js";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "fix-provider-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, "desktop"), bundle = join(dir, "node_modules", "test-plugin");
  mkdirSync(bundle, { recursive: true });
  const profile = { home, dir, installAnchor: join(home, "runtime", "package.json") };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dsh: { profile: { bundles: ["test-plugin"] } } }));
  writeFileSync(join(bundle, "package.json"), JSON.stringify({ name: "test-plugin", dsh: { bundle: { patch: "layer.yml" } } }));
  writeFileSync(join(bundle, "layer.yml"), "[]");
  const hooks = new Map();
  const get = providerReader({ on: (k, fn) => hooks.set(k, fn), get: () => profile });
  let reads = 0;
  const entry = { options: { name: "demo", id: "demo" } };
  const record = { api: "responses", apiKey: "secret", baseURL: "https://example.org/v1", models: [{ id: "a", apiType: "custom", headers: { private: true } }] };
  const editor = { entries: () => [entry], configuration: () => {
    reads++;
    return [{ entry, override: { providers: {} }, inherited: { config: { providers: [record] } } }];
  } };
  return { read: () => get(editor), record, entry, hooks, home, dir, bundle, reads: () => reads };
}

test("route reads keep only allowlisted fields and honor home/profile/bundle, replacement and reload", t => {
  const f = fixture(t);
  const first = f.read();
  assert.equal(first[0].inherited.config.providers[0].models[0].apiType, "custom");
  assert.deepEqual(first[0].override.providers, {});
  assert.doesNotMatch(JSON.stringify(first), /secret|headers|private/);
  assert.throws(() => { first[0].inherited.config.providers[0].api = "old"; });
  assert.equal(f.read(), first); assert.equal(f.reads(), 1);
  for (const path of [join(f.home, "cordis.patch.yml"), join(f.dir, "cordis.patch.yml"), join(f.bundle, "layer.yml")]) {
    f.record.api = "changed-" + f.reads();
    writeFileSync(path + ".new", "[]"); renameSync(path + ".new", path);
    assert.equal(f.read()[0].inherited.config.providers[0].api, f.record.api);
  }
  assert.equal(f.reads(), 4);
  f.entry.options.id = "new"; assert.equal(f.read()[0].settingsNs, "new");
  f.hooks.get("app-boot/config-reload")(); f.read(); assert.equal(f.reads(), 6);
});

test("credentials in URLs and unavailable metadata never enter reuse", t => {
  const f = fixture(t);
  f.record.baseURL = "https://example.org/api?token=test";
  f.read(); f.read(); assert.equal(f.reads(), 2);
  f.record.baseURL = "https://example.org/";
  renameSync(join(f.bundle, "package.json"), join(f.bundle, "absent"));
  f.read(); f.read(); assert.equal(f.reads(), 4);
});
