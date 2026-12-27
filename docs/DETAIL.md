# 实现细节

## 结构

- **Host**（`index.js`）：注册 `agent/pre-step`、`session/event`、`/agent-memory/rpc` 和 `/agent-memory/v1`。
- **Rust 核心**（`src/lib.rs`）：通过 Node-API 8 在 Host 进程内运行。负责查询策略、去重、子进程、只读 SQLite 查询、配置与密钥、请求校验和模型调用策略。不增加常驻进程或端口。
- **JavaScript 接入层**（`lib/`）：只把本次操作需要的字段传给 Rust。宿主消息、会话对象、`Intl.Segmenter`、请求流、`AbortSignal` 和 DSH 模型回调留在 JavaScript。每个召回监听器使用独立的 Rust 状态，每次异步调用使用独立的取消信号。
- **MCP**（`cordis.patch.yml` 的第一行）：启动 `mem-mcp`，提供 9 个记忆工具。
- **Client**（`client.js`）：注册 `settings.section`（id `agent-memory`，order 5）、`sidebar.panellist`（id `agent-memory`，order 7）和 `main`（key `agent-memory`）。
- **Python kernel**：`mem` / `mem-mcp`，不在本仓库。

## 自动召回

每个 `agent/pre-step`：

1. 先 `await next()`，不改变其他插件的顺序语义；
2. 只在 `decision.kind === 'enter'` 且本步有新的用户消息时工作。宿主提供回合和步骤编号时，按消息 ID 核对本步领取和最终放行的用户消息，只使用放行后的文字；
3. `skipSubagents` 默认跳过子智能体。侧聊和回退会话不因带有父会话 ID 而跳过。旧版缺少来源时，保留原判断；
4. 清理本步用户文本，长问题保留首尾，默认最多 2000 字符。调用 `mem recall --json --limit 5 -- <query>`；
5. 优先展示名称或摘要匹配关键词的记忆。同分时按 `deprioritizeEvents` 降低事件优先级。跳过失效、低分、重复、已注入且未更新的记录；
6. 最多 3 条，压进 1200 字符；预算不够时跳过当前候选继续找更短的，一条都放不下才回退到截断版；`relativeTime` 打开时非 event 记忆带相对时间（`[fact · 3 天前]`），event 不加（abstract 本身已带日期）；生成一条 `<relevant-memories>` user 消息；
7. 用 `{ ...decision, messages: [injection, ...decision.messages] }` 返回，保留 `startsRequestSeries`。

追问只在会话、记忆库和命令都相同时复用近期主题词。插件只记录实际注入版本的指纹，默认 15 分钟内不重复注入，内容更新后可以再次出现。类型标签无效或超过 32 个字符时，插件改用 `memory`，给摘要留出空间。

`session/event` 只跟踪本次运行在每个会话最近注入的 128 条消息。收到 `compaction/summary` 和紧随其后的对应替换消息时，按 `shadowedSeqs` 解除被替换版本的去重。不会重读会话、改写历史、清空其他记忆或主动查询。失败的压缩和单纯重放原消息不会触发补发。

自动召回最多等待 1.5 秒。即使子进程未及时退出，插件也会放行当前请求并释放并发名额。概览中的失败次数包含超时，用户取消算作跳过。

自动召回和面板测试使用相同的查询清理逻辑。插件先合并命令续行，再过滤常见的跨行认证头、令牌参数、含用户信息的网址和签名参数。匹配网址时不会从长串标识符的每个点号或连字符后重新扫描。清理规则不能识别所有秘密，命中查询可能进入内核的访问记录，请勿粘贴凭据。

### 长摘要与重复消息

首条预览参考 Prime Memory 的单条预算。多条候选且允许注入多条时，首条最多先用正文预算的一半。只有预览里命中关键词才保留它。短条装入后，再把可用空间还给首条。截断不拆开 UTF-16 代理对。

参考 DSH Magic Context，查询前过滤历史记忆块。进程内最多保存 256 个已完成查询的指纹，不缓存查询原文。指纹包括库、会话、命令、用户消息 ID 和查询内容。窗口取 30 秒和去重设置中的较小值。失败、取消或缺少会话或消息 ID 时不记录。

