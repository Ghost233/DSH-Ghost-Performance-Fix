window.__ModuleLoader__.load({
  id: "dsh-ghost-performance-fix",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { SettingsFormModel, SettingsForm, Switch } = require("@deepseek-ai/dsh-client-ui-primitives");
    const ns = "ghost-performance-fix";
    const keys = ["inventory", "configuration", "timeline", "terminal", "gateway", "compactCards", "compactRoutes"];
    const zh = {
      inventory: "插件清单后台读取",
      inventoryInfo: "在后台线程读取插件清单、图标和语言包。",
      configuration: "设置读取复用",
      configurationInfo: "同一批设置查询只合成一次配置。",
      timeline: "Timeline 语言缓存",
      timelineInfo: "仅缓存时间线的界面语言，最长 1 秒。",
      terminal: "终端前台进程探测",
      terminalInfo: "将重复探测间隔从 1 秒延长到 2 秒。",
      gateway: "网关发送背压",
      gatewayInfo: "流式发送积压到 256 KiB 时开始等待，默认阈值为 1 MiB。",
      compactCards: "Live Compact 历史卡片",
      compactCardsInfo: "构建卡片时复用文本和整行索引。",
      compactRoutes: "Live Compact 模型路由",
      compactRoutesInfo: "按优先级读取模型配置，确定路由后停止查询。",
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
      unknown: "状态未知",
      compat: "兼容",
      unchecked: "兼容性未确认",
      missing: "Live Compact 未运行",
      restart: "更改后需重启 Host",
      pending: "等待重启 Host",
      live: "无需重启",
      waiting: "待 Live Compact 读取此开关",
      read: "已读取",
      no: "未生效",
    };
    const en = {
      inventory: "Background plugin inventory",
      inventoryInfo: "Read metadata, icons and translations in a worker.",
      configuration: "Reuse settings reads",
      configurationInfo: "Compose configuration once per synchronous settings batch.",
      timeline: "Timeline language cache",
      timelineInfo: "Cache the timeline language for up to one second.",
      terminal: "Terminal process checks",
      terminalInfo: "Increase the repeat interval from 1 to 2 seconds.",
      gateway: "Gateway backpressure",
      gatewayInfo: "Wait at 256 KiB of queued stream data instead of 1 MiB.",
      compactCards: "Live Compact history cards",
      compactCardsInfo: "Reuse text and line indexes when building cards.",
      compactRoutes: "Live Compact model routing",
      compactRoutesInfo: "Stop reading lower-priority providers once the route is known.",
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
      unknown: "Status unknown",
      compat: "Compatible",
      unchecked: "Compatibility unknown",
      missing: "Live Compact inactive",
      restart: "Requires Host restart",
      pending: "Restart pending",
      live: "No restart",
      waiting: "Waiting for Live Compact to read this option",
      read: "Read by Live Compact",
      no: "Inactive",
    };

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
      const line = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };
      const button = { border: "1px solid color-mix(in srgb,currentColor 25%,transparent)", borderRadius: 8, padding: "6px 12px", fontSize: 13 };
      function row(key) {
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
        labels.push(t(pending ? "pending" : restart ? "restart" : "live"));
        return h("div", { key, style: { ...line, padding: "12px 0", borderTop: "1px solid color-mix(in srgb,currentColor 12%,transparent)" } },
          h("div", { style: { lineHeight: 1.55 } }, h("strong", { style: { fontWeight: 550 } }, t(key)),
            h("div", { id: ns + key, style: { fontSize: 13, opacity: .8 } }, t(key + "Info"),
              h("div", { style: { fontSize: 12, marginTop: 3 } }, labels.join(" · ")))),
          h(Switch, { label: t(key), describedBy: ns + key, checked: state.values[key], disabled,
            onChange: next => props.edit(key, String(next)) }));
      }
      return h(SettingsForm, { state, onSave: props.save, onDiscard: props.discard,
        labels: Object.fromEntries(["save", "saving", "saveFailed", "readOnly", "unavailable"].map(k => [k, t(k)])) },
        h("div", { id: ns },
          h("div", { style: { ...line, flexWrap: "wrap", marginBottom: 12 } },
            h("strong", null, t("title")), h("span", { style: { fontSize: 12 } }, status?.version ? `DSH ${status.version}` : "DSH")),
          ...keys.map(row),
          h("div", { style: { ...line, flexWrap: "wrap" } },
            h("span", { role: "status" }, t(state.saving ? "saving" : state.dirty ? "dirty" : "saved")),
            h("div", { style: { display: "flex", gap: 8 } },
              h("button", { type: "button", style: button, disabled: disabled || !state.dirty, onClick: props.discard }, t("discard")),
              h("button", { type: "button", style: button, disabled, onClick: () => keys.forEach(k => props.resetField(k)) }, t("reset"))))));
    }

    return {
      inject: ["slots", "locale", "configForms"],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register("performanceFix", { zh, en }), "performance fix labels");
        const scope = ctx.configForms.get(ns);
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
          inject: () => ({ hooks: { performanceFix: store }, ...model.actions() }),
        }, SettingsPage))), "performance fix settings");
      },
    };
  },
});
