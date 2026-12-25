# DSH Ghost Performance Fix

**这是 Ghost233 维护的个人性能优化项目，与 DeepSeek Harness（DSH）官方无隶属关系。** 目标是减少长会话中的主线程停顿、重复计算和同步文件读取。插件使用 DSH 的组合层和公开服务，不改写 Station 安装目录，也不负责采集 CPU 报告。

## 开关与支持版本

在 DSH 的「插件 → Ghost 性能优化 → 设置」中勾选需要的项目并保存。**七项默认全部关闭**。取消勾选再保存即可独立关闭。建议每次只改一项，用相近负载检查效果。

从 1.0.1 起，七项开关直接显示在「包含的组件」上方。放弃修改会撤销草稿，恢复默认会清除本组的用户覆盖，点击保存才会写入。组件开关控制服务生命周期，日常调优请使用上方表单。运行状态由所有者打开页面或保存时读取，无法确认时显示未知。

下表列出各项优化首次提供的版本及验证范围。宿主以 DSH 运行时版本为准，Station 应用版本不参与判断。

| 优化及设置键 | Fix 版本 | DSH 支持版本 | 目标组件与版本 | 开启后的行为 | 关闭与生效时机 |
|---|---|---|---|---|---|
| 插件清单 `inventory` | 1.0.0 | 0.4.0-alpha.1 | dsh-host-plugin-inventory、dsh-app-boot 0.4.0-alpha.1 | 同一请求按包名和基址去重，在 Worker 中读取语言包、清单和图标 | 下次请求恢复原生 `list()` |
| 配置读取 `configuration` | 1.0.0 | 0.4.0-alpha.1 | dsh-settings、dsh-config-editor 0.4.0-alpha.1 | 仅官方设置服务在同一同步批次复用 `configuration()` 结果 | 下次访问恢复逐次读取 |
| 时间线语言 `timeline` | 1.0.0 | 0.4.0-alpha.1 | dsh-timeline 0.4.0-alpha.1 | 仅在隔离的 Timeline 作用域复用语言偏好，最长 1 秒 | 下次查询委托原生设置服务 |
| 终端探测 `terminal` | 1.0.0 | 0.4.0-alpha.1 | dsh-terminal-panel 0.4.0-alpha.1，macOS 验证 | 重复探测间隔 1000 → 2000 ms | 恢复 1000 ms，开关均需重启 Host |
| 网关背压 `gateway` | 1.0.0 | 0.4.0-alpha.1 | dsh-api-gateway 0.4.0-alpha.1 | WebSocket 流发送积压阈值从 1 MiB 降至 256 KiB，较早等待积压消退 | 恢复 1 MiB，开关均需重启 Host |
| 历史构卡 `compactCards` | 1.0.0 | 0.4.0-alpha.1 | Live Compact SQLite 10.3.5-fix.0 | 单次选择内复用事件文本，长文本按整行索引预筛，保留原文匹配与指令保护 | 下一次选择恢复原路径 |
| 模型路由 `compactRoutes` | 1.0.0 | 0.4.0-alpha.1 | Live Compact SQLite 10.3.5-fix.0 | 明确模式直接返回，已有地址时跳过低优先级来源，不跨请求缓存配置 | 下一次路由判断恢复原路径 |

## 接入条件与限制

- 适用于带有官方 `dsh-base` 与 `dsh-web-app` 的桌面 Web 配置。把本包放在官方组件之后。Timeline 和终端面板为可选组件，未安装时对应功能无效，Loader 可能提示找不到目标条目。无需安装 Ghost Performance 监控插件。
- 安装或移除整包后重启 Host。组合层停用默认 `plugin-inventory`，由同名服务的子类接替；即使清单开关关闭，仍由子类调用官方实现。不要同时装旧的独立清单预览包。恢复完整官方组合时请移除整个 Fix 包再重启，单独禁用内部清单条目会使清单不可用。
- 清单运行状态每次从 Loader 获取。Worker 只接收包名和解析基址，不接收会话内容；空闲 30 秒退出。线程故障或超时会回退到官方同步调用，当次仍可能停顿。
- 配置复用在下一微任务、配置重载或提交时失效。Timeline 语言偏好变化时会失效。两个开关互不依赖。
- 终端和网关使用官方配置参数，只针对默认组合。已有更高优先级的用户层配置会覆盖这些设置。探测频率降低可能让提示符识别更慢。背压更早介入可能降低吞吐，不能消除单个大帧的序列化耗时。两项只验证参数与开关行为，尚未在生产负载下确认收益。
- Live Compact SQLite **原版 10.3.4 没有接入服务**，只打开两个开关不会影响它。适配版在找不到 Fix 时继续使用原路径。两个项目分别维护，压缩策略、归档容量和 SQLite 数据格式不变。

## 本地验证

在 Station 提供的 Node 24 环境中，将 `DSH_INSTALL_DIR` 指向 `@deepseek-ai/dsh` 的安装目录。项目直接使用宿主提供的依赖。

```sh
npm test
npm pack --ignore-scripts
```

自动化测试覆盖原生 Loader、设置表单、开关、官方组合、清单一致性、故障回退与作用域隔离。当前验证使用隔离环境，并非部署后的性能承诺。发布版请通过受信任的 GitHub 发行包安装。本地包仅用于测试。

## 构建可选的 Live Compact 适配版

需要 [个人版 SQLite 仓库](https://github.com/Ghost233/dsh-live-compact-sqlite) 中的 [10.3.4 基线提交](https://github.com/Ghost233/dsh-live-compact-sqlite/commit/84ef8816d013a2ae35a39b9a582d920c760529d1)。

```sh
bash adapters/build.sh ../dsh-live-compact-sqlite ./dist
```

构建脚本从固定提交导出到新临时目录，应用 [适配补丁](adapters/live-compact-10.3.4.patch)，打包并打印源码目录。不会修改原检出或安装任何插件。适配包与原 Live Compact 同包名，不能并装。仅在隔离测试环境用它替换原版。验证脚本 `node adapters/verify.mjs <原版源码目录> <适配版源码目录>` 需要两个目录均可解析对应的宿主依赖。

## 许可

采用 [MIT 许可](LICENSE)。Live Compact 衍生实现保留原作者 Merkyor 的许可声明。
