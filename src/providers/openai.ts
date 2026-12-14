import type { Message, Provider, ProviderRequest, StreamEvent } from "../types.ts";

export interface OpenAIProviderOptions {
  model: string;
  apiKey: string;
  /** 默认 https://api.openai.com/v1；DeepSeek 用 https://api.deepseek.com/v1 */
  baseUrl?: string;
  headers?: Record<string, string>;
}

interface DeltaToolCall {
  index: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface ChatChunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: DeltaToolCall[] };
    finish_reason?: string | null;
  }>;
  error?: { message?: string };
}

/** helio 的 Message[] → OpenAI chat/completions 的 wire 格式 */
function toWireMessages(messages: Message[]): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      const text = m.content
        .filter((b) => b.type === "text")
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("");
      const calls = m.content.filter((b) => b.type === "tool_call");
      out.push({
        role: "assistant",
        content: text.length > 0 ? text : null,
        ...(calls.length > 0
          ? {
              tool_calls: calls.map((c) =>
                c.type === "tool_call"
                  ? {
                      id: c.id,
                      type: "function",
                      function: { name: c.name, arguments: JSON.stringify(c.args) },
                    }
                  : c,
              ),
            }
          : {}),
      });
    } else if (m.role === "tool") {
      // 一个 tool message 里可能有多块 tool_result；OpenAI 要一条一个
      for (const b of m.content) {
        if (b.type === "tool_result") {
          out.push({ role: "tool", tool_call_id: b.callId, content: b.content });
        }
      }
    } else {
      const text = m.content
        .filter((b) => b.type === "text")
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("");
      out.push({ role: "user", content: text });
    }
  }
  return out;
}

/**
 * OpenAI 兼容 provider（DeepSeek / Qwen / vLLM / Ollama 的 /v1 都能用）。
 *
 * 真流式：SSE 来一片吐一片；tool_calls 的参数是增量切片，攒齐后 parse 成对象再吐一个
 * 完整的 tool_call 事件。请求失败、SSE 里的 error、参数不是合法 JSON —— 一律抛异常。
 */
export function openaiProvider(opts: OpenAIProviderOptions): Provider {
  const baseUrl = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");

  return {
    async *stream(req: ProviderRequest): AsyncIterable<StreamEvent> {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${opts.apiKey}`,
          ...opts.headers,
        },
        body: JSON.stringify({
          model: opts.model,
          messages: toWireMessages(req.messages),
          ...(req.tools.length > 0
            ? {
                tools: req.tools.map((t) => ({
                  type: "function",
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
          stream: true,
        }),
        signal: req.signal,
      });

      if (!response.ok || !response.body) {
        const body = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}: ${body.slice(0, 500)}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const calls = new Map<number, { id: string; name: string; args: string }>();

      const parseLine = (line: string): StreamEvent[] => {
        if (!line.startsWith("data:")) return [];
        const payload = line.slice(5).trim();
        if (payload === "" || payload === "[DONE]") return [];

        let chunk: ChatChunk;
        try {
          chunk = JSON.parse(payload) as ChatChunk;
        } catch {
          return [];
        }
        if (chunk.error?.message) throw new Error(chunk.error.message);

        const events: StreamEvent[] = [];
        for (const choice of chunk.choices ?? []) {
          const delta = choice.delta;
          if (!delta) continue;
          if (typeof delta.content === "string" && delta.content.length > 0) {
            events.push({ type: "text_delta", text: delta.content });
          }
          for (const tc of delta.tool_calls ?? []) {
            const slot = calls.get(tc.index) ?? { id: "", name: "", args: "" };
            if (tc.id) slot.id = tc.id;
            if (tc.function?.name) slot.name = tc.function.name;
            if (tc.function?.arguments) slot.args += tc.function.arguments;
            calls.set(tc.index, slot);
          }
        }
        return events;
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          for (const event of parseLine(line)) yield event;
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer.length > 0) {
        for (const event of parseLine(buffer)) yield event;
      }

      // 工具调用：攒完再吐，顺序按 index
      for (const [, slot] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
        let args: Record<string, unknown> = {};
        if (slot.args.length > 0) {
          try {
            const parsed = JSON.parse(slot.args);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              args = parsed as Record<string, unknown>;
            }
          } catch {
            throw new Error(`tool call ${slot.name} has invalid JSON arguments: ${slot.args.slice(0, 200)}`);
          }
        }
        yield { type: "tool_call", id: slot.id || `call_${slot.name}`, name: slot.name, args };
      }

      yield { type: "done" };
    },
  };
}
