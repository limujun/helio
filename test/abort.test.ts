import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runAgent } from "../src/agent-loop.ts";
import { bashTool, readTool } from "../src/tools/index.ts";
import type { Message, Provider, Tool } from "../src/types.ts";

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });

test("abort 在调用前：一次请求都不发", async () => {
  let calls = 0;
  const provider: Provider = {
    async *stream() {
      calls += 1;
      yield { type: "text_delta", text: "never" };
      yield { type: "done" };
    },
  };
  const controller = new AbortController();
  controller.abort();

  const result = await runAgent([user("hi")], { provider, signal: controller.signal });
  assert.equal(calls, 0);
  assert.equal(result.aborted, true);
  assert.equal(result.steps, 0);
  assert.equal(result.messages.length, 1);
});

test("abort 在流式中：丢弃半截 assistant", async () => {
  const controller = new AbortController();
  const provider: Provider = {
    async *stream() {
      yield { type: "text_delta", text: "half" };
      controller.abort();
      throw new Error("aborted");
    },
  };

  const result = await runAgent([user("hi")], { provider, signal: controller.signal });
  assert.equal(result.aborted, true);
  assert.equal(result.messages.length, 1, "半截 assistant 不进历史");
  assert.equal(result.finalText, "");
});

test("abort 在流式结束后、工具执行前：assistant 保留，工具补 isError", async () => {
  let executed = 0;
  const tool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: {} },
    execute: () => {
      executed += 1;
      return "should not run";
    },
  };
  const controller = new AbortController();
  const provider: Provider = {
    async *stream() {
      yield { type: "tool_call", id: "c1", name: "echo", args: {} };
      yield { type: "done" };
    },
  };

  const result = await runAgent([user("hi")], {
    provider,
    tools: [tool],
    signal: controller.signal,
    onEvent: (event) => {
      if (event.type === "done") controller.abort();
    },
  });

  assert.equal(executed, 0);
  assert.equal(result.aborted, true);
  assert.equal(result.steps, 1);
  assert.equal(result.messages.length, 3);
  const block = result.messages[2].content[0];
  assert.equal(block.type, "tool_result");
  if (block.type === "tool_result") {
    assert.equal(block.isError, true);
    assert.match(block.content, /aborted/i);
  }
});

test("abort 在工具执行中：收到 signal，结果记 isError，不再请求下一轮", async () => {
  let calls = 0;
  let seenSignal: AbortSignal | undefined;
  const controller = new AbortController();
  const slow: Tool = {
    name: "slow",
    description: "slow",
    parameters: { type: "object", properties: {} },
    async execute(_args, signal) {
      seenSignal = signal;
      controller.abort();
      throw new Error("aborted");
    },
  };
  const provider: Provider = {
    async *stream() {
      calls += 1;
      if (calls === 1) {
        yield { type: "tool_call", id: "c1", name: "slow", args: {} };
        yield { type: "done" };
      } else {
        yield { type: "text_delta", text: "should not happen" };
        yield { type: "done" };
      }
    },
  };

  const result = await runAgent([user("hi")], {
    provider,
    tools: [slow],
    signal: controller.signal,
  });

  assert.equal(calls, 1);
  assert.equal(seenSignal, controller.signal);
  assert.equal(result.aborted, true);
  const block = result.messages[2].content[0];
  assert.equal(block.type, "tool_result");
  if (block.type === "tool_result") assert.equal(block.isError, true);
});

test("工具：收到已 abort 的 signal 立即失败", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "helio-abort-"));
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(async () => readTool(dir).execute({ path: "x.txt" }, controller.signal), /abort/i);
  await assert.rejects(async () => bashTool(dir).execute({ command: "sleep 5" }, controller.signal), /abort/i);
});

test("bash：执行中 abort 会杀掉子进程", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "helio-abort-bash-"));
  const controller = new AbortController();
  const promise = bashTool(dir).execute({ command: "sleep 5" }, controller.signal);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(async () => promise, /abort/i);
});
