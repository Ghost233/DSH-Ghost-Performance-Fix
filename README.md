# DSH Ghost Performance Fix

**这是 Ghost233 维护的个人性能优化项目，与 DeepSeek Harness（DSH）官方无隶属关系。** 目标是减少长会话中的主线程停顿、重复计算和同步文件读取。插件使用 DSH 的组合层和公开服务，不改写 Station 安装目录，也不负责采集 CPU 报告。

## 开关与支持版本

在 DSH 的「插件 → Ghost 性能优化 → 设置」中勾选需要的项目并保存。**十项默认全部关闭**：保留原有七项，并新增工具 SDK 声明复用、流式分片让出和 Live Compact 预编译复用。取消勾选再保存即可独立关闭。建议每次只改一项，用相近负载检查效果。

从 1.0.1 起，开关直接显示在「包含的组件」上方。自 1.0.4 起，设置按实际目标分组：**DeepSeek Harness** 与 **Live Compact SQLite**。每组标题显示实际版本与验证版本：实际版本在运行时从宿主或当前运行的组件包读取；验证版本是本包联测使用的版本。**版本仅用于展示和核对，不参与开关、路由或启用判断；实际版本与验证版本不同不会自动关闭任何优化。**

放弃修改会撤销草稿，恢复默认会清除两个分组的用户覆盖，点击保存才会写入。组件开关控制服务生命周期，日常调优请使用上方表单。运行状态由所有者打开页面或保存时读取，无法确认时显示未知；未运行的 Live Compact 显示「未运行」。

下表列出各项优化首次提供的版本及验证范围。宿主以 DSH 运行时版本为准，Station 应用版本不参与判断。

| 目标分组 / 优化及设置键 | Fix 版本 | DSH 支持版本 | 目标组件与版本 | 开启后的行为 | 关闭与生效时机 |
|---|---|---|---|---|---|
| DeepSeek Harness / 插件清单 `inventory` | 1.0.0 | 0.4.0-alpha.1 | dsh-host-plugin-inventory、dsh-app-boot 0.4.0-alpha.1 | 同一请求按包名和基址去重，在 Worker 中读取语言包、清单和图标 | 下次请求恢复原生 `list()` |
| DeepSeek Harness / 配置读取 `configuration` | 1.0.0 | 0.4.0-alpha.1 | dsh-settings、dsh-config-editor 0.4.0-alpha.1 | 仅官方设置服务在同一同步批次复用 `configuration()` 结果 | 下次访问恢复逐次读取 |
| DeepSeek Harness / 时间线语言 `timeline` | 1.0.0 | 0.4.0-alpha.1 | dsh-timeline 0.4.0-alpha.1 | 仅在隔离的 Timeline 作用域复用语言偏好，最长 1 秒 | 下次查询委托原生设置服务 |
| DeepSeek Harness / 终端探测 `terminal` | 1.0.0 | 0.4.0-alpha.1 | dsh-terminal-panel 0.4.0-alpha.1，macOS 验证 | 重复探测间隔 1000 → 2000 ms | 恢复 1000 ms，开关均需重启 Host |
| DeepSeek Harness / 网关背压 `gateway` | 1.0.0 | 0.4.0-alpha.1 | dsh-api-gateway 0.4.0-alpha.1 | WebSocket 流发送积压阈值从 1 MiB 降至 256 KiB，较早等待积压消退 | 恢复 1 MiB，开关均需重启 Host |
| DeepSeek Harness / 工具 SDK 声明 `toolSdk` | 1.0.4 | 0.4.0-alpha.1 | dsh-tool-registry-ptc 0.4.0-alpha.1 | 按当前绑定、名称、描述、输入/输出 Schema、运行格式和隔离模式生成内容指纹；指纹相同才复用上次成功生成的 TypeScript SDK，变化时重新走宿主 `renderSdk` 校验与生成。不缓存失败结果，不改变工具参数校验 | 关闭后直接调用原 `renderSdk`；开关无需重启 |
| DeepSeek Harness / 流式分片让出 `streamYield` | 1.0.4 | 0.4.0-alpha.1 | dsh-llm 流式事件（LLM 适配器输出） | 大量连续已解码分片按每 16 片且距上次让出满 8 ms 的节奏分批让出事件循环；不修改内容、不缓冲、不拆分单个超大块，保留取消信号处理 | 关闭后直接传递原来源流；开关无需重启 |
| Live Compact SQLite / 历史构卡 `compactCards` | 1.0.0 | 0.4.0-alpha.1 | Live Compact SQLite（当前验证 10.3.8；历史验证 10.3.5） | 单次选择内复用事件文本与整行索引；同一选择内缓存归一化匹配结果，长文本先用精确整行集合排除缺失行，再做原文边界匹配，保留原文语义与指令保护 | 下一次选择恢复原路径 |
| Live Compact SQLite / 模型路由 `compactRoutes` | 1.0.0 | 0.4.0-alpha.1 | Live Compact SQLite（当前验证 10.3.8；历史验证 10.3.5） | 按需取值，10.3.8 起可跨请求复用路由字段。每次校验配置文件、组合层和条目变化，重载时失效。无法安全投影时回到原读取路径 | 下一次路由判断恢复原路径 |
| Live Compact SQLite / 预编译复用 `compactStorage` | 1.0.4 | 0.4.0-alpha.1 | Live Compact SQLite 10.3.8 | 在同一 SQLite 连接内复用固定预编译语句。不减少 fsync，保留锁、事务与崩溃恢复语义，不跨请求保留凭据 | 下一次读取恢复原路径；需 SQLite 侧读取此开关 |

