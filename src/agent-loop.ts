import type {
  ContentBlock,
  LoopOptions,
  LoopResult,
  Message,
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
async function executeTool(call: ToolCallBlock, tools: Tool[]): Promise<ToolResultBlock> {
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
    const content = await tool.execute(call.args);
    return { type: "tool_result", callId: call.id, name: call.name, content: String(content) };
  } catch (err) {
    return {
      type: "tool_result",
      callId: call.id,
      name: call.name,
      content: err instanceof Error ? err.message : String(err),
      isError: true,
    };
  }
}

/**
 * helio 的核心：一个极小的 tool-calling agent loop。
 *
 * 每一轮：请求一次 provider → 收文本和 tool_call → 有工具就执行、回灌结果 → 再请求。
 * 直到某一轮没有 tool_call，把最后一次 assistant 的文本作为 finalText 返回。
 */
export async function runAgent(messages: Message[], options: LoopOptions): Promise<LoopResult> {
  const { provider, tools = [], maxSteps = 8, onEvent } = options;

  // 不原地改调用方的数组：新开一份历史，入参消息原样带进来
  const history: Message[] = messages.map((m) => ({ role: m.role, content: [...m.content] }));

  let steps = 0;
  let finalText = "";

  while (true) {
    if (steps >= maxSteps) throw new MaxStepsError(steps);

    steps += 1;

    // 收一轮：文本拼成一个 text block，tool_call 每个一个 block，保持事件顺序
    let text = "";
    const toolCalls: ToolCallBlock[] = [];

    // 传一份数组快照：provider 记录下来的是"当时看到的历史"
    for await (const event of provider.stream({ messages: [...history], tools })) {
      onEvent?.(event);
      if (event.type === "text_delta") {
        text += event.text;
      } else if (event.type === "tool_call") {
        toolCalls.push({ type: "tool_call", id: event.id, name: event.name, args: event.args });
      } else if (event.type === "done") {
        break;
      }
    }

    const blocks: ContentBlock[] = [];
    if (text.length > 0) blocks.push({ type: "text", text });
    blocks.push(...toolCalls);

    history.push({ role: "assistant", content: blocks });
    finalText = text;

    if (toolCalls.length === 0) {
      return { messages: history, finalText, steps };
    }

    for (const call of toolCalls) {
      const result = await executeTool(call, tools);
      onEvent?.({
        type: "tool_result",
        callId: call.id,
        name: call.name,
        content: result.content,
        isError: result.isError,
      });
      history.push({ role: "tool", content: [result] });
    }
  }
}
