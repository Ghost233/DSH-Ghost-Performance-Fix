import { Context } from "./runtime.js";

// Only Timeline shares this isolated settings realm. Keep all writes and
// normal settings clients on the original service.
export function apply(ctx) {
  const root = ctx[Context.root];
  let cached, locale;
  const clear = () => { cached = locale = undefined; };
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
      // The active Host locale is volatile. Read it on each call without
      // reconstructing every namespace. Older profiles retain the bounded fallback.
      try {
        if (!locale && (!cached || performance.now() >= cached.until)) {
          for (const entry of root.get("loader")?.entries() ?? []) {
            if (entry.options?.id === "locale" && entry.options.name === "@deepseek-ai/dsh-client-locale") {
              locale = entry; break;
            }
          }
        }
        const fiber = locale?.fiber;
        const field = !locale?.disabled && fiber?.state === 2 && fiber.effectiveConfig?.preference;
        if (typeof field?.get === "function") {
          const preference = field.get();
          if (preference === undefined || typeof preference === "string") return [{ ns: "locale", value: { preference } }];
        }
      } catch { clear(); }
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
