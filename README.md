# dsh-agent-memory-mcp

DSH（DeepSeek Harness）的本地长期记忆插件。打开侧栏的“记忆”即可搜索记忆、查看整理进度和调整自动召回。模型仍可使用原来的 9 个 MCP 工具。

> 执行命令前先看第一个词，区分检查和变更。从源码安装时需要先构建 Rust 模块，再完全退出并重开 DSH。已有记忆库无需迁移。

它把两件事放在一个可安装的插件里：

- `agent-memory-recall`：Host 插件，在 `agent/pre-step` 用本地 `mem recall` 取少量相关记忆，放在当前用户消息之前；
- `agent-memory-mcp`：MCP 客户端，启动 `mem-mcp`，向模型提供 `memory_recall/read/record/correct/supersede/delete/trace/merge/feedback`。

记忆的存储、索引、蒸馏仍由外部 Python kernel `tigerless-labs/agent-memory` 负责；本仓库不复制它的内核，也不复制 `dsh-prime-memory` 的源码。UI/设置页只参考其交互设计（见 [NOTICE](NOTICE)）。

## 功能

| 功能 | 说明 |
|---|---|
| 自动召回 | 只在新用户消息的 step 注入；最多 3 条 / 1200 字符；1.5 秒超时；失败静默放行；event 类记忆降权、其余带相对时间 |
| 去重 | 按会话、记忆库、命令和实际注入的版本去重，默认 15 分钟；子智能体默认跳过 |
| 可视化入口 | 左侧栏“记忆”直接打开完整面板；同一面板也挂在“设置 → 记忆” |
| 设置面板 | 开关、预算、超时、store/命令路径、文档地址 |
| 状态面板 | 索引大小、待确认建议、活跃写入任务、MEMORY.md、连接状态 |
| 记忆体检 | 快速体检只查 Dream 状态。点击“计算提案”才统计索引、同名文件和提案，不参与定时刷新 |
| 手动操作 | 搜索长期记忆、测试连接、整理会话（只处理蒸馏任务） |
| 整理模型 | 在下拉框中选择 DSH 已接入的模型，或使用自定义 OpenAI 兼容 API |
| 多 Key 轮换 | 仅用于自定义 API。遇到 401、403、429 或 5xx 时，自动尝试下一个 Key |
| 模型桥 | Host 在本机同端口提供 OpenAI 兼容 `/agent-memory/v1/chat/completions`；reasoner 优先走桥，桥失败直接报错；只有桥文件缺失才回退免费 OpenCode |
| API Key 安全 | 多个 Key 只存本机 `~/.dsh/agent-memory/secrets.json`（0600），页面只显示脱敏值 |

“待确认建议”来自 `.state/pending`，与“体检”中的合并、取代、摘要复核提案不同。“写入队列”只统计活跃任务。已完成和已取消的任务作为历史记录保留，不必重复整理。

## 检查连接和设置

1. 打开“记忆 → 设置”，核对 `mem` 命令和记忆库目录。修改过路径时，先保存或撤销，再点“测试连接”。测试只运行 `mem --help` 并读取索引，显示有效记忆数和耗时，不调用模型。
2. 在“概览 → 搜索长期记忆”输入关键词，按回车。结果显示在搜索框下方。面板会区分“没有命中”和“命中后被过滤”。搜索不调用整理模型。
3. 查看写入队列和历史任务。环图只统计历史任务，目录不可读时显示“—”。切到后台后暂停刷新。点“整理会话”前核对模型，整理会把会话内容发给它。路径未保存时不能整理。
4. 调整召回参数后点保存。数值超出范围时，面板会定位到第一个错误字段，保留其他修改。去重窗口填 `0` 可关闭去重。
5. 多个窗口同时修改模型时，旧草稿不能覆盖新设置。先复制需要保留的内容，再点“撤销模型修改”，按最新配置重新编辑。其他页面的草稿不受影响。更换自定义 API 地址后，如需复用密钥，请核对地址和密钥列表再勾选确认。列表有变化或使用旧版面板时，请刷新后重新确认。

## DSH 0.4.0-rc.1 适配

- 只查询本步从队列取出、且其他插件仍允许进入本步的用户消息。审批、摘要和插件补充的上下文不参与查询。侧聊和回退会话使用自己的记忆去重记录，子智能体默认跳过。
- DSH 压缩成功后，只有被替换掉的记忆才能提前再次出现。插件不会因为压缩而查询或重发记忆；下次有新问题且仍然匹配时才会注入。未收到完整压缩事件时，仍按原来的时间窗口去重。

