import test from "node:test";
import assert from "node:assert/strict";
import { runAgent, MaxStepsError } from "../src/agent-loop.ts";
import { scriptedProvider, textTurn } from "../src/mock-provider.ts";
import type { Message, Provider, Tool } from "../src/types.ts";

const user = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text }],
});

const add = (output: string): Tool => ({
  name: "add",
  description: "add two numbers",
  parameters: { type: "object", properties: {} },
  execute: () => output,
});

test("纯文本：一轮结束，拼出 finalText", async () => {
  const provider = scriptedProvider([
    [
      { type: "text_delta", text: "hello" },
      { type: "text_delta", text: " world" },
      { type: "done" },
    ],
  ]);

  const result = await runAgent([user("hi")], { provider });

  assert.equal(result.steps, 1);
  assert.equal(result.finalText, "hello world");
  assert.equal(result.messages.length, 2);
  assert.deepEqual(result.messages[1], {
    role: "assistant",
    content: [{ type: "text", text: "hello world" }],
  });
});

test("工具调用：执行、回灌结果、再问一轮", async () => {
  const calls: Record<string, unknown>[] = [];
  const getTime: Tool = {
    name: "get_time",
    description: "Get current time",
    parameters: { type: "object", properties: {} },
    execute: (args) => {
      calls.push(args);
      return "2026-12-14 19:00";
    },
  };

  const provider = scriptedProvider([
    [
      { type: "text_delta", text: "let me check" },
      { type: "tool_call", id: "call_1", name: "get_time", args: {} },
      { type: "done" },
    ],
    textTurn("now is 2026-12-14 19:00"),
  ]);

  const result = await runAgent([user("now?")], { provider, tools: [getTime] });

  assert.equal(calls.length, 1);
  assert.equal(result.steps, 2);
  assert.equal(result.finalText, "now is 2026-12-14 19:00");
  assert.equal(result.messages.length, 4);

  assert.equal(provider.requests.length, 2);
  assert.deepEqual(provider.requests[1].messages, [
    { role: "user", content: [{ type: "text", text: "now?" }] },
    {
      role: "assistant",
      content: [
        { type: "text", text: "let me check" },
        { type: "tool_call", id: "call_1", name: "get_time", args: {} },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool_result",
          callId: "call_1",
          name: "get_time",
          content: "2026-12-14 19:00",
        },
      ],
    },
  ]);
});

test("一轮多个工具调用：都执行，每个结果单独一条 message", async () => {
  const addTool: Tool = {
    name: "add",
    description: "add two numbers",
    parameters: { type: "object", properties: {} },
    execute: (args) => String(Number(args.a) + Number(args.b)),
  };

  const provider = scriptedProvider([
    [
      { type: "tool_call", id: "c1", name: "add", args: { a: 1, b: 2 } },
      { type: "tool_call", id: "c2", name: "add", args: { a: 3, b: 4 } },
      { type: "done" },
    ],
    textTurn("7"),
  ]);

  const result = await runAgent([user("1+2 and 3+4")], {
    provider,
    tools: [addTool],
  });

  assert.equal(result.steps, 2);
  assert.equal(result.messages.length, 5);
  assert.deepEqual(result.messages[2], {
    role: "tool",
    content: [
      { type: "tool_result", callId: "c1", name: "add", content: "3" },
    ],
  });
  assert.deepEqual(result.messages[3], {
    role: "tool",
    content: [
      { type: "tool_result", callId: "c2", name: "add", content: "7" },
    ],
  });
});

test("未知工具：不抛错，回一个 isError 的 tool_result", async () => {
  const provider = scriptedProvider([
    [
      { type: "tool_call", id: "c1", name: "no_such_tool", args: {} },
      { type: "done" },
    ],
    textTurn("sorry"),
  ]);

  const result = await runAgent([user("x")], { provider });

  const toolMsg = result.messages[2];
  assert.equal(toolMsg.role, "tool");
  const block = toolMsg.content[0];
  assert.equal(block.type, "tool_result");
  if (block.type === "tool_result") {
    assert.equal(block.isError, true);
    assert.match(block.content, /no_such_tool/);
  }
  assert.equal(result.finalText, "sorry");
});

test("工具抛错：同样变成 isError 的 tool_result，循环继续", async () => {
  const boom = add("never used");
  boom.execute = () => {
    throw new Error("boom");
  };

  const provider = scriptedProvider([
    [
      { type: "tool_call", id: "c1", name: "add", args: {} },
      { type: "done" },
    ],
    textTurn("tool failed"),
  ]);

  const result = await runAgent([user("x")], { provider, tools: [boom] });

  const block = result.messages[2].content[0];
  assert.equal(block.type, "tool_result");
  if (block.type === "tool_result") {
    assert.equal(block.isError, true);
    assert.match(block.content, /boom/);
  }
  assert.equal(result.finalText, "tool failed");
});

test("超过 maxSteps 抛 MaxStepsError", async () => {
  const provider: Provider = {
    async *stream() {
      yield { type: "tool_call", id: "c", name: "noop", args: {} };
      yield { type: "done" };
    },
  };

  await assert.rejects(
    () => runAgent([user("x")], { provider, tools: [add("")], maxSteps: 2 }),
    MaxStepsError,
  );
});
