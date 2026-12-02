# dsh-agent-memory-mcp

DSH 的本地记忆包：把 `agent-memory` 的 9 个 MCP 工具和“每轮自动召回注入”放在同一个 Host bundle 里。

它不复制 `dsh-prime-memory` 的图谱、房间、25 个工具或三写存储；只吸收一个关键行为：**在有新用户输入的那一步开始前，用本地 `mem recall` 查一次，把最多 3 条相关记忆作为一条可见的 `<relevant-memories>` 消息放在用户消息前**。

## 组成

| 部分 | 作用 |
|---|---|
| `@deepseek-ai/dsh-mcp-client` | 启动 `mem-mcp`，向模型提供 9 个显式工具：`memory_recall/read/record/correct/supersede/delete/trace/merge/feedback` |
| `agent-memory-recall` | 本仓库的 Host 插件；只听 `agent/pre-step`，不常驻、不扫会话、不新增工具 |
| Python kernel | `tigerless-labs/agent-memory` 的 `mem` / `mem-mcp`，仍由它负责记录、索引、蒸馏和存储 |

## 安装

前置条件：

- DSH `>=0.2.1-rc.5`，Node `>=22.16.0`；
- 本地有 `agent-memory` 的 Python 虚拟环境，`mem` 和 `mem-mcp` 可执行；
- 记忆库已经存在，例如 `/Users/tao/agent-memory-store`。

在 DSH 里用 `plugin_manager install_bundle` 指向本目录（绝对路径）。这是本地 link 安装，不需要 npm 发布。

`cordis.patch.yml` 里是本机默认路径；换机器或换库时只改这一处：

```yaml
config:
  command: /path/to/agent-memory/.venv/bin/mem
  store: /path/to/agent-memory-store
```

`command` 和 `store` 必须与你自己的 kernel 一致；`mem-mcp` 的路径在同一个 patch 的 MCP 行里。

安装后重启 DSH，打开一次新会话，确认：

1. 工具列表里仍有 `mcp__memory__*` 9 个工具；
2. 问一个和已有记忆有关的问题，会话里出现一条 `<relevant-memories>` 的 user 消息；
3. 同一会话紧接的下一轮没有重复注入同一条记忆。

如果第 2 步没有出现：

- 用 `plugin_manager list_bundles` 确认本 bundle 是 `enabled:true`、`installed:true`；
- 用 `plugin_manager list_plugins` 确认 `agent-memory-recall` 是 `fiberPhase:"active"`；没有这一行就完全退出 DSH 再打开，普通页面刷新不会挂载新的 Host 插件；
- 手动跑一次 `mem recall "最近在做什么" --json --limit 3`，确认 CLI 本身有结果；CLI 失败时插件会静默放行，不会报错打断对话。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `command` | `mem` | `mem` CLI 绝对路径；patch 里必须写绝对路径 |
| `store` | 空 | 设置 `AGENT_MEMORY_STORE`；空则沿用进程环境 |
| `timeoutMs` | `1500` | 单次召回超时；失败静默跳过，不阻塞对话 |
| `limit` | `5` | 向 CLI 请求的候选数 |
| `maxItems` | `3` | 最多注入几条 |
| `maxChars` | `1200` | 整条注入消息的字符预算 |
| `maxQueryChars` | `2000` | 查询文本截断长度 |
| `minScore` | `1` | 低于该分数的候选丢弃 |
| `dedupeTtlMs` | `900000` | 同一 agent 已注入记忆的压制时间；`0` 关闭去重 |
| `skipSubagents` | `true` | 子智能体会话不注入，避免重复 |
| `tailMessages` | `8` | 查询只取会话末尾 N 条消息 |
| `sourceKind` | `plugin:agent-memory` | 注入消息的署名 |

## 行为边界

- 只在 `agent/pre-step` 返回 `kind: 'enter'` 且本步包含新的用户消息时工作；纯工具步不查。
- 先 `await next()`，再展开 `decision` 改写 `messages`，保留 `startsRequestSeries`；不劫持其他监听器。
- 召回失败、CLI 缺失、JSON 损坏、超时、空结果都直接放行原 decision。
- 只读 `mem recall`，不写记忆、不启动 HTTP、不访问网络。
- 去重是进程内 Map，DSH 重启后清空；这是有意的，重启后重新注入一次可以接受。
- 不解决“模型不调用 `memory_recall`”之外的写入/蒸馏问题；写入仍由 `dsh-memory-sync` 和 `dsh-mem-reasoner` 负责。

## 开发

```bash
node --test
```

测试不依赖 DSH、不依赖 Python；`createRecallHandler` 可以注入假 `recall`，覆盖注入、去重、失败放行、子智能体跳过和预算截断。

## 上游与许可

- kernel：`tigerless-labs/agent-memory`，MIT，本地固定 commit `2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7`；
- 设计参考：`drscrewdriver/dsh-prime-memory` v0.29.9，MIT，commit `86f759059adecfe1ab966237e6f51c95e813e427`；只参考 pre-step 注入、去重和预算思路，未复制代码；
- 设计链：`JunNanLYS/dsh-layered-memory`，MIT；`TencentCloud/TencentDB-Agent-Memory` 只作概念来源，许可证未验证，未复制代码。

详见 [NOTICE](NOTICE) 和 [AGENTS.md](AGENTS.md)。