保存设置或增删密钥时，插件在写锁内核对磁盘上的记忆库、命令、模型和密钥。其他实例改过这些配置时，旧实例拒绝写入，请重启后核对。手动整理前，两种模型模式都要核对本机桥归属。检查不约束绕过桥的外部进程。

## 设置页

“概览”先显示搜索框和结果，再显示队列和历史任务。路径默认折叠。布局跟随面板可用宽度切换，窄栏不依赖浏览器窗口宽度。Client 通过 `POST /agent-memory/rpc/<method>` 访问 Host：

| 方法 | 用途 |
|---|---|
| `status` | 索引/队列/MEMORY.md/模型/路径 |
| `settings-get` | 读公开设置 |
| `settings-set` | 保存设置，不接收密钥。路径草稿附带首次编辑时的 `expectedStore` 和 `expectedCommand`，模型草稿附带首次编辑时的 `expectedRoute`。目标不同则返回 409 |
| `keys-list` | 列出脱敏 Key、数量、当前模型配置 |
| `key-add` / `key-remove` | 追加/删除 Key；key 只进 `secrets.json` |
| `test-connection` | `mem --help` 和只读 SQLite 统计，返回索引总数、有效数和失效数 |
| `health` | 快速模式只读 `dream-status`；点击“计算提案”才只读查询 SQLite 索引并执行 `proposals`。失败只影响该项 |
| `models` | 按需读取标题模型使用的 DSH 目录，只返回服务商与模型的 ID、名称和部分加载失败标记 |
| `test-model` | 向已保存的模型发送固定测试文本。仅自定义 API 需要插件 Key |
| `recall` | 面板发送 `expectedStore` 和 `expectedCommand`。目标不符时返回 409，不执行检索。旧客户端可省略这两个字段 |
| `distill` | 需传入面板的 `expectedStore` 和 `expectedCommand`，匹配才执行 `mem distill --drain --max 3 --json`。返回处理的任务数，不是新增记忆数 |

RPC 只允许本机 Host 和同源 Origin，不额外开端口。RPC 和模型桥只接收 JSON 对象。请求体超过 1 MiB 返回 413，上传超过 15 秒返回 408。插件卸载时两个入口同时停止接单，取消未读完的请求和排队中的写入，等待已开始的写入和整理结束后再清理桥接文件。

页面可见时每 20 秒刷新一次状态。多个面板同时查询同一库时，共享正在进行的目录扫描，不共享命令和模型信息。队列目录不存在按空队列处理；无法读取目录或检查文件时显示未知。体检、测试连接和测试召回在执行前核对面板提供的库和命令，返回前再次核对当前目标。中途切库返回 409，不显示旧结果。旧客户端仍可省略这两个字段。

更换自定义 API 地址并复用已有密钥时，面板发送确认过的地址 `confirmKeyReuse` 和按显示顺序排列的公开 ID 列表 `expectedKeyIds`，不发送密钥内容。保存时如果列表已变更，或旧版面板只确认了地址，Host 返回 409。请刷新页面、核对列表后重新确认。

## 模型

