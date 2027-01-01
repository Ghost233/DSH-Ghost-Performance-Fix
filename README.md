# DSH Ghost Performance Fix

**这是 Ghost233 维护的个人性能优化项目，与 DeepSeek Harness（DSH）官方无隶属关系。** 目标是减少长会话中的主线程停顿、重复计算和同步文件读取。插件使用 DSH 的组合层和服务，部分优化依赖运行时内部方法，不改写 Station 安装目录，也不负责采集 CPU 报告。

## 停用会话全文搜索（1.1.5）

在「插件 → Ghost 性能优化 → 设置 → DeepSeek Harness · 会话搜索」开启「停用会话全文搜索」。开关直接调用 DSH 插件管理器，立即保存至当前配置，不受下方保存、放弃修改、恢复默认或卸载本插件影响。安装本插件不会自动改变搜索状态。

在 0.4.0-rc.1、0.4.0-rc.2、0.4.1-alpha.1 和 0.4.1-alpha.2 上停用 `session-search-sqlite` 会停止后台预热和全文索引更新。侧栏内容搜索、`session_search` 和 `session_event_search` 将不可用。普通列表、历史读取、事件追溯和已有索引保留。关闭此开关或在官方插件管理器重新启用该组件即可恢复，可能触发补建索引。如显示等待重启，请按宿主提示处理。

**Disable session full-text search** changes the native provider immediately and independently of the 22 preferences. Disabling it stops startup indexing, sidebar content search and agent full-text searches. History, tracing and existing indexes remain. Turn the switch off or enable the provider in DSH to resume indexing.

## 兼容性

支持 DSH `0.4.0-alpha.1`、`0.4.0-rc.1`、`0.4.0-rc.2`、`0.4.1-alpha.1` 和 `0.4.1-alpha.2`。Fix 1.2.0 在新版上保留分叉保护和流式写入，沿用现有开关。
设置读取和搜索索引由 DSH 管理。旧版 `configuration`、`searchLocal`、`searchReuse` 和 `searchYield` 偏好不再生效，无需手动删除。独立的全文搜索开关保持原状态。
DSH owns settings reads and search indexing. The four retired preferences are ignored.

## 开关与支持版本

在 DSH 的「插件 → Ghost 性能优化 → 设置」中勾选需要的项目并保存。**22 项默认全部关闭**。读取和分叉统计建议仅在诊断时开启。升级沿用已保存的有效偏好。1.0.5 新增首屏分页、历史翻页和超限保护。取消勾选再保存即可独立关闭。建议每次只改一项，用相近负载检查效果。

设置标签显示生效时机和风险等级，悬停或使用读屏可查看说明。各项优化按各自的调用时机生效。

设置按目标分为 DeepSeek Harness、会话与历史传输、会话搜索、Live Compact SQLite、会话内存、会话列表与定位、会话分叉。只有检测到官方全文搜索组件时才显示会话搜索分组。每组显示实际版本和验证版本。分叉优化仅在支持的宿主版本和内部接口上启用。

放弃修改会撤销草稿，恢复默认会清除所有分组的用户覆盖，点击保存才会写入。组件开关控制服务生命周期，日常调优请使用上方表单。运行状态由所有者打开页面或保存时读取，无法确认时显示未知；未运行的 Live Compact 显示「未运行」。

下表列出各项优化首次提供的版本及验证范围。宿主以 DSH 运行时版本为准，Station 应用版本不参与判断。表中标注 `0.4.0-rc.1` 的项目也支持 `0.4.0-rc.2`、`0.4.1-alpha.1` 和 `0.4.1-alpha.2`。

