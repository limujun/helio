# helio

> 一个最小、可读的 TypeScript agent harness。

从 0 手写，用来搞明白 agent loop、tool calling、streaming、session、context compaction 到底是怎么长出来的。

## 现在有什么

| 文件 | 说明 |
|---|---|
| `src/types.ts` | 消息、工具、流事件、loop 的全部数据形状，先读这个 |
| `src/mock-provider.ts` | 按剧本吐事件的假模型，测试用 |
| `src/agent-loop.ts` | 主循环：请求 → 工具 → 再请求，直到模型不再要工具 |
| `test/agent-loop.test.ts` | 行为契约，先红后绿 |
| `src/providers/openai.ts` | OpenAI 兼容 provider（SSE 流式 + tool_calls 拼接） |
| `src/tools/` | 内置工具：read / write / edit / bash，截断落盘和路径边界 |
| `src/session.ts` | append-only 的 JSONL 会话树（消息 + 分支 + 压缩记录） |
| `src/compaction.ts` | 上下文压缩：token 阈值、切点、摘要、回填 |
| `src/cli.ts` | demo：默认 mock，给 prompt 就走真模型 |

## 快速开始

需要 Node >= 22.18（原生跑 `.ts`，不需要 tsx/ts-node）。

```bash
npm install
npm test        # 行为契约，全绿
npm run demo    # 带一次工具调用的 mock demo

# 真模型（OpenAI 兼容：DeepSeek / Qwen / vLLM / Ollama）
export OPENAI_API_KEY=sk-...
# 可选：HELIO_MODEL、HELIO_BASE_URL
node src/cli.ts "读一下 package.json，告诉我这个项目干什么的"

# 带会话持久化：每次跑完把新消息追加到 JSONL，下次接着聊
node src/cli.ts --session .helio/session.jsonl "继续刚才的话题"

# 带压缩：窗口调小一点就能看到它触发（默认 128000）
node src/cli.ts --session .helio/session.jsonl --context-window 4000 "继续"
```

## v0 的契约

- 一轮 = 调一次 `provider.stream()`，`steps` = 调用次数
- 收完一轮：把 `text_delta` 拼成 `text`，把 `tool_call` 收进同一个 `assistant` message
- 有 `tool_call` 就执行工具，每个结果单独作为一条 `role: "tool"` 的 message 追加，`callId` 对上
- 工具不存在、或执行抛错：不中断，回 `isError: true` 的 `tool_result`
- 没有 `tool_call`：结束，返回 `finalText`、`messages`、`steps`
- `steps` 超过 `maxSteps`（默认 8）：抛 `MaxStepsError`

## 路线图

- **v0** 单轮 tool loop ✅
- **v1** 真实 provider（OpenAI 兼容）+ 真流式 ✅
- **v2** session 持久化 + 分支 ✅
- **v3** context compaction ✅
- **v4** 工具层：read / write / edit / bash + 截断落盘 + 路径边界 ✅
- **v5** 中止：AbortSignal 传到 provider 和工具 ✅

## v1 的契约

- `openaiProvider` 实现 `Provider`，SSE 来一片吐一片 `text_delta`
- `tool_call` 的 arguments 是增量切片，攒齐后 parse 成一个完整事件再吐
- 历史回放：assistant 的 `tool_call` → `tool_calls`，`tool_result` → `role: "tool"`
- fetch 失败、SSE error、参数非法 JSON 一律抛异常（由 CLI 兜底打印）

## v2 的契约

- 会话是 append-only 的 JSONL，一条记录一个 `{id, parentId, timestamp, message}`
- 它天然是一棵树：`messages()` 从 activeLeaf 往根走，反转后就是当前分支
- `fork(entryId)` 把 activeLeaf 挪回历史节点，之后的 `append` 就是一条新分支
- 原文一条不删：分支、回溯都不需要复制历史

## v3 的契约

- 阈值：`估算 token > contextWindow - reserveTokens` 就压
- 切点从尾部往前累加，够 `keepRecentTokens` 就停，然后前滚到 user 消息 —— 不切开 tool_call / tool_result
- 摘要调一次 provider（不带 tools），模板化输出 Goal / Constraints / Progress / Key Decisions / Next Steps / Critical Context
- 压完不是删消息，而是往 session 里追加一条 `{type: "compaction", summary, firstKeptEntryId, tokensBefore}`
- `session.messages()` 投影成：摘要（合成一条 user 消息）+ 保留区间；原文仍在 JSONL 里

## v4 的契约

- 工具：`read`（带行号、offset/limit）、`write`（整文件）、`edit`（唯一匹配，支持 replaceAll）、`bash`（合并 stdout/stderr）
- 路径边界：一律解析到工作区内，越界（`..` 或绝对路径指向外面）抛错；工具抛的错由 loop 转成 `isError` 的 tool_result
- 截断：`read` 按行和字节截断并提示范围；`bash` 超长保留头尾，完整输出写到临时文件并把路径告诉模型
- `bash` 默认 30s 超时；非零退出码和超时都会变成 `isError`

## 中止的契约

- `runAgent`、`provider.stream`、`tool.execute` 接收同一个 `AbortSignal`
- 四个检查点：请求前（什么都不加）/ 流式中（丢弃不完整的 assistant）/ 工具前（补 isError 结果）/ 工具中（工具自己中断，补结果）
- 已进入历史的 tool_call 一定配一条 tool_result
- 中止返回 `{ aborted: true }`，不抛异常；CLI 里 Ctrl-C 触发一次 abort，第二次强退

## 不做的事

不追求功能多，只追求读得懂。每一个设计决定都要能对着代码说清楚。
