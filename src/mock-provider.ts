import type { Provider, ProviderRequest, StreamEvent } from "./types.ts";

export interface RecordedRequest {
  messages: ProviderRequest["messages"];
  tools: ProviderRequest["tools"];
}

export interface ScriptedProvider extends Provider {
  /** 每次 stream 被调用时收到的请求，测试拿它断言回灌了什么 */
  requests: RecordedRequest[];
}

/** 按剧本吐事件的假模型。剧本用完还继续调，就抛错。 */
export function scriptedProvider(turns: StreamEvent[][]): ScriptedProvider {
  let index = 0;
  const requests: RecordedRequest[] = [];

  return {
    requests,
    async *stream(req: ProviderRequest): AsyncIterable<StreamEvent> {
      requests.push({ messages: req.messages, tools: req.tools });
      const turn = turns[index++];
      if (!turn) throw new Error("scriptedProvider: scripted turns exhausted");
      for (const event of turn) yield event;
    },
  };
}

/** 只有一段文本的一轮 */
export function textTurn(text: string): StreamEvent[] {
  return [{ type: "text_delta", text }, { type: "done" }];
}