## DSH 0.4.0-alpha.2 适配与改进

- 路径草稿会记住开始编辑时的命令和记忆库。其他窗口先改过路径时，旧草稿不能覆盖新值。刷新后点“撤销路径修改”，只放弃路径草稿，再按需修改。
- 自动召回先过滤常见的跨行密码、带签名的链接和命令行凭据。主题词能拼回整条问题时，插件会少记一个词。只有一个标识符的问题可能没有追问提示。
- 密钥备注先检查再限长，避免在面板或报错中显示密钥。直连轮换合计最多等待 5 分钟，系统时间回拨不会延长等待。

## 0.7.0 的变化

- 首条摘要太长时，如果开头匹配问题，插件先保留预览，给短条留出空间，再用剩余预算补全首条。省略号表示内容不完整。
- 同一会话和库在 30 秒内重放同一消息时，插件跳过已完成的相同查询，包括空结果。失败可以重试。去重窗口更短时沿用短窗口，设为 0 可关闭。
- 检索时过滤混入问题的 `<relevant-memories>` 块。自动追问只用同库的近期主题词，不拼接历史问题原文。
- 其他实例改过模型或密钥时，旧实例拒绝保存，请重启旧实例后再操作。手动整理前，直连模式也会检查本机模型桥是否属于当前实例。

## 升级到 0.9.1 和回退

在 DSH 0.4.1-alpha.1 上卸载插件时，插件会取消正在进行的自动召回，不再把迟到的结果插入当前对话。用户的请求会继续执行。

继续使用原来的 `mem`、`mem-mcp` 和记忆库，无需重建索引、导入或整理会话。建议先暂停写入，完整备份记忆库（包括隐藏目录），另行保管本机配置。按下方安装步骤构建并重启，核对库路径，搜索一条熟悉的记忆。需要回退时，切回原插件版本并重启，不要用备份覆盖可能已有新写入的库。

- **自动召回**：提取当前用户问题，跳过简单确认、围栏代码和常见凭据。追问可引用同一会话、同一库内最近 15 分钟的主题词（最多 12 个），不保存聊天记录。优先展示标题或摘要与提问匹配的记忆，去掉重复内容。概览中的计数从本次插件启动起累计。
- **隐私**：切换记忆库或命令会清空面板检索词和结果。插件过滤常见凭据和网址中的查询参数，但无法识别所有秘密。内核可能把命中的查询写入访问记录，包括面板测试。请勿输入密钥或敏感正文。测试模型和整理可能请求已配置的模型服务。
- **体检**：只读索引统计可能落后于文件。索引按名称计数，多个文件同名不等于内容相同。面板只报告多出的文件数，不自动删除、合并或重命名。提案计算最长等待 90 秒，失败不影响其他统计。
- **配置保护**：损坏的设置或密钥文件不会被覆盖。插件暂停自动召回，修复文件后重启。保存冲突时先刷新；如异常退出留下 `.write.lock`，先确认所有相关 DSH 进程已退出，再检查锁文件。整理前，服务端会核对面板显示的目标和所选 DSH 模型。

## 组成

| 文件/部分 | 作用 |
|---|---|
| `index.js` | Host 入口：`agent/pre-step` + 注册同源 RPC |
| `src/lib.rs`、`lib/native.js` | Node-API 入口。Rust 在 Host 进程内运行，不另开服务 |
| `src/query.rs`、`src/recall.rs`、`src/recall/` | 脱敏、追问、排序、预算、版本去重和压缩事件处理 |
| `src/process.rs`、`src/rpc.rs`、`src/health.rs` | 子进程管理、同源和目标校验、只读体检、手动整理 |
| `src/settings.rs`、`src/settings/`、`src/private_file.rs` | 设置和密钥校验、加锁、原子写入、队列统计 |
| `src/model.rs`、`src/model/`、`src/http.rs` | 模型路由、流式文本收集、直连 API、密钥轮换、模型桥鉴权和归属检查 |
| `lib/` | 连接 DSH 回调、原始消息对象、宿主分词器、请求流和取消信号 |
| `client.js` | Client bundle：`settings.section` + `sidebar.panellist` + `main`，纯 React + 主题变量 |
| `cordis.patch.yml` | MCP 行 + Host 行；本机默认路径 |
| Python kernel | `mem` / `mem-mcp`；不在本仓库内 |

