# dsh-agent-memory-mcp

DSH（DeepSeek Harness）的本地长期记忆 bundle：**每轮自动召回注入 + 设置/状态面板 + 9 个显式 MCP 记忆工具**。

它把两件事放在一个可安装的插件里：

- `agent-memory-recall`：Host 插件，在 `agent/pre-step` 用本地 `mem recall` 取少量相关记忆，放在当前用户消息之前；
- `agent-memory-mcp`：MCP 客户端，启动 `mem-mcp`，向模型提供 `memory_recall/read/record/correct/supersede/delete/trace/merge/feedback`。

记忆的存储、索引、蒸馏仍由外部 Python kernel `tigerless-labs/agent-memory` 负责；本仓库不复制它的内核，也不复制 `dsh-prime-memory` 的源码。UI/设置页只参考其交互设计（见 [NOTICE](NOTICE)）。

## 功能

| 功能 | 说明 |
|---|---|
| 自动召回 | 只在新用户消息的 step 注入；最多 3 条 / 1200 字符；1.5 秒超时；失败静默放行；event 类记忆降权、其余带相对时间 |
| 去重 | 同一 agent 内按记忆名抑制 15 分钟；子智能体默认跳过 |
| 可视化入口 | 左侧栏“记忆”直接打开完整面板；同一面板也挂在“设置 → 记忆” |
| 设置面板 | 开关、预算、超时、store/命令路径、文档地址 |
| 状态面板 | 索引大小、待确认建议、活跃写入任务、MEMORY.md、连接状态 |
| 记忆体检 | 直接读 `mem proposals`/`inspect`/`dream-status`：提案按类型分组、失效记忆数、Dream 状态；提案命令约 8 秒，按需加载，不进 20 秒轮询 |
| 手动操作 | 测试召回、测试连接、整理会话（只处理蒸馏任务） |
| 独立模型 API | 插件自己直连 OpenAI 兼容端点，不经过 DSH provider；必须在设置里填至少一个 Key |
| 多 Key 轮换 | 按列表顺序轮换；401/403/429/5xx 自动切下一个 Key；全部失败才报错 |
| 模型桥 | Host 在本机同端口提供 OpenAI 兼容 `/agent-memory/v1/chat/completions`；reasoner 优先走桥，桥失败直接报错；只有桥文件缺失才回退免费 OpenCode |
| API Key 安全 | 多个 Key 只存本机 `~/.dsh/agent-memory/secrets.json`（0600），页面只显示脱敏值 |

状态面板里的“待确认建议”来自 `.state/pending`，不是 kernel 的提案队列；“写入队列”只统计活跃的 write-job，`succeeded`/`cancelled` 是保留的历史记录，不会自动消失。真实的 `mem proposals` 积压（合并/取代/摘要复核）在“体检”标签页，点开才加载。

## 组成

| 文件/部分 | 作用 |
|---|---|
| `index.js` | Host 入口：`agent/pre-step` + 注册同源 RPC |
| `lib/recall.js` | CLI 调用、查询截断、结果过滤、预算、去重、失败放行 |
| `lib/settings.js` | 默认值、路径检测、设置/secret 持久化、状态统计 |
| `lib/rpc.js` | `/agent-memory/rpc/*`：状态、设置、测试、体检、召回、整理 |
| `lib/model-client.js` | 独立 OpenAI 兼容客户端；多 Key 轮换、超时、错误分类；不读 DSH 凭据 |
| `lib/bridge.js` | loopback-only OpenAI 兼容桥；调用上面的独立客户端；`bridge.json`（0600） |
| `client.js` | Client bundle：`settings.section` + `sidebar.panellist` + `main`，纯 React + 主题变量 |
| `cordis.patch.yml` | MCP 行 + Host 行；本机默认路径 |
| Python kernel | `mem` / `mem-mcp`；不在本仓库内 |

## 安装

前置：

- DSH `>=0.2.1-rc.5`，Node `>=22.16.0`；
- 本地有 `agent-memory` Python venv，`mem` 和 `mem-mcp` 可执行；
- 记忆库存在，例如 `~/agent-memory-store`。

```bash
# 1) 让 DSH 识别 bundle（绝对路径）
#    在 DSH 里执行 plugin_manager install_bundle /Users/tao/code/dsh-agent-memory-mcp

# 2) 如果装过 dsh-prime-memory，先停用/卸载它，避免双份注入
#    plugin_manager set_bundle dsh-prime-memory enabled:false
#    plugin_manager remove_bundle dsh-prime-memory
```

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
| `command` | 自动检测 | `mem` 绝对路径；检测顺序见 `lib/settings.js` |
| `store` | 自动检测 | 设置 `AGENT_MEMORY_STORE` |
| `timeoutMs` | `1500` | 单次召回超时，失败静默跳过 |
| `limit` | `5` | 向 CLI 请求的候选数 |
| `maxItems` | `3` | 最多注入条数（1–5） |
| `maxChars` | `1200` | 整条注入消息预算（200–4000） |
| `maxQueryChars` | `2000` | 查询文本截断 |
| `minScore` | `1` | 低于分数的候选丢弃 |
| `dedupeTtlMs` | `900000` | 同一 agent 去重窗口；`0` 关闭 |
| `skipSubagents` | `true` | 子智能体不注入 |
| `deprioritizeEvents` | `true` | event 类记忆排在规则/事实之后，避免流水账挤掉结论 |
| `relativeTime` | `true` | 注入时给非 event 记忆标相对时间 |
| `tailMessages` | `8` | 查询只取会话末尾 N 条 |
| `modelBaseUrl` | OpenCode Go chat-completions | 独立模型端点；默认 `https://opencode.ai/inference/go/openai/v1` |
| `modelModel` | `deepseek-v4.1-flash` | 发送给端点的模型名 |
| `docsUrl` | 本仓库 README | 设置页“打开文档” |

