window.__ModuleLoader__.load({
  id: "dsh-ghost-performance-fix",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { SettingsFormModel, SettingsForm, Switch } = require("@deepseek-ai/dsh-client-ui-primitives");
    const ns = "ghost-performance-fix";
    const groups = [
      { id: "dsh", keys: ["inventory", "configuration", "timeline", "terminal", "gateway", "toolSdk", "streamYield"] },
      { id: "history", keys: ["historyOpen","historyOlder","historyGuard"] },
      { id: "search", keys: ["searchLocal","searchReuse","searchYield"] },
      { id: "liveCompact", keys: ["compactCards", "compactRoutes", "compactStorage"] },
      { id: "memory", keys: ["memoryCopy","memoryQueue","memoryCache","memoryPressure","memoryStats","memoryBudget"] },
      { id: "listing", keys: ["listBatch","listParallel","statParallel"] },
      { id: "fork", keys: ["forkGuard","forkStream","forkSingle","forkYield","forkStats"] },
    ];
    const keys = groups.flatMap(group => group.keys);
    const risks = {
      inventory: "low", configuration: "low", timeline: "low", streamYield: "low", historyOpen: "low", historyOlder: "low", compactCards: "low", compactStorage: "low",
      terminal: "medium", toolSdk: "medium", historyGuard: "medium", compactRoutes: "medium",
      searchLocal: "medium", searchReuse: "medium", searchYield: "low",
      gateway: "high",
      memoryCopy: "medium", memoryQueue: "medium", memoryCache: "medium", memoryPressure: "medium", memoryStats: "low", memoryBudget: "medium",
      listBatch: "low", listParallel: "medium", statParallel: "medium",
      forkGuard: "medium", forkStream: "medium", forkSingle: "low", forkYield: "low", forkStats: "low",
    };
    const badgeColors = {
      low: { color: "#105c48", background: "#daf6ed" },
      medium: { color: "#804600", background: "#fff0cb" },
      high: { color: "#a01932", background: "#ffe3e8" },
    };
    const zh = {
      low: "低风险", medium: "中风险", high: "高风险",
      inventory: "后台读取插件清单",
      inventoryInfo: "把图标、语言包和插件信息交给后台线程读取，减少界面卡顿。首次启动线程会多占一些内存。",
      configuration: "复用同一批设置查询",
      configurationInfo: "同一批查询只合成一次配置，减少重复计算。批内读取共用同一份结果，下一批会重新读取。",
      timeline: "缓存 Timeline 界面语言",
      timelineInfo: "直接读取当前语言，避免合成全部配置。旧环境回退缓存最多 1 秒。",
      terminal: "降低终端进程探测频率",
      terminalInfo: "把前台进程探测间隔从 1 秒延长到 2 秒，降低空闲开销。终端可能稍晚识别命令结束。",
      gateway: "网关发送背压",
      gatewayInfo: "把发送队列的等待阈值从 1 MiB 降至 256 KiB，减少积压，但可能降低吞吐量。启停整个优化插件若触发网关重载，所有客户端都会断开并重连。",
      toolSdk: "复用工具 SDK 声明",
      toolSdkInfo: "工具定义不变时复用已生成的声明，减少重复计算。每个注册表仅缓存最近一份，占用额外内存，工具参数仍会校验。",
      streamYield: "分批处理流式输出",
      streamYieldInfo: "连续输出时分批让出主线程，减少其他操作等待。文字可能分批出现，单个超大分片仍会造成停顿。",
      history: "DeepSeek Harness · 会话与历史传输",
      historyOpen: "分批加载会话首屏",
      historyOpenInfo: "首屏以 4 MiB 为目标，减少打开会话时的等待。较早记录需向上滚动加载，完整消息组可能超过目标。",
      historyOlder: "分批加载更早的历史",
      historyOlderInfo: "向上翻页时每页以 4 MiB 为目标，降低单次传输量。查看很早的记录可能需要多翻几页。",
      historyGuard: "超大消息断线保护",
      historyGuardInfo: "拦截接近 100 MiB 上限的消息，保护共享连接。受影响的会话可能停止更新并报错，建议同时开启首屏分页。",
      search: "DeepSeek Harness · 会话搜索",
      disableSearch: "停用会话全文搜索", disableSearchInfo: "立即保存。停止后台建索引、侧栏内容搜索和 Agent 会话及事件搜索。保留历史和已有索引，恢复搜索时可能补建索引。",
      searchStopped: "索引服务已停用", searchRunning: "索引服务运行中", switchFailed: "切换失败，请重新打开设置核对状态。",
      searchLocal: "单会话局部索引",
      searchLocalInfo: "搜索会话内事件时只核对目标历史，减少无关读取。首次搜索仍可能加载目标日志，跨会话搜索仍需全局核对。",
      searchReuse: "复用活跃会话索引",
      searchReuseInfo: "跳过未变化的会话，普通追加只写新增索引行。历史替换仍会重建该会话索引，可能短暂占用主线程。",
      searchYield: "分批处理搜索索引",
      searchYieldInfo: "分批核对历史，让界面请求有机会先执行。搜索可能稍慢，单次日志解析和数据库提交仍可能短暂停顿。",
      compactCards: "加快历史卡片匹配",
      compactCardsInfo: "生成卡片时复用文本和行索引，减少重复扫描。处理长文本时会临时占用更多内存。",
      compactRoutes: "复用模型路由配置",
      compactRoutesInfo: "复用未改变的模型路由字段，减少配置读取。每次仍需检查文件变化，无法验证时会重新读取配置。",
      compactStorage: "复用 SQLite 预编译语句",
      compactStorageInfo: "减少重复编译常用查询的开销。每个连接最多缓存 24 条语句，写入锁和落盘次数不变。",
      memory: "DeepSeek Harness · 会话内存",
      memoryCopy: "复用活跃会话快照",
      memoryCopyInfo: "读取单条事件时仅复制返回窗口，完整导出仍需复制全部返回内容。",
      memoryQueue: "冷会话读取排队",
      memoryQueueInfo: "缓存命中可先返回，未命中的冷读取依次执行。完整读取排队时无法取消。",
      memoryCache: "按堆占用调整冷缓存",
      memoryCacheInfo: "低压力时最多保留 5 份快照，堆占用达到 50%、65%、75% 后依次降为 3、2、1 份。切换历史可能需要重读。",
      memoryPressure: "高内存时释放空闲快照",
      memoryPressureInfo: "堆占用达到上限的 85% 时释放未使用的冷快照。下次读取可能较慢，不强制垃圾回收。",
      memoryStats: "记录读取开销",
      memoryBudget: "限制空闲快照事件数", memoryBudgetInfo: "冷缓存超过 5 万条事件时，优先移出空闲至少 30 秒且无人使用的旧快照。再次打开可能需要读盘。",
      listing: "DeepSeek Harness · 会话列表与定位",
      fork: "DeepSeek Harness · 会话分叉", forkCounts: "成功 / 失败 / 拦截", forkMetrics: "事件 / 批次", forkHeap: "采样堆峰值",
      forkGuard: "分叉内存保护", forkGuardInfo: "按父日志大小和事件数估算内存。余量不足时拒绝分叉，可能拦截原本能成功的请求。",
      forkStream: "分叉流式写入", forkStreamInfo: "分批编码和压缩继承事件，降低写入峰值。可能增加耗时和磁盘用量。",
      forkSingle: "限制同时分叉", forkSingleInfo: "同一 Host 一次仅允许一个会话分叉。其他分叉请求需稍后重试。",
      forkYield: "分叉时让出主线程", forkYieldInfo: "选定分叉位置后让其他任务运行。配合流式写入时每批也会让出，可能延长分叉时间。",
      forkStats: "记录分叉开销", forkStatsInfo: "统计成功、失败和拦截次数，显示最近一次未拦截分叉的事件、批次、耗时和进程堆采样峰值。",
      listBatch: "合并同批列表扫描", listBatchInfo: "同时请求列表时只扫描一次目录。扫描开始后新请求独立读取，不跨请求保留结果。",
      listParallel: "并行读取列表目录", listParallelInfo: "将默认扫描并发从 3 提升至 8。可能增加瞬时磁盘负载，非默认并发保持不变。",
      statParallel: "并行定位冷会话", statParallelInfo: "查询历史位置时每批最多检查 4 个项目。仍校验重复 ID 和目录格式，可能增加瞬时读盘。",
      scans: "扫描", joined: "合并请求", lookups: "并行定位", width: "扫描并发",
      fastHits: "快速返回", cachedEvents: "缓存事件", sdkHits: "命中", sdkMisses: "重建", sdkBypass: "回退",
      memorySample: "打开设置或保存时采样 · 堆用量 / 上限", memoryCount: "次读取", memoryMax: "最长耗时",
      memoryReused: "复用快照", memoryQueued: "排队", memoryEvicted: "移出缓存", memoryCached: "当前缓存",
      memoryWait: "最长等待", memoryRun: "最长执行", memoryErrors: "错误", memoryEvents: "最多返回事件", memoryDelta: "最大堆净增",
      memoryStatsInfo: "统计读取次数、最长耗时和进程堆变化，不记录正文。并发活动也会影响读数。",
      dsh: "DeepSeek Harness",
      liveCompact: "Live Compact SQLite",
      actualVersion: "实际版本",
      verifiedVersion: "验证版本",
      notRunning: "未运行",
      save: "保存",
      saving: "保存中…",
      saveFailed: "保存失败，草稿已保留。",
      readOnly: "当前配置只读",
      unavailable: "设置暂不可用",
      reset: "恢复默认",
      discard: "放弃修改",
      title: "性能优化选项",
      dirty: "有未保存的修改",
      saved: "已保存",
      on: "已生效",
      off: "未开启",
      native: "由 DSH 管理", nativeInfo: "已保留原设置。此开关仅控制旧搜索引擎，不影响当前搜索。",
      unknown: "状态未知",
      compat: "兼容",
      unchecked: "兼容性未确认",
      missing: "Live Compact 未运行",
      restart: "需重启", restartDetail: "需重启 Host",
      pending: "等待重启 Host",
      live: "无需重启",
      waiting: "待 Live Compact 读取此开关",
      read: "已读取",
      no: "未生效",
    };
    const en = {
      low: "Low risk", medium: "Medium risk", high: "High risk",
      inventory: "Load the plugin list in the background",
      inventoryInfo: "A worker reads icons, translations and metadata to keep the interface responsive. Starting it uses extra memory.",
      configuration: "Reuse settings within a batch",
      configurationInfo: "Compose settings once to reduce repeated work. Reads share one snapshot until the next batch.",
      timeline: "Cache the Timeline language",
      timelineInfo: "Read the live locale directly. Older environments may cache it for one second.",
      terminal: "Check terminal processes less often",
      terminalInfo: "Check every two seconds instead of every second to reduce idle work. The terminal may detect command completion later.",
      gateway: "Gateway backpressure",
      gatewayInfo: "Lower the queue threshold from 1 MiB to 256 KiB to reduce backlog. Throughput may drop. If toggling the entire plugin reloads the gateway, all clients disconnect and reconnect.",
      toolSdk: "Reuse tool SDK declarations",
      toolSdkInfo: "Reuse generated declarations for unchanged tools. Each registry retains only its last render. Argument validation stays active.",
      streamYield: "Yield during streaming",
      streamYieldInfo: "Give other work time between bursts of output. Text may arrive in batches and one large chunk can still cause a pause.",
      history: "DeepSeek Harness · Session history",
      historyOpen: "Limit initial session history",
      historyOpenInfo: "Target 4 MiB to open conversations faster. Scroll up for earlier events. Complete message groups can exceed the target.",
      historyOlder: "Load older history in smaller pages",
      historyOlderInfo: "Target 4 MiB per page to reduce each transfer. Reaching older messages may take more requests.",
      historyGuard: "Isolate oversized messages",
      historyGuardInfo: "Keep messages near the 100 MiB limit off the shared connection. The affected session can stop updating and report an error. Enable initial history paging too.",
      search: "DeepSeek Harness · Session search",
      disableSearch: "Disable session full-text search", disableSearchInfo: "Saves immediately. Stops background indexing, sidebar content search and agent session and event searches. History and indexes are kept. Restoring search may resume indexing.",
      searchStopped: "Index service disabled", searchRunning: "Index service running", switchFailed: "Switch failed. Reopen settings to check the current state.",
      searchLocal: "Index the requested session only",
      searchLocalInfo: "Limit event search to the requested history. Cold reads may load its log. Cross-session search still checks all sessions.",
      searchReuse: "Reuse live session indexes",
      searchReuseInfo: "Skip unchanged sessions and index appended rows where safe. Replacing history still rebuilds that session and may briefly block other work.",
      searchYield: "Yield during indexing",
      searchYieldInfo: "Give other requests time between indexing batches. Searches can take longer. Parsing one log or committing a transaction can still pause the Host.",
      compactCards: "Speed up history card matching",
      compactCardsInfo: "Reuse text and line indexes to avoid repeated scans. Long inputs require extra temporary memory.",
      compactRoutes: "Reuse model routing settings",
      compactRoutesInfo: "Reuse unchanged routing fields to reduce configuration reads. Each request still checks file metadata and falls back to a fresh read if needed.",
      compactStorage: "Reuse prepared SQLite statements",
      compactStorageInfo: "Avoid recompiling common queries. Each connection can retain up to 24 statements in memory. Write locks and disk syncs stay unchanged.",
      memory: "DeepSeek Harness · Session memory",
      memoryCopy: "Reuse live snapshots",
      memoryCopyInfo: "Copy only the requested event window. Full exports still copy every returned event.",
      memoryQueue: "Queue cold reads",
      memoryQueueInfo: "Verified cache hits can pass queued cold reads. Queued full reads cannot be cancelled.",
      memoryCache: "Adapt cold cache to heap usage",
      memoryCacheInfo: "Keep up to 5 snapshots. At 50%, 65% and 75% heap usage, keep 3, 2 and 1. Switching may require disk reads.",
      memoryPressure: "Release idle snapshots under pressure",
      memoryPressureInfo: "At 85% heap usage, drop unpinned cold snapshots. Reopening can be slower. No forced GC.",
      memoryStats: "Measure read costs",
      memoryBudget: "Limit idle snapshot events", memoryBudgetInfo: "Above 50,000 cached events, drop old unpinned snapshots idle for 30 seconds or more. Reopening may read from disk.",
      listing: "DeepSeek Harness · Session discovery",
      fork: "DeepSeek Harness · Session forks", forkCounts: "Completed / failed / blocked", forkMetrics: "Events / batches", forkHeap: "Sampled peak heap",
      forkGuard: "Guard fork memory", forkGuardInfo: "Estimate heap from parent size and event count. May reject forks that would fit.",
      forkStream: "Stream fork writes", forkStreamInfo: "Encode inherited events in batches to reduce peak memory. May use more time and disk space.",
      forkSingle: "Limit concurrent forks", forkSingleInfo: "Allow one session fork per Host. Retry other forks after it finishes.",
      forkYield: "Yield during forks", forkYieldInfo: "Yield after planning and between streamed batches. Forks may take longer.",
      forkStats: "Measure fork costs", forkStatsInfo: "Count results and sample process heap at fork stages. The last unblocked attempt supplies timing and batch counts.",
      listBatch: "Combine simultaneous scans", listBatchInfo: "Share discovery before a scan starts. Later requests still scan for changes.",
      listParallel: "Parallelize list reads", listParallelInfo: "Raise default scan concurrency from 3 to 8. Disk activity may rise. Other limits are preserved.",
      statParallel: "Locate cold sessions in parallel", statParallelInfo: "Check up to four projects at a time for metadata reads. Duplicate and format checks remain. Disk activity may rise.",
      scans: "Scans", joined: "Combined", lookups: "Parallel lookups", width: "Scan concurrency",
      fastHits: "Fast hits", cachedEvents: "Cached events", sdkHits: "Hits", sdkMisses: "Rebuilt", sdkBypass: "Fallbacks",
      memorySample: "On open or save · Heap used / limit", memoryCount: "reads", memoryMax: "Longest read",
      memoryReused: "Reused", memoryQueued: "Queued", memoryEvicted: "Evicted", memoryCached: "Cached",
      memoryWait: "Max wait", memoryRun: "Max execution", memoryErrors: "Errors", memoryEvents: "Most events returned", memoryDelta: "Max heap increase",
      memoryStatsInfo: "Track counts, maximum latency and process heap changes without content. Concurrent work affects these figures.",
      dsh: "DeepSeek Harness",
      liveCompact: "Live Compact SQLite",
      actualVersion: "Actual version",
      verifiedVersion: "Verified version",
      notRunning: "Not running",
      save: "Save",
      saving: "Saving…",
      saveFailed: "Save failed. Draft retained.",
      readOnly: "Read only",
      unavailable: "Settings unavailable",
      reset: "Restore defaults",
      discard: "Discard changes",
      title: "Performance options",
      dirty: "Unsaved changes",
      saved: "Saved",
      on: "Active",
      off: "Off",
      native: "Managed by DSH", nativeInfo: "Preference retained. This switch only affects the legacy search engine.",
      unknown: "Status unknown",
      compat: "Compatible",
      unchecked: "Compatibility unknown",
      missing: "Live Compact inactive",
      restart: "Restart required", restartDetail: "Restart required for the Host",
      pending: "Restart pending",
      live: "No restart",
      waiting: "Waiting for Live Compact to read this option",
      read: "Read by Live Compact",
      no: "Inactive",
    };

    function memorySummary(m, t) {
      const line = (...items) => h("div", null, items.join(" · "));
      return h("div", { style: { padding: "10px 14px 0", fontSize: 13, lineHeight: 1.7 } },
        line(`${t("memorySample")} ${m.heapMiB} / ${m.limitMiB} MiB`, `${m.calls} ${t("memoryCount")}`, `${t("memoryErrors")} ${m.errors}`),
        line(`${t("memoryMax")} ${m.maxMs} ms`, `${t("memoryWait")} ${m.maxWaitMs} ms`, `${t("memoryRun")} ${m.maxRunMs} ms`),
        line(`${t("memoryDelta")} ${m.maxHeapDeltaMiB} MiB`, `${t("memoryEvents")} ${m.maxEvents}`),
        line(`${t("memoryReused")} ${m.reused}`, `${t("memoryQueued")} ${m.queued}`, `${t("memoryEvicted")} ${m.evicted}`, `${t("memoryCached")} ${m.cached}`),
        line(`${t("fastHits")} ${m.fastHits ?? 0}`, `${t("cachedEvents")} ${m.cachedEvents ?? 0}`));
    }

    function SettingsPage(props) {
      const { t } = props;
      const state = props.usePerformanceFix(s => s);
      const [status, setStatus] = React.useState(null);
      React.useEffect(() => {
        if (!state.available || state.saving) return;
        const controller = new AbortController();
        const { signal } = controller;
        setStatus(null);
        fetch("/api/ghost-performance-fix/status", { cache: "no-store", signal })
          .then(response => response.ok ? response.json() : null)
          .then(data => { if (!signal.aborted) setStatus(data); })
          .catch(() => { if (!signal.aborted) setStatus(null); });
        return () => controller.abort();
      }, [state.available, state.revision, state.saving]);
      const disabled = !state.writable || state.saving;
      const [provider, setProvider] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      React.useEffect(() => {
        if (!state.available) return;
        let active = true;
        props.readSearch().then(row => { if (active) setProvider(row); });
        return () => { active = false; };
      }, [state.available]);
      async function toggleSearch(next) {
        if (disabled || !provider || provider.readOnlyReason || notice === "saving") return;
        setNotice("saving");
        let application;
        try {
          const result = await props.enableSearch(!next);
          if (result.ok) application = result.value.application;
        } catch { /* Reconcile even when the response was lost. */ }
        const row = await props.readSearch();
        setProvider(row ?? { ...provider, readOnlyReason: "unknown" });
        setNotice(application === "restart-required" ? "pending" :
          application === "applied" && row?.enabled === !next ? null : "switchFailed");
      }
      const line = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };
      const button = { border: "1px solid color-mix(in srgb,currentColor 25%,transparent)", borderRadius: 8, padding: "6px 12px", fontSize: 13 };
      const forks = status?.fork;
      function versionLabel(id) {
        const target = status?.targets?.find(item => item.id === id) ?? (id !== "liveCompact"
          ? { actualVersion: status?.version, verifiedVersion: null }
          : { actualVersion: status?.compactVersion, verifiedVersion: null, running: status?.compactRunning });
        const actual = target?.actualVersion ?? (id === "liveCompact" && target?.running === false ? t("notRunning") : t("unknown"));
        const verified = target?.verifiedVersion ?? t("unknown");
        return `${t("actualVersion")} ${actual} · ${t("verifiedVersion")} ${verified}`;
      }
      function row(key) {
        const immediate = key === "disableSearch";
        const native = (provider || status?.nativeSearch) && key.startsWith("search");
        const compact = key.startsWith("compact");
        const restart = key === "gateway" || key === "terminal";
        const active = status?.flags?.[key];
        const saved = state.saved[key];
        const pending = restart && typeof active === "boolean" && active !== saved;
        const missing = compact && status?.compactRunning === false;
        const compatible = typeof active === "boolean";
        const effect = active == null ? "unknown" : active ? "on" : saved ? "no" : "off";
        const labels = compact && status?.compactRunning != null
          ? [t(missing ? "missing" : compatible ? "read" : "waiting"), t(effect)]
          : [t(compatible ? "compat" : "unchecked"), t(effect)];
        if (pending) labels.push(t("pending"));
        if (key === "toolSdk" && status?.sdk && active) labels.push(`${t("sdkHits")} ${status.sdk.hits}`, `${t("sdkMisses")} ${status.sdk.misses}`, `${t("sdkBypass")} ${status.sdk.bypass}`);
        if (immediate) {
          const phase = provider.fiberPhase;
          labels.splice(0, labels.length, t(notice ?? (provider.readOnlyReason ? "readOnly" :
            provider.enabled && phase === "active" ? "searchRunning" : !provider.enabled && phase === null ? "searchStopped" : "unknown")));
        }
        const risk = immediate ? "medium" : risks[key];
        const requirement = t(restart || (immediate && notice === "pending") ? "restart" : "live");
        const details = t(risk) + " · " + (restart ? t("restartDetail") : requirement);
        const description = ns + key;
        const badge = description + "-risk";
        return h("div", { key, style: { ...line, alignItems: "flex-start", padding: "14px 0", borderTop: "1px solid color-mix(in srgb,currentColor 12%,transparent)" } },
          h("div", { style: { minWidth: 0, lineHeight: 1.55, overflowWrap: "anywhere" } },
            h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 8px" } },
              h("strong", { style: { fontWeight: 600 } }, t(key)),
              h("span", { id: badge, role: "note", title: details, "aria-label": details,
                style: { ...badgeColors[risk], fontSize: 12, fontWeight: 600,
                lineHeight: "20px", padding: "0 7px", borderRadius: 6, whiteSpace: "nowrap" } }, requirement)),
            h("div", { id: description, style: { marginTop: 4 } },
              h("div", { style: { fontSize: 13 } }, t(native ? "nativeInfo" : key + "Info")),
              h("div", { role: immediate ? "status" : undefined, style: { fontSize: 12, opacity: .78, marginTop: 4 } }, native ? t("native") : labels.join(" · ")))),
          h(Switch, { label: t(key), describedBy: badge + " " + description,
            checked: immediate ? !provider.enabled : state.values[key],
            disabled: disabled || !!native || (immediate && (!!provider.readOnlyReason || notice === "saving")),
            onChange: immediate ? toggleSearch : next => props.edit(key, String(next)) }));
      }
      return h(SettingsForm, { state, onSave: props.save, onDiscard: props.discard,
        labels: Object.fromEntries(["save", "saving", "saveFailed", "readOnly", "unavailable"].map(k => [k, t(k)])) },
        h("div", { id: ns },
          h("div", { style: { ...line, flexWrap: "wrap", marginBottom: 12 } }, h("strong", null, t("title"))),
          ...groups.map(group => h("section", { key: group.id, "aria-labelledby": ns + group.id,
            style: { margin: "16px 0", border: "1px solid color-mix(in srgb,currentColor 16%,transparent)", borderRadius: 12, overflow: "hidden" } },
            h("div", { style: { ...line, flexWrap: "wrap", padding: "12px 14px", gap: 6,
              background: group.id === "search" ? "color-mix(in srgb,#df9620 14%,transparent)" : group.id === "history" ? "color-mix(in srgb,#8862df 12%,transparent)" : group.id === "dsh" ? "color-mix(in srgb,#4e83ec 12%,transparent)" : "color-mix(in srgb,#13aa88 12%,transparent)" } },
              h("h4", { id: ns + group.id, style: { fontSize: 15, fontWeight: 650, margin: 0 } }, t(group.id)),
              h("span", { style: { fontSize: 12, overflowWrap: "anywhere" } }, versionLabel(group.id))),
            group.id === "memory" && status?.memory?.calls != null ? memorySummary(status.memory, t) : null,
            group.id === "fork" && forks && status.flags?.forkStats ? h("div", { style: { padding: "10px 14px 0", fontSize: 13, lineHeight: 1.7 } },
              `${t("forkCounts")} ${forks.completed} / ${forks.failed} / ${forks.blocked} · ${t("forkMetrics")} ${forks.events} / ${forks.batches} · ${forks.ms} ms · ${t("forkHeap")} ${forks.peakMiB} MiB`) : null,
            group.id === "listing" && status?.listing ? h("div", { style: { padding: "10px 14px 0", fontSize: 13, lineHeight: 1.7 } },
              `${t("scans")} ${status.listing.scans} · ${t("joined")} ${status.listing.joined} · ${t("lookups")} ${status.listing.lookups} · ${t("width")} ${status.listing.concurrency ?? t("unknown")}`) : null,
            h("div", { style: { padding: "0 14px" } }, group.id === "search" && provider ? row("disableSearch") : null, ...group.keys.map(row)))),
          h("div", { style: { ...line, flexWrap: "wrap" } },
            h("span", { role: "status" }, t(state.saving ? "saving" : state.dirty ? "dirty" : "saved")),
            h("div", { style: { display: "flex", gap: 8 } },
              h("button", { type: "button", style: button, disabled: disabled || !state.dirty, onClick: props.discard }, t("discard")),
              h("button", { type: "button", style: button, disabled, onClick: () => keys.forEach(k => props.resetField(k)) }, t("reset"))))));
    }

    return {
      inject: ["slots", "locale", "configForms", "remote", "remote:pluginManager"],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register("performanceFix", { zh, en }), "performance fix labels");
        const scope = ctx.configForms.get(ns);
        const searchId = "include:session-search-sqlite";
        async function readSearch() {
          try {
            const result = await ctx.remote.pluginManager.listPlugins();
            if (result.ok) return result.value.find(row => row.entryId === searchId &&
              row.patchId === "session-search-sqlite" && row.moduleName === "@deepseek-ai/dsh-session-search-sqlite");
          } catch { /* Older hosts may lack plugin management. */ }
          return null;
        }
        const model = new SettingsFormModel(scope, keys.map(field => ({
          field, format: value => String(value === true),
          parse: text => text === "true" || text === "false" ? { kind: "set", value: text === "true" } : undefined,
        })));
        const store = model.bind(() => {
          const snapshot = scope.getSnapshot();
          return { ...model.shell(), revision: snapshot.revision,
            saved: snapshot.value ?? {}, values: Object.fromEntries(keys.map(k => [k, model.field(k).text === "true"])) };
        });
        ctx.effect(() => () => model.dispose(), "performance fix form");
        const name = "plugins.bundle.config";
        ctx.effect(() => ctx.configForms.whileServed([ns], () => ctx.slots.inject(name, () => ctx.slots.register({
          name, key: "dsh-ghost-performance-fix", locale: "performanceFix",
          inject: () => ({ hooks: { performanceFix: store }, ...model.actions(), readSearch,
            enableSearch: enabled => ctx.remote.pluginManager.setPluginEnabled(searchId, enabled) }),
        }, SettingsPage))), "performance fix settings");
      },
    };
  },
});
