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
| `src/cli.ts` | 一个能跑的最小 demo |

## 快速开始

需要 Node >= 22.18（原生跑 `.ts`，不需要 tsx/ts-node）。

```bash
npm install
npm test        # 行为契约，全绿
npm run demo    # 带一次工具调用的 demo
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
- v1 真实 provider（OpenAI 兼容 / Anthropic 兼容）+ 真流式
- v2 session 持久化 + 分支
- v3 context compaction

## 不做的事

不追求功能多，只追求读得懂。每一个设计决定都要能对着代码说清楚。