- DSH 模型：打开模型页或点击“刷新模型”时，Host 查询 `modelController.catalog()`。设置只记录 `dshRoute` 中的服务商和模型 ID。测试与手动整理会核对 `expectedRoute`。插件用 `llm.prepareCall()` 调用所选模型，遇到错误、中断或缺失模型时停止，不会切换服务。只返回完整的正文。
- 自定义 API：`dshRoute` 为空时，`src/model/direct.rs` 决定轮换顺序，`src/http.rs` 通过 `reqwest` 和 `rustls` 访问用户配置的地址。支持 `NODE_EXTRA_CA_CERTS`，拒绝重定向。以下地址和密钥只用于这种模式。
- 默认端点：`https://opencode.ai/inference/go/openai/v1`；默认模型 `deepseek-v4.1-flash`。用户可在设置里改 Base URL/模型。
- Key：最多 20 个，按列表顺序轮换。遇到 401、403、408、409、425、429、5xx 或网络错误时尝试下一个；遇到 400 则停止。直连请求总计最多等待 5 分钟。配置多个 Key 时，每个最多等待 150 秒。调用方可以提前取消。
- 桥：Host 在 `webServer` 注册 `/agent-memory/v1/chat/completions`，`auth:'anonymous'`，但 handler 自己只接受 loopback + `Authorization: Bearer <token>`；token 每次 apply 随机生成，写入 `~/.dsh/agent-memory/bridge.json`（0600）。
- 桥文件归属：macOS 和 Linux 上，发布和清理共用父目录锁。旧实例必须在锁内重新核对地址和令牌，不能删除新实例发布的桥文件。
- 模型名：本机桥使用已保存的模型，不允许外部请求覆盖。绕过桥的外部进程不受此设置控制。
- 请求：`messages` 里的 system/developer 合并为 `system`，其余文本合并成一条 user 消息；支持 `max_tokens`/`temperature`；`stream:true` 返回 400。
- 响应：自定义 API 的解压后响应体和 DSH 模型累计正文分别以 4 MiB 为上限。自定义 API 在正文、模型名或结束原因中原样返回已配置的密钥时，插件拒绝该响应，不换密钥重试。取消直连请求时，插件同时停止读取响应流。
- reasoner：`~/.local/bin/dsh-mem-reasoner` 每次请求读 `bridge.json`；桥成功直接返回。桥存在但失败时返回 502，不再用免费 OpenCode；只有 `bridge.json` 不存在（插件未加载/禁用）才走免费 CLI。worker 的 `endpoint` 仍是 `http://127.0.0.1:8777/v1`。

## 自定义 API 密钥

- 只存 `~/.dsh/agent-memory/secrets.json`，目录 0700、文件 0600。
- 多 Key 存为 `keys:[{id,label,key,createdAt}]`；兼容旧单 Key，读取时不重写。
- RPC 只返回 `id`、`label`、`masked` 和 `createdAt`。保存前对照新旧密钥清理备注，再限制为 80 个字符。旧备注在第 80 个字符截断时，也会检查末尾是否含至少 8 个字符的密钥前缀。不要把密钥粘贴到备注里。
- Key 只用于插件直连，不写入 settings、日志、bridge 响应或聊天。

## 失败行为

- 召回失败：静默放行，不阻塞用户 turn。
- RPC 失败：返回 `{ok:false,error}`，设置页显示错误，不改 recall 行为。
- `mem` 不存在或没有执行权限：状态页显示“未找到或不可执行”，自动召回失败时放行。
- 模型测试失败不影响自动召回。页面提示检查 DSH 登录或自定义 API 配置，不显示服务端响应正文。
- 桥失败：reasoner 直接返回 502；只有桥文件不存在（插件未加载）才回退免费 CLI。
- 桥 token 或 `bridge.json` 缺失：reasoner 跳过桥，直接免费 CLI。

## 验证

按 [开发步骤](../README.md#开发) 检查代码。测试用临时目录、模拟命令和本机回环 HTTP 服务，不需要真实记忆或服务商密钥。`npm test` 先构建并试加载优化版，再运行 `node --test`。

安装到 DSH 后：

1. 完全退出再重开 DSH。在侧栏和设置中分别打开“记忆”，确认路径和开关。在窄栏、宽栏和深浅主题下检查搜索、结果、队列和错误提示；
2. 新开一轮与已有记忆相关的问题，会话出现 `<relevant-memories>`；
3. 下一轮同一记忆不再出现；
4. 问无关问题，确认不硬塞；
5. 在“记忆 → 模型”中选择 DSH 模型并保存，确认无需额外密钥即可测试。切回自定义 API 时，核对原地址和模型。
6. 若要看桥：`ls -l ~/.dsh/agent-memory/bridge.json` 确认权限为 600，只读取其中的 `url` 字段；不要把 token 贴到聊天或日志。`curl` 该 URL 的 `/chat/completions` 应返回 401（无 token）或 200（带 token）。

## 归属

设计参考 `dsh-prime-memory` v0.29.9（MIT），未复制代码；kernel 是 `agent-memory`（MIT）。详见 `NOTICE` 和 `AGENTS.md`。
