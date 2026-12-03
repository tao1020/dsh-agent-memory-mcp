# 实现细节

## 结构

- **Host**（`index.js`）：注册 `agent/pre-step`、`/agent-memory/rpc` 和 `/agent-memory/v1`。
- **MCP**（`cordis.patch.yml` 的第一行）：启动 `mem-mcp`，提供 9 个记忆工具。
- **Client**（`client.js`）：注册 `settings.section`（id `agent-memory`，order 5）、`sidebar.panellist`（id `agent-memory`，order 7）和 `main`（key `agent-memory`）。
- **Python kernel**：`mem` / `mem-mcp`，不在本仓库。

## 自动召回

每个 `agent/pre-step`：

1. 先 `await next()`，不改变其他插件的顺序语义；
2. 只在 `decision.kind === 'enter'` 且本步有新的 user 消息时工作；
3. 跳过子智能体（`skipSubagents`）；
4. 取会话末尾最多 8 条消息，截到 2000 字符，调用 `mem recall <query> --json --limit 5`；
5. 过滤 `status !== active`、低分、重复、已注入的记录；
6. 最多 3 条，压进 1200 字符，生成一条 `<relevant-memories>` user 消息；
7. 用 `{ ...decision, messages: [injection, ...decision.messages] }` 返回，保留 `startsRequestSeries`。

去重是进程内 `Map`，按 agent + 记忆名记录，默认 15 分钟。召回失败、超时、空结果、CLI 不存在都返回原 decision。

## 设置页

Client 通过 `POST /agent-memory/rpc/<method>` 访问 Host：

| 方法 | 用途 |
|---|---|
| `status` | 索引/队列/MEMORY.md/模型/路径 |
| `settings-get` | 读公开设置 |
| `settings-set` | 保存设置、OpenCode key；key 只进 `secrets.json` |
| `test-connection` | `mem inspect --json` |
| `test-model` | `ctx.llm.stream` 最小请求 |
| `recall` | 直接跑一次 `mem recall` |
| `distill` | `mem distill --drain --max 3 --json` |

RPC 只允许 loopback Host 和同源 Origin；请求体上限 1MB；不额外开端口。

## 模型

- 默认：`ctx.get('agentDefaultModel').currentSelection()`。
- 覆盖：设置 `modelProvider` / `modelModel`。
- 调用：`ctx.llm.stream`；`GenerateOptions` 不含 apiKey/baseURL，凭证由 provider 插件管理。
- 可复用 `dsh-opencode-go`（付费）或 `dsh-opencode-free`（免费），不读它的 key。
- 桥：Host 在 `webServer` 注册 `/agent-memory/v1/chat/completions`，`auth:'anonymous'`，但 handler 自己只接受 loopback + `Authorization: Bearer <token>`；token 每次 apply 随机生成，写入 `~/.dsh/agent-memory/bridge.json`（0600）。
- 模型映射：请求 `opencode-go/<model>` → `dsh-opencode-go/<model>`，`opencode/<model>` → `dsh-opencode-free/<model>`；设置里的 provider/model 优先。
- 请求：`messages` 里的 system/developer 合并为 `system`，其余文本合并成一条 user 消息；支持 `max_tokens`/`temperature`；`stream:true` 返回 400。
- 响应：把 `ctx.llm.stream` 的 `text-delta` 聚合成 `choices[0].message.content`，`usage` 转成 `prompt_tokens/completion_tokens/total_tokens`。
- reasoner：`~/.local/bin/dsh-mem-reasoner` 每次请求读 `bridge.json`；桥成功直接返回，失败记录 `bridge unavailable` 后走免费 OpenCode CLI。worker 的 `endpoint` 仍是 `http://127.0.0.1:8777/v1`。

## OpenCode key

- 只存 `~/.dsh/agent-memory/secrets.json`，目录 0700、文件 0600。
- RPC 不返回 key，只返回 `opencodeKeySet`。
- 当前只供后续直连模式使用；DSH / OpenCode Go 路由由 DSH 凭据管理，不需要填这里。

## 失败行为

- 召回失败：静默放行，不阻塞用户 turn。
- RPC 失败：返回 `{ok:false,error}`，设置页显示错误，不改 recall 行为。
- `mem` 不存在：状态页显示“未找到”，自动召回跳过。
- 模型测试失败：只影响测试按钮，不影响自动召回。
- 桥失败：reasoner 回退免费 CLI；桥/CLI 都失败才返回 502。
- 桥 token 或 `bridge.json` 缺失：reasoner 跳过桥，直接免费 CLI。

## 验证

```bash
node --check index.js client.js lib/*.js
node --test
```

安装到 DSH 后：

1. 设置 → 记忆，确认路径和开关；
2. 新开一轮与已有记忆相关的问题，会话出现 `<relevant-memories>`；
3. 下一轮同一记忆不再出现；
4. 问无关问题，确认不硬塞；
5. 设置 → 模型 → 测试，确认 provider/model 与耗时。
6. 若要看桥：`ls -l ~/.dsh/agent-memory/bridge.json` 确认权限为 600，只读取其中的 `url` 字段；不要把 token 贴到聊天或日志。`curl` 该 URL 的 `/chat/completions` 应返回 401（无 token）或 200（带 token）。

## 归属

设计参考 `dsh-prime-memory` v0.29.9（MIT），未复制代码；kernel 是 `agent-memory`（MIT）。详见 `NOTICE` 和 `AGENTS.md`。