| 目标分组 / 优化及设置键 | Fix 版本 | DSH 支持版本 | 目标组件与版本 | 开启后的行为 | 关闭与生效时机 |
|---|---|---|---|---|---|
| DeepSeek Harness / 工具 SDK 声明 `toolSdk` | 1.0.4 | 0.4.0-rc.1 | dsh-tool-registry-ptc 0.4.0-rc.1 | 按当前绑定、名称、描述、输入/输出 Schema、运行格式和隔离模式生成内容指纹；指纹相同才复用上次成功生成的 TypeScript SDK，变化时重新走宿主 `renderSdk` 校验与生成。不缓存失败结果，不改变工具参数校验 | 关闭后直接调用原 `renderSdk`；开关无需重启 |
| DeepSeek Harness / 流式分片让出 `streamYield` | 1.0.4 | 0.4.0-rc.1 | dsh-llm 流式事件（LLM 适配器输出） | 大量连续已解码分片按每 16 片且距上次让出满 8 ms 的节奏分批让出事件循环；不修改内容、不缓冲、不拆分单个超大块，保留取消信号处理 | 关闭后直接传递原来源流；开关无需重启 |
| 会话与历史传输 / 首屏历史智能分页 `historyOpen` | 1.0.5 | 0.4.0-rc.1 | dsh-api-session-controller 0.4.0-rc.1 | 首屏目标 4 MiB，保留完整消息组，较早内容可向上加载。 | 下次打开或重新订阅 |
| 会话与历史传输 / 历史翻页智能分页 `historyOlder` | 1.0.5 | 0.4.0-rc.1 | dsh-api-session-controller 0.4.0-rc.1 | 向上翻页时按 4 MiB 目标控制返回量，不改变缺口修复。 | 下次向上翻页 |
| 会话与历史传输 / 超大消息断线保护 `historyGuard` | 1.0.5 | 0.4.0-rc.1 | dsh-api-session-controller 0.4.0-rc.1 | 隔离超限的会话订阅，防止共享连接断开。建议同时开启首屏分页。 | 下次打开或重新订阅 |
| Live Compact SQLite / 历史构卡 `compactCards` | 1.0.0 | 0.4.0-rc.1 | Live Compact SQLite（当前验证 10.4.5；历史验证 10.3.5） | 单次选择内复用事件文本与整行索引；同一选择内缓存归一化匹配结果，长文本先用精确整行集合排除缺失行，再做原文边界匹配，保留原文语义与指令保护 | 下一次选择恢复原路径 |
| Live Compact SQLite / 模型路由 `compactRoutes` | 1.0.0 | 0.4.0-rc.1 | Live Compact SQLite（当前验证 10.4.5；历史验证 10.3.5） | 按需取值，10.3.8 起可跨请求复用路由字段。每次校验配置文件、组合层和条目变化，重载时失效。无法安全投影时回到原读取路径 | 下一次路由判断恢复原路径 |
| Live Compact SQLite / 预编译复用 `compactStorage` | 1.0.4 | 0.4.0-rc.1 | Live Compact SQLite 10.4.5 | 在同一 SQLite 连接内复用固定预编译语句。不减少 fsync，保留锁、事务与崩溃恢复语义，不跨请求保留凭据 | 下一次读取恢复原路径；需 SQLite 侧读取此开关 |
| 会话内存 / 复用活跃会话快照 `memoryCopy` | 1.1.1 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 读取单条事件时仅复制返回窗口，完整导出仍需复制全部返回内容。 | 无需重启 |
| 会话内存 / 冷会话读取排队 `memoryQueue` | 1.1.1 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 等待期间通过原生来源与修订检查的快照可直接返回，未命中仍按序执行。 | 无需重启 |
| 会话内存 / 按堆占用调整冷缓存 `memoryCache` | 1.1.1 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 低压力时最多保留 5 份快照，堆占用达到 50%、65%、75% 后依次降为 3、2、1 份。切换历史可能需要重读。 | 无需重启 |
| 会话内存 / 高内存时释放空闲快照 `memoryPressure` | 1.1.1 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 堆占用达到上限的 85% 时释放未使用的冷快照。下次读取可能较慢，不强制垃圾回收。 | 无需重启 |
| 会话内存 / 记录读取开销 `memoryStats` | 1.1.1 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 统计读取次数、最长耗时和进程堆变化，不记录正文。并发活动也会影响读数。 | 无需重启 |
| 会话内存 / 限制空闲快照内存 `memoryBudget` | 1.1.3 | 0.4.0-rc.1 | dsh-session-query-sqlite 0.4.0-rc.1 | 冷缓存估算超过 256 MiB 或超过 5 万条事件时，优先移出空闲至少 30 秒且无人使用的旧快照。再次打开可能需要读盘。 | 无需重启 |
| 会话列表与定位 / 合并同批列表扫描 `listBatch` | 1.1.4 | 0.4.0-rc.1 | dsh-session-persistence-jsonl 0.4.0-rc.1 | 同时请求列表时只扫描一次目录。扫描开始后新请求独立读取，不跨请求保留结果。 | 无需重启 |
| 会话列表与定位 / 并行读取列表目录 `listParallel` | 1.1.4 | 0.4.0-rc.1 | dsh-session-persistence-jsonl 0.4.0-rc.1 | 将默认扫描并发从 3 提升至 8。可能增加瞬时磁盘负载，非默认并发保持不变。 | 无需重启 |
| 会话列表与定位 / 并行定位冷会话 `statParallel` | 1.1.4 | 0.4.0-rc.1 | dsh-session-persistence-jsonl 0.4.0-rc.1 | 查询历史位置时每批最多检查 4 个项目。仍校验重复 ID 和目录格式，可能增加瞬时读盘。 | 无需重启 |
| 会话分叉 / 分叉内存保护 `forkGuard` | 1.1.6 | 0.4.0-rc.1 | Session Controller + JSONL v4 | 按父日志大小和事件数估算内存。余量不足时拒绝分叉，可能拦截原本能成功的请求。 | 无需重启 |
| 会话分叉 / 分叉流式写入 `forkStream` | 1.1.6 | 0.4.0-rc.1 | Session Controller + JSONL v4 | 分批编码和压缩继承事件，降低写入峰值。可能增加耗时和磁盘用量。 | 无需重启 |
| 会话分叉 / 限制同时分叉 `forkSingle` | 1.1.6 | 0.4.0-rc.1 | Session Controller + JSONL v4 | 同一 Host 一次仅允许一个会话分叉。其他分叉请求需稍后重试。 | 无需重启 |
| 会话分叉 / 分叉时让出主线程 `forkYield` | 1.1.6 | 0.4.0-rc.1 | Session Controller + JSONL v4 | 选定分叉位置后让其他任务运行。配合流式写入时每批也会让出，可能延长分叉时间。 | 无需重启 |
| 会话分叉 / 记录分叉开销 `forkStats` | 1.1.6 | 0.4.0-rc.1 | Session Controller + JSONL v4 | 统计成功、失败和拦截次数，显示最近一次未拦截分叉的事件、批次、耗时和进程堆采样峰值。 | 无需重启 |

