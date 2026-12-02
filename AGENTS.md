# Agent instructions for this repository

## 这个仓库是什么

DSH 的本地记忆 bundle：一个 MCP 客户端配置 + 一个 Host 插件。Host 插件只在 `agent/pre-step` 做一次 `mem recall`，把相关记忆注入到当前用户消息之前；记忆的存储、索引、蒸馏仍由外部 Python kernel 负责。

## 上游来源与固定版本

| 上游 | 固定版本 | 许可 | 我们用了什么 |
|---|---|---|---|
| `tigerless-labs/agent-memory` | commit `2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7` | MIT | `mem` / `mem-mcp` / store 格式；不 vendor，不在本仓库改 Python |
| `drscrewdriver/dsh-prime-memory` | v0.29.9，commit `86f759059adecfe1ab966237e6f51c95e813e427` | MIT | 只参考 `agent/pre-step` 注入、去重、预算、槽位思路；**没有复制代码** |
| `JunNanLYS/dsh-layered-memory` | 未固定 | MIT | 分层记忆的设计链参考；**没有复制代码** |
| `TencentCloud/TencentDB-Agent-Memory` | 未固定 | 未验证 | 只作概念来源；**没有复制代码/prompt** |

固定版本的原因：上游 `agent-memory` 的 CLI JSON、store 路径和 MCP 工具名可能变化；升级前先对比 commit，再改 `lib/recall.js` 和测试。prime 只作设计参考，不需要跟版本，但每次借鉴新点时要在 `NOTICE` 里补一行。

## 本地改动

- `index.js`：Host 插件入口，只注册一个 `agent/pre-step` 监听器。
- `lib/recall.js`：CLI 调用、查询截断、结果过滤、预算、进程内去重、失败放行。
- `cordis.patch.yml`：MCP 行 + 本插件行；绝对路径是本机默认值。
- `test/recall.test.js`：不依赖 DSH/Python 的单元测试。
- `README.md` / `docs/DETAIL.md` / `NOTICE`：安装、行为边界、归属。

## 修改规则

- 保持 9 个 MCP 工具不变。不要为了“功能齐全”加图谱、房间、25 个工具、三写存储或 DRSC 硬依赖。
- 不要在 `agent/pre-step` 里做长任务；召回超时 1.5 秒，失败必须静默放行。
- 改写 decision 必须展开 `{ ...decision, messages }`，保留 `startsRequestSeries`。
- 不新增 session event type；不写会话日志；不启常驻进程。
- 不复制 prime 的源码、prompt、注释、工具描述；只按行为规格独立实现。
- 改预算/去重/查询逻辑时，先加测试再改实现；`node --test` 必须全绿。

## 同步上游的方法

1. 在 `/Users/tao/code/upstream/agent-memory` 拉取目标 commit，记录完整 SHA。
2. 用该 commit 的 `mem` 跑一次真实 `mem recall ... --json`，确认字段仍是 `hits[].name/abstract/type/status/score`。
3. 更新本文件的固定版本和 `NOTICE` 的审计版本。
4. `node --test`；再装到 DSH 做一次真实会话注入验证（不能只看单测）。
5. 如果上游改了 CLI 参数或 JSON，先在 `lib/recall.js` 适配并补回归测试，再提交。

## 已知限制

- 去重是内存 Map，DSH 重启后清空。
- 不做压缩感知；上下文压缩后已注入内容可能被清掉，但去重仍会压制到 TTL 到期。
- 子智能体默认跳过；父会话记忆不会自动带给子智能体。
- 只读召回；不负责写入、蒸馏、reasoner 配额。
- 没有设置面板；改配置直接改 `cordis.patch.yml`。