## 接入条件与限制

- 适用于带有官方 `dsh-base` 与 `dsh-web-app` 的桌面 Web 配置。把本包放在官方组件之后。Timeline 和终端面板为可选组件，未安装时对应功能无效，Loader 可能提示找不到目标条目。无需安装 Ghost Performance 监控插件。
- 安装或移除整包后重启 Host。组合层停用默认 `plugin-inventory`，由同名服务的子类接替；即使清单开关关闭，仍由子类调用官方实现。不要同时装旧的独立清单预览包。恢复完整官方组合时请移除整个 Fix 包再重启，单独禁用内部清单条目会使清单不可用。
- 清单运行状态每次从 Loader 获取。Worker 只接收包名和解析基址，不接收会话内容；空闲 30 秒退出。线程故障或超时会回退到官方同步调用，当次仍可能停顿。
- 配置复用在下一微任务、配置重载或提交时失效。Timeline 语言偏好变化时会失效。两个开关互不依赖。
- 终端和网关使用官方配置参数，只针对默认组合。已有更高优先级的用户层配置会覆盖这些设置。探测频率降低可能让提示符识别更慢。背压更早介入可能降低吞吐，不能消除单个大帧的序列化耗时。两项只验证参数与开关行为，尚未在生产负载下确认收益。
- 工具 SDK 缓存按内容指纹最多保留 32 份，随插件卸载释放。指纹读取失败或运行时不可用时直接走原路径；只有成功结果进入缓存，工具定义、Schema 或运行模式变化会触发重新生成。该优化只减少重复生成/校验成功结果的次数，不代替宿主对工具参数的校验。
- 流式分片让出只发生在已解码分片的边界，不改变模型输出内容，也不拆分超大的单个分片；是否让出取决于分片数量和距上次让出的时间，不按版本号判断。
- Live Compact 三项分别记录当前实例最近一次查询的开关值。尚未读取或保存后尚未读取新值时显示待确认。重新打开页面可刷新状态。`compactStorage` 由 SQLite 侧读取并复用预编译语句；不减少 fsync，旧版 SQLite 仍保留原有 `compactRoutes` 路径。查询记录和版本文本不能证明性能收益。

## 本地验证

在 Station 提供的 Node 24 环境中，将 `DSH_INSTALL_DIR` 指向 `@deepseek-ai/dsh` 的安装目录。项目直接使用宿主提供的依赖。

```sh
npm test
npm pack --ignore-scripts
```

自动化测试覆盖原生 Loader、设置表单、开关、官方组合、清单一致性、故障回退与作用域隔离。当前验证使用隔离环境，并非部署后的性能承诺。发布版请通过受信任的 GitHub 发行包安装。本地包仅用于测试。

## Live Compact 联测

直接使用 [SQLite 正式发行包](https://github.com/Ghost233/dsh-live-compact-sqlite/releases)。可用 `node adapters/verify.mjs <基线源码目录> <待测源码目录>` 对照卡片和路由行为。两个目录均需可解析对应的宿主依赖。

## 许可

采用 [MIT 许可](LICENSE)。Live Compact 衍生实现保留原作者 Merkyor 的许可声明。