## 安装

前置：

- DSH `^0.3.0-rc.4 || ^0.4.0-alpha.1`（含 `0.4.0-rc.1` 和 `0.4.1-alpha.1`），Node.js 22.16.0 或更高版本；
- 从源码构建需要 Rust 1.85 或更高版本、Cargo 和 C 工具链（macOS 使用 Xcode 命令行工具，Linux 使用 GCC 或 Clang）；
- 本地有 `agent-memory` Python venv，`mem` 和 `mem-mcp` 可执行；
- 记忆库存在，例如 `~/agent-memory-store`。

在插件根目录构建。命令按 `Cargo.lock` 锁定的版本编译，成功后替换当前平台的原生模块，不修改记忆库。切回旧源码后可重新构建。

```bash
npm run build
```

首次安装时，在 DSH 插件管理器中用源码目录的绝对路径安装本地 bundle。已链接同一目录的实例不用重装。如果还有其他自动召回插件，先停用重复的功能，必要时可重新启用。

换系统、处理器架构或更新 Rust 代码后，需在目标机器重新构建。缺少匹配的原生模块时，Host 会提示构建，不会切回旧 JavaScript 实现。

Host 插件改动需要**完全重启 DSH**（不是刷新页面）。重启后：

1. 左侧栏点“记忆”，或设置 → 记忆，确认“自动召回开启”、store/命令存在；
2. 新开一轮对话，问一个已有记忆相关的问题；
3. 会话中出现一条来源为 `plugin:agent-memory` 的 `<relevant-memories>` 消息；
4. 同一会话下一轮不应重复注入同一条。

排查：`plugin_manager list_plugins` 里应出现 `agent-memory-recall` 且 `fiberPhase:"active"`；没有就退出 DSH 再打开。若 Host 已 active 但侧栏仍无“记忆”，检查 Client bundle 是否加载、DSH 控制台是否有 `client-modules` 报错，再按一次 unlag 的刷新。

## 设置

设置页写入 `~/.dsh/agent-memory/settings.json`；bundle patch 只作为初始默认值。字段：

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 自动召回总开关 |
| `command` | 自动检测 | 推荐填写 `mem` 绝对路径。只填命令名时，按 DSH 进程的 `PATH` 查找 |
| `store` | 自动检测 | 设置 `AGENT_MEMORY_STORE` |
| `timeoutMs` | `1500` | 自动召回最多 1500 毫秒，测试召回最多 10000 毫秒 |
| `limit` | `5` | 向 CLI 请求的候选数 |
| `maxItems` | `3` | 最多注入条数（1–5） |
| `maxChars` | `1200` | 整条注入消息预算（200–4000） |
| `maxQueryChars` | `2000` | 查询文本截断 |
| `minScore` | `1` | 低于分数的候选丢弃 |
| `dedupeTtlMs` | `900000` | 同一 agent 去重窗口；`0` 关闭 |
| `skipSubagents` | `true` | 子智能体不注入 |
| `deprioritizeEvents` | `true` | 关键词匹配程度相同时，优先展示非 event 记忆 |
| `relativeTime` | `true` | 注入时给非 event 记忆标相对时间 |
| `tailMessages` | `8` | 兼容旧版查询辅助函数。自动召回不回看未标明记忆库的消息 |
| `dshRoute` | `null` | 选中 DSH 模型后保存 `provider` 和 `model`。`null` 表示自定义 API |
| `modelBaseUrl` | OpenCode Go chat-completions | 自定义 API 地址；默认 `https://opencode.ai/inference/go/openai/v1` |
| `modelModel` | `deepseek-v4.1-flash` | 发送给端点的模型名 |
| `docsUrl` | 本仓库 README | 设置页“打开文档” |

## 模型

打开“记忆 → 模型”，选择模型，点击“保存模型设置”，再点“测试模型”。测试只发送一条要求回复 OK 的短消息，不整理真实会话。切换整理模型不会修改聊天或标题模型。