## 会话分叉（1.1.6）

仅在 DSH 0.4.0-rc.1、0.4.0-rc.2、0.4.1-alpha.1 和 0.4.1-alpha.2 的原生 Session Controller 与 JSONL v4 上启用这些适配。使用内部方法，升级后若版本或接口不匹配则不挂载。各项默认关闭，保存后对下一次控制器分叉生效。普通追加和其他插件直接创建的会话不走这个入口。

- 保护先根据父文件估算，Zstandard 文件按 24 倍、未压缩按 4 倍预留。加载后按预计继承事件每条 16 KiB 再检查一次。两次各自额外保留 1 GiB 或堆上限的 20%，取较小值。系数是保守估算，可能拒绝能成功的请求，也无法保证不耗尽内存。早期切点也要先读取父日志。
- 同时限制开启时，已有分叉期间拒绝新请求，不积压队列。流式写入按 256 条或约 2 MiB 切批，单条事件不拆分。保留原生编码、压缩校验、锁、同步及原子发布。捕获写入失败时只清理本次临时文件，进程异常退出可能留下未发布文件。
- 只减少首次写入阶段的拼接与压缩峰值。父日志加载、事件快照和重放仍可能阻塞。让出主线程在规划后生效，启用流式写入时也会在批次之间生效。统计显示进程堆的阶段采样最大值，不代表分叉独占内存。

**Session forks** (DSH 0.4.0-rc.1, 0.4.0-rc.2, 0.4.1-alpha.1 and 0.4.1-alpha.2). Five opt-in controls cover estimated heap headroom, streamed atomic writes, concurrent fork rejection, event-loop yields and process heap samples. Guard estimates can over- or underestimate costs. Native loading, validation and snapshots still use memory.


## 会话列表与定位（1.1.4）