## 模型

- **完全独立**：`lib/model-client.js` 直接 `POST <modelBaseUrl>/chat/completions`，带 `Authorization: Bearer <key>` 和随机 `x-opencode-session`；不经过 `ctx.llm`，也不读取 `dsh-opencode-go` 的凭据。
- **必须填 Key**：至少一个 Key 才能测试模型或蒸馏。Key 按列表顺序轮换；401/403/408/409/425/429/5xx/网络错误会自动尝试下一个，400 等请求错误不会浪费其他 Key。
- **默认端点**：OpenCode Go 的 `https://opencode.ai/inference/go/openai/v1`；模型默认 `deepseek-v4.1-flash`。填完整的 `/chat/completions` 地址也会自动去掉后缀。
- **桥接**：Host 在同一个 DSH web 端口注册 `/agent-memory/v1/chat/completions`，只接受 loopback + 随机 token；token 写在 `~/.dsh/agent-memory/bridge.json`（0600）。桥用独立客户端，因此 `mem` 的蒸馏也走用户填的 Key。
- `mem` 的 `executor.model = "opencode-go/deepseek-v4.1-flash"` 只作为模型名使用；桥会去掉 `opencode-go/` 前缀，实际请求 `deepseek-v4.1-flash`。
- **边界**：Python worker 仍向 `127.0.0.1:8777` 的 reasoner 发请求；reasoner 先读 `bridge.json` 走桥。桥存在但失败时直接返回错误，不再偷偷用免费 OpenCode；只有 `bridge.json` 不存在（插件未加载/禁用）才回退免费 CLI。桥不支持 `stream:true`；`mem` 的 text 模式不使用 streaming。

### 可选依赖

| 依赖 | 是否必需 | 没有它时 |
| --- | --- | --- |
| `dsh-opencode-go` | 否 | 本插件完全不需要它；模型只走自己的 Key |
| `opencode` CLI | 否 | reasoner 不启用免费兜底；桥和独立 Key 仍可用 |
| Python `mem` / `mem-mcp` | 是 | 没有本地记忆内核，插件只能显示空面板 |
| 本地 store | 是 | 首次启动可创建空 store，但需要 `mem` 初始化 |

本插件不把 `dsh-opencode-go` 写进依赖，也不读它的 key。模型桥只调用 `lib/model-client.js`，由用户填写的 Key 直接访问配置的 OpenAI 兼容端点。

## 行为边界

- 只在 `agent/pre-step` 的 `kind:'enter'` 且本步有新的 user 消息时工作；纯工具步不查。
- 先 `await next()`，再展开 `{ ...decision, messages }`，保留 `startsRequestSeries`。
- 召回失败、CLI 缺失、JSON 损坏、超时、空结果都返回原 decision。
- 只读 `mem recall`；`整理` 按钮才会调用 `mem distill --drain`。
- 去重是进程内 Map，重启清空。
- 不新增 session event type、不写会话日志、不扫 `~/.dsh/sessions`、不启额外端口；模型桥复用 DSH web 端口。
- 不搬 prime 的图谱/房间/25 工具/三写存储/DRSC 硬依赖。

## 开发

```bash
node --check index.js
node --test
```

测试覆盖：召回注入/去重/失败放行/子智能体/预算打包/event 降权/相对时间、设置 round-trip 与 secret 脱敏、多 Key 轮换/失败切换、RPC 同源校验与体检聚合（含单命令失败降级）、Client 注册、模型桥的请求解析/独立客户端/鉴权。

## 上游与许可

- kernel：`tigerless-labs/agent-memory`，MIT，固定 commit `2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7`；
- UI/交互设计参考：`drscrewdriver/dsh-prime-memory` v0.29.9，MIT，commit `86f759059adecfe1ab966237e6f51c95e813e427`；只参考 slot、RPC、设置页和模型路由的做法，未复制源码；
- 设计链：`JunNanLYS/dsh-layered-memory`，MIT；
- 分层注入/相对时间/体检面板的设计参考：`cortexkit/magic-context` 0.36.x，MIT，未复制源码；
- `TencentCloud/TencentDB-Agent-Memory` 只作概念来源，许可证未验证，未复制代码。

详见 [NOTICE](NOTICE) 和 [AGENTS.md](AGENTS.md)。
