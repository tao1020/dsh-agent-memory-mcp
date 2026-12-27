# Agent instructions for this repository

## 这个仓库是什么

DSH 的本地记忆 bundle：MCP 客户端 + Host 自动召回 + Client 设置/状态面板。Host 只在 `agent/pre-step` 做一次 `mem recall`；存储、索引、蒸馏仍由外部 Python kernel 负责。

## 上游来源与固定版本

| 上游 | 固定版本 | 许可 | 我们用了什么 |
|---|---|---|---|
| `tigerless-labs/agent-memory` | commit `2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7` | MIT | `mem` / `mem-mcp` / store 格式；不 vendor，不在本仓库改 Python |
| `drscrewdriver/dsh-prime-memory` | v0.29.9，commit `86f759059adecfe1ab966237e6f51c95e813e427` | MIT | 参考 Client slot、同源 RPC、设置页、模型路由的**做法**；**没有复制源码/prompt/注释** |
| `JunNanLYS/dsh-layered-memory` | 未固定 | MIT | 分层记忆设计链参考；没有复制代码 |
| `cortexkit/magic-context` | 0.36.x，未固定 | MIT | 分层注入、相对时间、体检面板的**做法**参考；没有复制源码/prompt/注释 |
| `TencentCloud/TencentDB-Agent-Memory` | 未固定 | 未验证 | 只作概念来源；没有复制代码/prompt |

固定版本的原因：上游 `agent-memory` 的 CLI JSON、store 路径和 MCP 工具名可能变化；升级前先对比 commit，再改 `src/recall.rs`、`src/settings.rs` 和测试。prime 只作设计参考；每次借鉴新点要在 `NOTICE` 补一行。

## 本地改动

- `index.js`：Host 入口；`inject=['webServer']`，注册 `agent/pre-step`、`session/event`、`/agent-memory/rpc` 和 `/agent-memory/v1`。
- `src/lib.rs`、`lib/native.js`：Rust 和 Node-API 入口。`lib/` 负责注册回调、投影宿主对象、分词、接入请求流和取消信号，不再维护另一套业务规则。
- `src/query.rs`、`src/recall.rs`、`src/recall/`、`src/process.rs`：清洗查询、召回、预算、去重和子进程管理。
- `src/settings.rs`、`src/settings/`、`src/private_file.rs`：设置、密钥、私有文件和状态统计。
- `src/rpc.rs`、`src/health.rs`：同源校验、目标检查、只读体检和整理。
- `src/model.rs`、`src/model/`、`src/http.rs`：模型桥、DSH 模型路由、直连请求、多 Key 轮换和错误分类。
- `client.js`：Client bundle；注册 `settings.section`（id `agent-memory`，order 5）、`sidebar.panellist`（id `agent-memory`，order 7）和 `main`（key `agent-memory`）；三处共用 `Panel`，保证侧栏和设置都能打开；不 import `@deepseek-ai/dsh-client-ui-primitives`。
- `cordis.patch.yml`：MCP 行 + Host 行；绝对路径是本机默认值。
- `test/`、`test-support/`：隔离测试和模拟传输，不随安装包分发。`npm test` 先构建并试加载优化版；本地链接使用前运行 `npm run build`，完全退出再重开 DSH。
- `README.md` / `docs/DETAIL.md` / `NOTICE`：安装、设置、行为边界、归属。

## 修改规则