仅用于官方 JSONL 持久化服务。三个选项互相独立，默认关闭，保存后无需重启。
- 同批扫描只合并同一存储实例、实际扫描开始前到达的 list 调用。各调用分别获取待落盘记录，独立取消，全部取消才中止底层任务。扫描开始后不再接收新调用，完成后不留结果。控制器仍按每次请求的权限过滤，文件读取仍执行原生根目录和路径校验。
- 并行列表将原生共享扫描器从 3 路调整到 8 路，影响使用同一限制器的目录、头部和历史版本检查。已有其他并发值时不接管，关闭和卸载时仅恢复本插件仍持有的设置。磁盘拥挤时可单独关闭。
- 冷会话定位仅对 stat 元数据读取生效，每次最多一项查询按每批 4 个项目执行原生查找，其他同时到达的查询保留原路径。保留旧格式、相反编码和重复 ID 检查。不会缓存路径、文件内容或授权结论。
- 计数从挂载时开始。扫描次数只统计合并开关启用后的实际扫描，合并次数指加入已有批次的请求。并行定位次数不表示文件读取成功。
- 本版仍需枚举目录验证更新，不能消除单次全量扫描或保证消除主线程停顿。

Concurrent JSONL list requests share only discovery before it begins. Source checks, authorization and cancellation stay independent. Optional bounded parallel reads trade more concurrent I/O for lower latency.

## 会话内存（1.1.1 引入，1.1.8 更新）

仅在默认 SQLite 查询服务上启用，依赖 DSH 0.4.0-rc.1、0.4.0-rc.2、0.4.1-alpha.1 和 0.4.1-alpha.2 的内部方法和不可变事件契约。默认全部关闭，不按版本号切换。服务不可识别时保留宿主实现。

- 1.1.2 使用查询引擎自己的会话来源，保留调用时的事件切面。方法挂载失败会撤销本次安装的包装，卸载后被其他组件保留的旧包装只转发原方法。
- 活跃会话的 readEvent 和 readSession 在单次调用内借用只读快照。宿主仍执行窗口和日志校验、返回值复制。完整导出仍需一份完整副本。冷日志、追踪、全文搜索、列表和导出后的序列化开销不在此优化范围内。
- 1.1.3 仅在队列繁忙时让已有缓存的观察通过原生检查。失效时在真正打开日志前退出，进入队列后重新检查。
- 1.1.8 每 5 秒检查冷缓存。超过 5 万条事件或估算超过 256 MiB 时，按原生缓存顺序移出空闲至少 30 秒且无人使用的快照。估算失败的快照交由宿主管理。
- 每份不可变快照最多均匀抽取 64 条事件，最多访问 8192 个值，每条事件最多 256 个值、12 层嵌套。数组按下标最多抽取 32 项，二进制视图按字节长度计量。已抽中的样本全部计入，推算未抽中部分时剔除一个最大值，避免放大单条异常输出。文本每个 UTF-16 码元按 2 字节估算。稀疏大字段可能漏计，共享数据可能重复计入，软阈值不代表实际堆占用。
- 冷会话的 observeSession、readEvent 和 readSession 共用一个队列，先排队再核对持久化版本。同一调用链嵌套的冷读取可在外层完成前执行，其他请求按顺序等待。observeSession 和 readEvent 支持等待期间取消。宿主 readSession 仅接收会话 ID，无法取消。长时间读盘会延迟其他冷读取，已开始的操作不会因关闭开关而中断。
- 缓存容量和压力开关彼此独立。自适应容量从最多 5 份起，达到 V8 堆上限的 50%、65%、75% 时分别缩到 3、2、1 份，不超过宿主原配置。压力开关在 85% 时释放所有未使用的冷快照。回落到相应阈值以下超过 5 个百分点后逐档放宽，避免频繁重读。只开压力开关时，低压力下按宿主配置缓存。
- 原生淘汰、配置更新及每 5 秒检查一次。仍由宿主跳过在用或即将交付的快照。采样异常时停止主动收缩并显示状态未知。释放引用后由 V8 自行回收。关闭后恢复原生容量，移出的缓存按需重建。
- 六项会话内存优化全关时，查询与缓存方法保持原生，不启动缓存检查定时器。只开启统计、排队或快照复用时也不启动定时器。动态容量以官方 `preparedSessionCacheSize` 为上限，不会改写该设置。关闭优化无法恢复已经移出的空闲缓存，后续读取由官方服务重建。
- 读取统计仅存进程内，记录快照复用、排队与缓存移出次数，按方法累计调用数、错误数、最大事件数（不展开活跃观察）、最长总耗时（含等待）、最长排队、最长执行和最大堆净增量，各最大值可能来自不同调用。关闭后停止统计并隐藏数据，卸载后清空。打开设置或保存时获取快照。进程堆变化包含并发请求和 GC 的影响，不能用作单次分配或泄漏的证明。
- 不释放活跃会话，不修改历史、归档、访问控制、搜索库或 V8 参数。无法保证杜绝内存耗尽。

