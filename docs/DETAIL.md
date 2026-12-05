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
5. 过滤 `status !== active`、低分、重复、已注入的记录；`deprioritizeEvents` 打开时 event 类排到最后，组内保持 kernel 原序；
6. 最多 3 条，压进 1200 字符；预算不够时跳过当前候选继续找更短的，一条都放不下才回退到截断版；`relativeTime` 打开时非 event 记忆带相对时间（`[fact · 3 天前]`），event 不加（abstract 本身已带日期）；生成一条 `<relevant-memories>` user 消息；
7. 用 `{ ...decision, messages: [injection, ...decision.messages] }` 返回，保留 `startsRequestSeries`。

去重是进程内 `Map`，按 agent + 记忆名记录，默认 15 分钟。召回失败、超时、空结果、CLI 不存在都返回原 decision。

## 设置页

Client 通过 `POST /agent-memory/rpc/<method>` 访问 Host：

| 方法 | 用途 |
|---|---|
| `status` | 索引/队列/MEMORY.md/模型/路径 |
| `settings-get` | 读公开设置 |
| `settings-set` | 保存设置；不接收 key |
| `keys-list` | 列出脱敏 Key、数量、当前模型配置 |
| `key-add` / `key-remove` | 追加/删除 Key；key 只进 `secrets.json` |
| `test-connection` | `mem inspect --json`，返回 `total`/`active`/`invalid` |
| `health` | 并行跑 `inspect`/`proposals`/`dream-status`，任一失败只丢该段并写进 `errors` |
| `test-model` | 独立模型客户端最小请求（至少 1 个 Key） |
| `recall` | 直接跑一次 `mem recall` |
| `distill` | `mem distill --drain --max 3 --json` |

RPC 只允许 loopback Host 和同源 Origin；请求体上限 1MB；不额外开端口。

## 模型

- 完全独立：`lib/model-client.js` 直接 `POST <modelBaseUrl>/chat/completions`，带 `Authorization: Bearer <key>` 和随机 `x-opencode-session`；不经过 `ctx.llm`，不读 DSH 凭据。
- 默认端点：`https://opencode.ai/inference/go/openai/v1`；默认模型 `deepseek-v4.1-flash`。用户可在设置里改 Base URL/模型。
- Key：最多 20 个，按列表顺序轮换；401/403/408/409/425/429/5xx/网络错误自动切下一个；400 等请求错误不轮换；没有 Key 时测试/蒸馏直接报错。
- 桥：Host 在 `webServer` 注册 `/agent-memory/v1/chat/completions`，`auth:'anonymous'`，但 handler 自己只接受 loopback + `Authorization: Bearer <token>`；token 每次 apply 随机生成，写入 `~/.dsh/agent-memory/bridge.json`（0600）。
- 模型名：去掉 `opencode-go/`、`dsh-opencode-go/`、`opencode/`、`dsh-opencode-free/` 前缀；请求体里的 `model` 只是名称。
- 请求：`messages` 里的 system/developer 合并为 `system`，其余文本合并成一条 user 消息；支持 `max_tokens`/`temperature`；`stream:true` 返回 400。
- 响应：把独立客户端的 `choices[0].message.content` 和 `usage` 转成 OpenAI 结构；桥不返回 Key。
- reasoner：`~/.local/bin/dsh-mem-reasoner` 每次请求读 `bridge.json`；桥成功直接返回。桥存在但失败时返回 502，不再用免费 OpenCode；只有 `bridge.json` 不存在（插件未加载/禁用）才走免费 CLI。worker 的 `endpoint` 仍是 `http://127.0.0.1:8777/v1`。

## OpenCode key

- 只存 `~/.dsh/agent-memory/secrets.json`，目录 0700、文件 0600。
- 多 Key 存为 `keys:[{id,label,key,createdAt}]`；旧单 Key 会自动迁移。
- RPC 不返回 key，只返回 `id`/`label`/`masked`/`createdAt`。
- Key 只用于插件直连，不写入 settings、日志、bridge 响应或聊天。

## 失败行为

- 召回失败：静默放行，不阻塞用户 turn。
- RPC 失败：返回 `{ok:false,error}`，设置页显示错误，不改 recall 行为。
- `mem` 不存在：状态页显示“未找到”，自动召回跳过。
- 模型测试失败：只影响测试按钮/蒸馏，不影响自动召回；错误会显示第几个 Key、HTTP 状态或网络错误。
- 桥失败：reasoner 直接返回 502；只有桥文件不存在（插件未加载）才回退免费 CLI。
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
5. 设置 → 模型 → 测试，确认 Base URL、模型、Key 与耗时。
6. 若要看桥：`ls -l ~/.dsh/agent-memory/bridge.json` 确认权限为 600，只读取其中的 `url` 字段；不要把 token 贴到聊天或日志。`curl` 该 URL 的 `/chat/completions` 应返回 401（无 token）或 200（带 token）。

## 归属

设计参考 `dsh-prime-memory` v0.29.9（MIT），未复制代码；kernel 是 `agent-memory`（MIT）。详见 `NOTICE` 和 `AGENTS.md`。
