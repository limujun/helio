// helio 的全部数据形状。先读这个文件，agent loop 就没什么神秘的了。

export type Role = "user" | "assistant" | "tool";

export type TextBlock = { type: "text"; text: string };

export type ToolCallBlock = {
  type: "tool_call";
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type ToolResultBlock = {
  type: "tool_result";
  callId: string;
  name: string;
  content: string;
  isError?: boolean;
};

export type ContentBlock = TextBlock | ToolCallBlock | ToolResultBlock;

export type Message = { role: Role; content: ContentBlock[] };

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema。v0 只原样传给模型，不做运行时校验。 */
  parameters: Record<string, unknown>;
  execute(args: Record<string, unknown>): Promise<string> | string;
}

/** provider 流出来的事件。v0 里 done 表示这一轮流完了。 */
export type StreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "done" };

export interface ProviderRequest {
  messages: Message[];
  tools: Tool[];
}

export interface Provider {
  stream(req: ProviderRequest): AsyncIterable<StreamEvent>;
}

/** loop 往外吐的事件：模型的流事件 + 工具执行结果。 */
export type LoopEvent =
  | StreamEvent
  | { type: "tool_result"; callId: string; name: string; content: string; isError?: boolean };

export interface LoopOptions {
  provider: Provider;
  tools?: Tool[];
  /** 默认 8 */
  maxSteps?: number;
  onEvent?: (event: LoopEvent) => void;
}

export interface LoopResult {
  /** 追加完这一轮之后完整的历史（包含入参里的消息） */
  messages: Message[];
  /** 最后一次 assistant 的文本 */
  finalText: string;
  /** 调了几次 provider.stream */
  steps: number;
}