Live reads reuse immutable snapshots. Nested reads can proceed while unrelated cold reads queue. Full reads cannot be cancelled. Adaptive capacity drops from 5 to 3, 2 and 1 at 50%, 65% and 75% heap usage. The separate 85% pressure switch drops idle snapshots. Diagnostics never retain prompts or session IDs.

## 会话历史传输（1.0.5）

桌面 WebSocket 中继单条消息上限为 100 MiB。建议同时开启三项。在原生消息窗口内按 JSON 的 UTF-8 字节数选择连续后缀，保留游标、投影、流式基线和消息来源组。4 MiB 是目标值，完整组可更大。上翻只处理带 beforeSeq 和 turnWindow 的请求。不会修改日志、模型上下文、归档或缺口修复请求。

保护开关在会话实时订阅中预留 1 KiB 封装空间。若最小消息组、投影或单个增量仍过大，该订阅返回错误，不丢弃记录或伪造成功。单独启用保护时不会自动缩小窗口。普通小页先按 JSON 转义后的最大字节数判断，确定能放下就直接返回。其余页面仍精确序列化计量。首屏分页不减少磁盘日志大小。

依赖 sessionController.webController.follow 和 historyController.events，接口缺失时对应状态未知。升级后应检查运行状态。不要与独立 session-follow-window 同时挂载。

Session history: opt-in opening and backward pagination target 4 MiB per page. Oversized stream protection fails the affected subscription when an indivisible frame exceeds the relay budget. Stored events are unchanged.

## 接入条件与限制

- 适用于带有官方 `dsh-base` 与 `dsh-web-app` 的桌面 Web 配置。把本包放在官方组件之后。无需安装 Ghost Performance 监控插件。
- 1.1.7 恢复官方插件清单和 Timeline 语言服务，停止覆盖终端探测与网关背压参数。旧版 `inventory`、`timeline`、`terminal`、`gateway` 偏好不再生效，无需手动删除。请整包升级。移除旧版覆盖时网关可能重载并触发重连，如宿主提示重启，请在空闲时重启。
- 工具 SDK 缓存按字段顺序逐项比对，每个注册表只保留上次成功声明及其字段序列。命中无需拼接完整字符串键，随插件卸载释放。指纹读取失败或运行时不可用时直接走原路径；只有成功结果进入缓存，工具定义、Schema 或运行模式变化会触发重新生成。该优化只减少重复生成/校验成功结果的次数，不代替宿主对工具参数的校验。
- 流式分片让出只发生在已解码分片的边界，不改变模型输出内容，也不拆分超大的单个分片；是否让出取决于分片数量和距上次让出的时间，不按版本号判断。
- Live Compact 三项分别记录当前实例最近一次查询的开关值。尚未读取或保存后尚未读取新值时显示待确认。重新打开页面可刷新状态。`compactStorage` 由 SQLite 侧读取并复用预编译语句；不减少 fsync，旧版 SQLite 仍保留原有 `compactRoutes` 路径。查询记录和版本文本不能证明性能收益。

## 本地验证

在 Station 提供的 Node 24 环境中，将 `DSH_INSTALL_DIR` 指向 `@deepseek-ai/dsh` 的安装目录。项目直接使用宿主提供的依赖。

```sh
npm test
npm pack --ignore-scripts
```

自动化测试覆盖原生 Loader、设置表单、开关、官方组合、清单服务连续性、故障回退与原生历史重开。当前验证使用隔离环境，并非部署后的性能承诺。发布版请通过受信任的 GitHub 发行包安装。本地包仅用于测试。

## Live Compact 联测

直接使用 [SQLite 正式发行包](https://github.com/Ghost233/dsh-live-compact-sqlite/releases)。可用 `node adapters/verify.mjs <基线源码目录> <待测源码目录>` 对照构卡、路由行为和 SQLite 预编译开关。两个目录均需可解析对应的宿主依赖。待测目录还需提供 10.4.5 联测所用的 `bindCompactStorage` 和 `prepareStorageStatement` 接口。

## 许可

采用 [MIT 许可](LICENSE)。Live Compact 衍生实现保留原作者 Merkyor 的许可声明。
