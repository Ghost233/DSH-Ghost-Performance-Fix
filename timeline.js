import { Context } from "./runtime.js";

// Only Timeline shares this isolated settings realm. Keep all writes and
// normal settings clients on the original service.
export function apply(ctx) {
  const root = ctx[Context.root];
  let cached;
  const clear = () => { cached = undefined; };
  ctx.on("settings/document-updated", ns => { if (ns === "locale") clear(); }, { global: true });
  ctx.on("app-boot/config-reload", clear, { global: true });
  ctx.on("internal/service", key => { if (key === "settings") clear(); }, { global: true });
  ctx.provide("settings", {
    describe(options) {
      const settings = root.get("settings");
      if (!settings) return [];
      if (!ctx.get("ghostPerformanceFix")?.enabled("timeline") || options?.redactSecrets !== true) {
        clear();
        return settings.describe(options);
      }
      const now = performance.now();
      if (!cached || now >= cached.until) {
        const rows = settings.describe(options);
        const preference = rows.find(row => row.ns === "locale")?.value?.preference;
        cached = { until: now + 1000, preference };
      }
      return [{ ns: "locale", value: { preference: cached.preference } }];
    },
  });
}
