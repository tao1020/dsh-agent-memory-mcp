# 记忆自动召回

## 它做什么

在 DSH 的每个 `agent/pre-step`：

1. 先让原 decision 通过（`await next()`），不改变其他插件的顺序语义；
2. 只在本步包含新的用户消息时工作；
3. 取会话末尾最多 8 条消息，截到 2000 字符，调用 `mem recall <query> --json --limit 5`；
4. 过滤 `status != active`、低分、重复、已注入的记录；
5. 最多取 3 条，压进 1200 字符，生成一条 `<relevant-memories>` 的 user 消息；
6. 用 `{ ...decision, messages: [injection, ...decision.messages] }` 返回，保留 `startsRequestSeries`。

## 它不做什么

- 不写记忆、不蒸馏、不启动 HTTP、不扫会话文件；
- 不新增 MCP 工具，也不改 9 个工具的名字；
- 不做图谱、房间、场景/画像、DRSC 会话检索；
- 不做跨 agent 去重；子智能体默认跳过；
- 不感知上下文压缩，TTL 内不会因为压缩而重新注入。

## 失败行为

`mem` 不存在、超时、返回非 JSON、索引损坏、空结果：一律返回原 decision，不向用户报错。召回是 best-effort，不能阻塞对话。

## 验证

```bash
node --test
```

安装到 DSH 后，用一个和已有记忆有关的问题验证：会话里出现 `<relevant-memories>`，下一轮同一记忆不再出现；再问一个无关问题，确认不会硬塞记忆。

## 归属

设计参考 `dsh-prime-memory` v0.29.9（MIT），未复制代码；kernel 是 `agent-memory`（MIT）。详见仓库根目录 `NOTICE` 和 `AGENTS.md`。