- 保持 9 个 MCP 工具不变。不要加图谱、房间、25 个工具、三写存储或 DRSC 硬依赖。
- 不要在 `agent/pre-step` 里做长任务；召回超时 1.5 秒，失败必须静默放行。
- 改写 decision 必须展开 `{ ...decision, messages }`，保留 `startsRequestSeries`。
- 不新增 session event type；不写会话日志；不启常驻进程；不扫 `~/.dsh/sessions`。
- Client 只用主题变量 `--dsw-alias-*`；自绘 SVG/div；不要 import Harness client 包。
- 设置页只通过 `/agent-memory/rpc/*` 读写；RPC 必须保留 Host/Origin 同源校验；secret 只能进 `secrets.json`（0600），不能进 settings、日志或响应。
- 用户选择 DSH 模型时，按需通过 `ctx.get('llm')` 调用指定服务商和模型。不要硬依赖 `llm`，不要读取、复制或硬编码服务商凭据。失败时不要切换服务。
- 没有选择 DSH 模型的旧配置继续使用 `src/model/direct.rs` 直连。仅直连需要用户 Key；多个 Key 按列表顺序轮换，401/403/408/409/425/429/5xx/网络错误自动切下一个，400 不轮换。
- `dsh-opencode-go` 不是依赖，也不需要安装；没有它时本插件仍可用自己的 Key 工作。
- 模型桥必须保持 loopback-only、`auth:'anonymous'` + 随机 token、1MB body 上限；`bridge.json` 0600，不能把 token 写日志或返回页面。
- 桥只支持非流式 `chat/completions`；如需 streaming，先补 SSE 和取消/断连测试，不要直接把 `stream:true` 当成功。
- 不复制 prime 的源码、prompt、注释、工具描述；只按行为规格独立实现。
- 改预算/去重/查询/设置逻辑时，先加测试再改实现；`node --test` 必须全绿。
- `health` 只读、必须容错：任一命令失败只丢该段并写进 `errors`，不能整条 RPC 报错。不要调用会同步索引和重写摘要的 `mem inspect`。`mem proposals` 可能耗时几十秒，禁止放进快速体检、20 秒自动刷新或 `agent/pre-step`。
- 召回新增布尔设置（`deprioritizeEvents`、`relativeTime`）默认 `true`，用 `!== false` 归一化；注入行超过预算时跳过当前候选继续找更短的，别退回“一条长的挡掉全部”。

- 0.7.0 参考 Prime Memory 0.36.6 的单条预算和 DSH Magic Context 0.1.2 的消息去重与查询清理。不得缓存查询原文。跨库追问不能回填旧问题；写锁内校验模型和密钥，手动整理前校验模型桥归属。

## 同步上游的方法

1. 在 `/Users/tao/code/upstream/agent-memory` 拉取目标 commit，记录完整 SHA。
2. 用该 commit 的 `mem` 跑一次真实 `mem recall ... --json`，确认字段仍是 `hits[].name/abstract/type/status/score`。
3. 更新本文件的固定版本和 `NOTICE` 的审计版本。
4. 通过 `cargo test --locked` 和 `npm test` 后构建优化版；再装到 DSH 做一次真实会话注入验证（不能只看单测）。
5. 如果上游改了 CLI 参数或 JSON，先补回归测试，再适配 `src/recall.rs`、`src/process.rs` 和 `src/health.rs`。

## 已知限制

- 去重记录保存在 Rust 内存中，DSH 重启后清空。
- 仅跟踪每个会话最近 128 条实时注入消息的压缩替换。缺少成对的摘要与替换事件时，仍按 TTL 去重。
- 子智能体默认不独立召回；通过原生 fork 继承的历史可能已包含父会话记忆。
- 只读召回；`整理` 才会触发 `mem distill`，实际蒸馏仍由外部 reasoner 执行。
- 本插件不做会话扫描、不做后台定时；`dsh-memory-sync`/launchd 仍在插件外。
- Python worker 仍向 `127.0.0.1:8777` 发请求；reasoner 优先走桥；桥存在但失败时直接报错，只有 `bridge.json` 不存在（插件未加载）才回退免费 OpenCode CLI。
- 桥依赖 Host 的 webServer；DSH 未启动或 Host 未 active 时，`bridge.json` 不存在，reasoner 自动回退。
- Client 注册设置分节、侧栏入口和 main 面板；没有图谱或独立管理页。