- **DSH 模型**：下拉框与标题模型共用目录。已接入的 Codex、DeepSeek 等按服务商分组。插件沿用 DSH 登录，不读取服务商凭据。缺少模型时，检查 DSH 登录并点击“刷新模型”。模型失效时，插件会报错，不会自动改用其他服务。
- **自定义 API**：升级后保留原来的地址、模型和密钥。选择“自定义 API”可以切回。仅这种方式需要在插件中添加 Key。直连默认使用 OpenCode Go，按顺序轮换 Key。更换地址时，只有确认新地址可信，才可勾选复用密钥。
- **生效范围**：通过本机桥整理时，所选服务会收到会话材料。外部内核另配端点、绕过桥时不受这个选择控制。测试模型成功不代表外部整理进程已连接到桥。
- **桥接**：Host 在 DSH 的 Web 端口注册 `/agent-memory/v1/chat/completions`，只接受本机请求并校验随机令牌。令牌写入 `~/.dsh/agent-memory/bridge.json`（0600）。请求体中的模型名不能覆盖已保存的选择。
- **边界**：Python worker 仍向 `127.0.0.1:8777` 的 reasoner 发请求；reasoner 先读 `bridge.json` 走桥。桥存在但失败时直接返回错误，不再偷偷用免费 OpenCode；只有 `bridge.json` 不存在（插件未加载/禁用）才回退免费 CLI。桥不支持 `stream:true`；`mem` 的 text 模式不使用 streaming。

### 可选依赖

| 依赖 | 是否必需 | 没有它时 |
| --- | --- | --- |
| `dsh-opencode-go` | 否 | 可以选择其他 DSH 模型，或继续使用自定义 API |
| `opencode` CLI | 否 | reasoner 不启用免费兜底；桥和独立 Key 仍可用 |
| Python `mem` / `mem-mcp` | 是 | 没有本地记忆内核，插件只能显示空面板 |
| 本地 store | 是 | 首次启动可创建空 store，但需要 `mem` 初始化 |

DSH 模型选择需要宿主提供 `modelController.catalog()` 和 `llm.prepareCall()`。旧宿主缺少这些接口时，仍可使用自定义 API。

## 行为边界

- 只在 `agent/pre-step` 的 `kind:'enter'` 且本步有新的 user 消息时工作；纯工具步不查。
- 先 `await next()`，再展开 `{ ...decision, messages }`，保留 `startsRequestSeries`。
- 召回失败、CLI 缺失、JSON 损坏、超时、空结果都返回原 decision。
- 只读 `mem recall`；`整理` 按钮才会调用 `mem distill --drain`。
- 去重记录只留在宿主进程内存中，重启清空。
- 不新增 session event type、不写会话日志、不扫 `~/.dsh/sessions`、不启额外端口；模型桥复用 DSH web 端口。
- 不搬 prime 的图谱/房间/25 工具/三写存储/DRSC 硬依赖。

## 开发

先检查格式和 JavaScript 语法：

```bash
cargo fmt --check
npm run check
```

运行 `cargo clippy --locked --all-targets -- -D warnings` 和 `cargo test --locked` 检查 Rust。用临时的 `DSH_HOME` 和 `AGENT_MEMORY_STORE` 运行 `npm test`。测试和 `npm pack` 都使用优化版，构建脚本会先用当前 Node.js 试加载，成功后才替换本地模块。安装包不包含测试用的模拟服务。

测试覆盖：召回注入/去重/失败放行/子智能体/预算打包/event 降权/相对时间、设置 round-trip 与 secret 脱敏、多 Key 轮换/失败切换、RPC 同源校验与体检聚合（含单命令失败降级）、Client 注册、模型桥的请求解析/独立客户端/鉴权。

## 上游与许可

- kernel：`tigerless-labs/agent-memory`，MIT，固定 commit `2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7`；
- UI/交互设计参考：`drscrewdriver/dsh-prime-memory` v0.29.9，MIT，commit `86f759059adecfe1ab966237e6f51c95e813e427`；只参考 slot、RPC、设置页和模型路由的做法，未复制源码；
- 设计链：`JunNanLYS/dsh-layered-memory`，MIT；
- 分层注入/相对时间/体检面板的设计参考：`cortexkit/magic-context` 0.36.x，MIT，未复制源码；
- `TencentCloud/TencentDB-Agent-Memory` 只作概念来源，许可证未验证，未复制代码。

详见 [NOTICE](NOTICE) 和 [AGENTS.md](AGENTS.md)。
