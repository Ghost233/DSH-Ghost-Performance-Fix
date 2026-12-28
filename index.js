import { setupHistory } from "./history.js";
import { setupSearch } from "./search.js";
import { setupMemory } from "./memory.js";
import { setupListing } from "./listing.js";
import { setupFork } from "./fork.js";
import { Schema } from "./runtime.js";
import { registerStatus } from "./status.js";
import { cardMatcher, memoText, providerInputs } from "./compact.js";
import { setupToolSdk } from "./tool-sdk.js";
import { providerReader } from "./provider.js";
import { storageStatements } from "./storage.js";
import { setupStream } from "./stream.js";

export const name = "ghost-performance-fix";
export const Config = Schema.object({
  inventory: Schema.boolean().default(false).description("插件清单 · 将语言包读取移入后台线程").volatile(),
  configuration: Schema.boolean().default(false).description("设置配置 · 同一同步调用批次复用配置合成").volatile(),
  timeline: Schema.boolean().default(false).description("Timeline · 复用界面语言，直接读取动态偏好，回退缓存 1 秒").volatile(),
  terminal: Schema.boolean().default(false).description("终端 · 降低前台进程探测频率（重启后生效）").volatile(),
  gateway: Schema.boolean().default(false).description("网关 · 缩小流式发送积压阈值（重启后生效）").volatile(),
  toolSdk: Schema.boolean().default(false).description("工具 SDK · 相同工具定义复用已校验的 TypeScript 声明").volatile(),
  streamYield: Schema.boolean().default(false).description("流式输出 · 大量连续分片时分批让出事件循环").volatile(),
  historyOpen: Schema.boolean().default(false).description("会话与历史传输 · 首屏历史智能分页").volatile(),
  historyOlder: Schema.boolean().default(false).description("会话与历史传输 · 历史翻页智能分页").volatile(),
  historyGuard: Schema.boolean().default(false).description("会话与历史传输 · 超大消息断线保护").volatile(),
  searchLocal: Schema.boolean().default(false).description("会话搜索 · 单会话局部索引").volatile(),
  searchReuse: Schema.boolean().default(false).description("会话搜索 · 复用活跃会话索引").volatile(),
  searchYield: Schema.boolean().default(false).description("会话搜索 · 分批处理搜索索引").volatile(),
  compactCards: Schema.boolean().default(false).description("Live Compact · 复用构卡文本与整行索引").volatile(),
  compactRoutes: Schema.boolean().default(false).description("Live Compact · 按需读取 Provider 配置").volatile(),
  compactStorage: Schema.boolean().default(false).description("Live Compact · 按连接复用 SQLite 预编译语句").volatile(),
  memoryCopy: Schema.boolean().default(false).description("会话内存 · 复用活跃会话快照").volatile(),
  memoryQueue: Schema.boolean().default(false).description("会话内存 · 冷会话读取排队").volatile(),
  memoryCache: Schema.boolean().default(false).description("会话内存 · 按堆占用调整冷缓存").volatile(),
  memoryPressure: Schema.boolean().default(false).description("会话内存 · 高内存时释放空闲快照").volatile(),
  memoryStats: Schema.boolean().default(false).description("会话内存 · 记录读取开销").volatile(),
  memoryBudget: Schema.boolean().default(false).description("会话内存 · 限制空闲快照事件数").volatile(),
  listBatch: Schema.boolean().default(false).description("会话列表 · 合并同批列表扫描").volatile(),
  listParallel: Schema.boolean().default(false).description("会话列表 · 并行读取列表目录").volatile(),
  statParallel: Schema.boolean().default(false).description("会话列表 · 并行定位冷会话").volatile(),
  forkGuard: Schema.boolean().default(false).description("会话分叉 · 分叉内存保护").volatile(),
  forkStream: Schema.boolean().default(false).description("会话分叉 · 分叉流式写入").volatile(),
  forkSingle: Schema.boolean().default(false).description("会话分叉 · 限制同时分叉").volatile(),
  forkYield: Schema.boolean().default(false).description("会话分叉 · 分叉时让出主线程").volatile(),
  forkStats: Schema.boolean().default(false).description("会话分叉 · 记录分叉开销").volatile(),
});

// Restrict reuse to the synchronous SettingsForms.describe path. Never cache edits
// or share a row array with an unrelated service or a later microtask.
export function setupConfigReads(ctx, enabled) {
  let snapshot;
  const invalidate = () => { snapshot = undefined; };
  ctx.on("app-boot/config-reload", invalidate, { global: true });
  ctx.on("loader/volatile-update", invalidate, { global: true });
  ctx.on("internal/commit", invalidate, { global: true });
  ctx.on("internal/get", (caller, key, error, next) => {
    if (key !== "configEditor" || !enabled("configuration") ||
        caller.fiber?.entry?.options?.name !== "@deepseek-ai/dsh-settings") return next();
    const editor = next();
    if (!editor) return editor;
    return new Proxy(editor, {
      get(target, field) {
        if (field !== "configuration") {
          const value = Reflect.get(target, field);
          if (typeof value !== "function") return value;
          return (...args) => { invalidate(); return value.apply(target, args); };
        }
        return () => {
          if (!snapshot || snapshot.caller !== caller) {
            snapshot = { caller, rows: target.configuration() };
            queueMicrotask(invalidate);
          }
          return snapshot.rows;
        };
      },
    });
  }, { global: true });
}

export function apply(ctx, config) {
  const enabled = key => config[key]?.get() === true;
  // A status request must never confirm its own reads.
  const observed = new Map();
  ctx.on("internal/plugin", fiber => {
    if (fiber.entry?.options.name === "dsh-live-compact") observed.clear();
  }, { global: true });
  ctx.provide("ghostPerformanceFix", {
    enabled(key) {
      const value = enabled(key);
      if (key === "compactCards" || key === "compactRoutes" || key === "compactStorage") observed.set(key, value);
      return value;
    },
    cardMatcher, memoText, providerInputs,
    readProviderLayers: providerReader(ctx),
    prepareStorageStatement: storageStatements(),
  });
  setupConfigReads(ctx, enabled);
  setupStream(ctx, enabled);
  const sdk = setupToolSdk(enabled);
  ctx.effect(() => sdk);
  const history = setupHistory(ctx, enabled);
  const search = setupSearch(ctx, enabled);
  const memory = setupMemory(ctx, enabled);
  const listing = setupListing(ctx, enabled);
  const fork = setupFork(ctx, enabled);
  ctx.inject(["webServer"], host => registerStatus(host, enabled, observed, history, search, memory, sdk, listing, fork));
}
