import type {
  ContentBlock,
  LoopOptions,
  LoopResult,
  Message,
  Provider,
  StreamEvent,
  Tool,
  ToolCallBlock,
  ToolResultBlock,
} from "./types.ts";

export class MaxStepsError extends Error {
  readonly steps: number;

  constructor(steps: number) {
    super(`agent loop exceeded maxSteps (${steps})`);
    this.name = "MaxStepsError";
    this.steps = steps;
  }
}

/** 执行一个 tool_call，永远返回一个 tool_result：失败也是数据，不往外抛。 */
async function executeTool(
  call: ToolCallBlock,
  tools: Tool[],
  signal?: AbortSignal,
): Promise<ToolResultBlock> {
  const tool = tools.find((t) => t.name === call.name);
  if (!tool) {
    return {
      type: "tool_result",
      callId: call.id,
      name: call.name,
      content: `unknown tool: ${call.name}`,
      isError: true,
    };
  }
  try {
    const content = await tool.execute(call.args, signal);
    return { type: "tool_result", callId: call.id, name: call.name, content: String(content) };
  } catch (err) {
    return {
      type: "tool_result",
      callId: call.id,
      name: call.name,
      content: signal?.aborted ? "Operation aborted" : err instanceof Error ? err.message : String(err),
      isError: true,
    };
  }
}

function abortedResult(call: ToolCallBlock): ToolResultBlock {
  return {
    type: "tool_result",
    callId: call.id,
    name: call.name,
    content: "Operation aborted",
    isError: true,
  };
}

/**
 * helio 的核心：一个极小的 tool-calling agent loop。
 *
 * 每一轮：请求一次 provider → 收文本和 tool_call → 有工具就执行、回灌结果 → 再请求。
 * 直到某一轮没有 tool_call，把最后一次 assistant 的文本作为 finalText 返回。
 *
 * 中止（signal）：在四个检查点停下，且保证已经进入历史的 tool_call 都有 tool_result。
 *   1. 请求前：什么都不加，直接返回
 *   2. 流式中：丢弃这一轮不完整的 assistant
 *   3. assistant 完整写入、工具执行前：不执行，给每个 call 补 isError 结果
 *   4. 工具执行中：工具自己收 signal 中断，结果记 isError，剩余 call 同样补结果，不再请求
 */
export async function runAgent(messages: Message[], options: LoopOptions): Promise<LoopResult> {
  const { provider, tools = [], maxSteps = 8, onEvent, signal } = options;

  // 不原地改调用方的数组：新开一份历史，入参消息原样带进来
  const history: Message[] = messages.map((m) => ({ role: m.role, content: [...m.content] }));

  let steps = 0;
  let finalText = "";

  while (true) {
    if (signal?.aborted) return { messages: history, finalText, steps, aborted: true };
    if (steps >= maxSteps) throw new MaxStepsError(steps);

    steps += 1;

    // 收一轮：文本拼成一个 text block，tool_call 每个一个 block，保持事件顺序
    let text = "";
    const toolCalls: ToolCallBlock[] = [];
    let completed = false;

    // 传一份数组快照：provider 记录下来的是"当时看到的历史"
    try {
      for await (const event of provider.stream({ messages: [...history], tools, signal })) {
        onEvent?.(event);
        if (event.type === "text_delta") {
          text += event.text;
        } else if (event.type === "tool_call") {
          toolCalls.push({ type: "tool_call", id: event.id, name: event.name, args: event.args });
        } else if (event.type === "done") {
          completed = true;
          break;
        }
        if (signal?.aborted) break;
      }
    } catch (err) {
      // provider 因中止而抛（比如 fetch 的 AbortError）：当作中止处理；其他错误照旧往上抛
      if (!signal?.aborted) throw err;
    }

    // 流式中途被打断：这一轮的 assistant 不完整，直接丢弃，不进历史
    if (signal?.aborted && !completed) {
      return { messages: history, finalText, steps, aborted: true };
    }

    const blocks: ContentBlock[] = [];
    if (text.length > 0) blocks.push({ type: "text", text });
    blocks.push(...toolCalls);

    history.push({ role: "assistant", content: blocks });
    finalText = text;

    if (toolCalls.length === 0) {
      return { messages: history, finalText, steps, aborted: signal?.aborted === true };
    }

    for (const call of toolCalls) {
      const result = signal?.aborted ? abortedResult(call) : await executeTool(call, tools, signal);
      onEvent?.({
        type: "tool_result",
        callId: call.id,
        name: call.name,
        content: result.content,
        isError: result.isError,
      });
      history.push({ role: "tool", content: [result] });
    }

    if (signal?.aborted) {
      return { messages: history, finalText, steps, aborted: true };
    }
  }
}
