import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { runAgent } from "../src/agent-loop.ts";
import { openaiProvider } from "../src/providers/openai.ts";
import type { Message, StreamEvent, Tool } from "../src/types.ts";

const echoTool: Tool = {
  name: "echo",
  description: "Echo back the given text.",
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  execute: (args) => `echo: ${String(args.text ?? "")}`,
};

function sse(payloads: unknown[]): string {
  return payloads.map((p) => `data: ${typeof p === "string" ? p : JSON.stringify(p)}\n\n`).join("");
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function withServer(
  handler: (req: IncomingMessage, body: any, res: ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(async (req, res) => {
    const body = await readJson(req);
    handler(req, body, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  try {
    await fn(`http://127.0.0.1:${address.port}/v1`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const userMessage: Message = { role: "user", content: [{ type: "text", text: "hi" }] };

test("文本增量：SSE 一片一片吐，最后 done", async () => {
  let body: any;
  await withServer(
    (_req, b, res) => {
      body = b;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        sse([
          { choices: [{ delta: { content: "你" } }] },
          { choices: [{ delta: { content: "好" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
          "[DONE]",
        ]),
      );
    },
    async (baseUrl) => {
      const provider = openaiProvider({ model: "test-model", apiKey: "k", baseUrl });
      const events = await collect(provider.stream({ messages: [userMessage], tools: [echoTool] }));
      assert.deepEqual(events, [
        { type: "text_delta", text: "你" },
        { type: "text_delta", text: "好" },
        { type: "done" },
      ]);

      assert.equal(body.model, "test-model");
      assert.equal(body.stream, true);
      assert.equal(body.messages[0].role, "user");
      assert.equal(body.tools[0].function.name, "echo");
    },
  );
});

test("工具调用：分片的 arguments 攒完再吐一个完整 tool_call", async () => {
  await withServer(
    (_req, _b, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "call_1", function: { name: "echo", arguments: '{"te' } }],
                },
              },
            ],
          },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'xt":"hi"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          "[DONE]",
        ]),
      );
    },
    async (baseUrl) => {
      const provider = openaiProvider({ model: "m", apiKey: "k", baseUrl });
      const events = await collect(provider.stream({ messages: [userMessage], tools: [echoTool] }));
      assert.deepEqual(events, [
        { type: "tool_call", id: "call_1", name: "echo", args: { text: "hi" } },
        { type: "done" },
      ]);
    },
  );
});

test("历史回放：assistant 的 tool_call 和 tool 结果映射成 wire 格式", async () => {
  let body: any;
  await withServer(
    (_req, b, res) => {
      body = b;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse([{ choices: [{ delta: { content: "ok" } }] }, "[DONE]"]));
    },
    async (baseUrl) => {
      const provider = openaiProvider({ model: "m", apiKey: "k", baseUrl });
      const messages: Message[] = [
        userMessage,
        {
          role: "assistant",
          content: [
            { type: "text", text: "let me check" },
            { type: "tool_call", id: "call_1", name: "echo", args: { text: "hi" } },
          ],
        },
        {
          role: "tool",
          content: [{ type: "tool_result", callId: "call_1", name: "echo", content: "echo: hi" }],
        },
      ];
      await collect(provider.stream({ messages, tools: [] }));

      assert.equal(body.messages[1].role, "assistant");
      assert.equal(body.messages[1].tool_calls[0].function.name, "echo");
      assert.equal(body.messages[1].tool_calls[0].function.arguments, '{"text":"hi"}');
      assert.deepEqual(body.messages[2], { role: "tool", tool_call_id: "call_1", content: "echo: hi" });
    },
  );
});

test("HTTP 失败：抛异常", async () => {
  await withServer(
    (_req, _b, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "rate limited" } }));
    },
    async (baseUrl) => {
      const provider = openaiProvider({ model: "m", apiKey: "k", baseUrl });
      await assert.rejects(
        () => collect(provider.stream({ messages: [userMessage], tools: [] })),
        /HTTP 429/,
      );
    },
  );
});

test("端到端：真 provider + runAgent 走完 tool loop", async () => {
  let requests = 0;
  await withServer(
    (_req, _b, res) => {
      requests += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (requests === 1) {
        res.end(
          sse([
            {
              choices: [
                { delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "echo", arguments: '{"text":"hi"}' } }] } },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
            "[DONE]",
          ]),
        );
      } else {
        res.end(sse([{ choices: [{ delta: { content: "done" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"]));
      }
    },
    async (baseUrl) => {
      const provider = openaiProvider({ model: "m", apiKey: "k", baseUrl });
      const result = await runAgent([userMessage], { provider, tools: [echoTool] });
      assert.equal(requests, 2);
      assert.equal(result.steps, 2);
      assert.equal(result.finalText, "done");
      assert.equal(result.messages.length, 4);
    },
  );
});
