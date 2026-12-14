import test from "node:test";
import assert from "node:assert/strict";

import { compactSession, estimateTokens, findCutPoint, shouldCompact } from "../src/compaction.ts";
import { scriptedProvider, textTurn } from "../src/mock-provider.ts";
import { Session, isCompactionEntry, isMessageEntry } from "../src/session.ts";
import type { Message } from "../src/types.ts";

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string): Message => ({ role: "assistant", content: [{ type: "text", text }] });

test("token 估算与阈值", () => {
  assert.equal(estimateTokens([user("12345678")]), 2);
  assert.equal(shouldCompact([user("x".repeat(400))], { contextWindow: 100, reserveTokens: 20 }), true);
  assert.equal(shouldCompact([user("hi")], { contextWindow: 100, reserveTokens: 20 }), false);
});

test("切点必须落在 user 消息上，不切开 tool_call / tool_result", () => {
  const s = Session.create();
  s.append(user("u".repeat(400)));
  s.append({
    role: "assistant",
    content: [{ type: "tool_call", id: "c1", name: "read", args: { path: "x" } }],
  });
  s.append({
    role: "tool",
    content: [{ type: "tool_result", callId: "c1", name: "read", content: "r".repeat(400) }],
  });
  const u2 = s.append(user("v".repeat(40)));
  s.append(assistant("w".repeat(40)));

  const entries = s.allEntries.filter(isMessageEntry);
  const cut = findCutPoint(entries, 30);
  assert.notEqual(cut, -1);
  assert.equal(entries[cut].id, u2.id);
  assert.equal(entries[cut].message.role, "user");
});

test("compactSession：追加 compaction 记录，上下文变短但原文还在", async () => {
  const s = Session.create();
  s.append(user("u".repeat(400)));
  s.append({
    role: "assistant",
    content: [{ type: "tool_call", id: "c1", name: "read", args: { path: "x" } }],
  });
  s.append({
    role: "tool",
    content: [{ type: "tool_result", callId: "c1", name: "read", content: "r".repeat(400) }],
  });
  s.append(user("v".repeat(40)));
  s.append(assistant("w".repeat(40)));

  const before = estimateTokens(s.messages());
  const entriesBefore = s.allEntries.length;

  const ok = await compactSession(s, {
    provider: scriptedProvider([]), // 不该被调用
    contextWindow: 100,
    reserveTokens: 10,
    keepRecentTokens: 30,
    summarize: async () => "SUMMARY",
  });

  assert.equal(ok, true);
  assert.equal(s.allEntries.length, entriesBefore + 1);
  assert.ok(s.allEntries.some(isCompactionEntry));

  const after = s.messages();
  assert.equal(after[0].role, "user");
  assert.match((after[0].content[0] as { text: string }).text, /SUMMARY/);
  assert.ok(estimateTokens(after) < before);
  assert.ok(after.every((m) => m.role !== "tool"), "tool 消息应该已经进了摘要");

  // 原文一条没删
  assert.equal(s.allEntries.filter(isMessageEntry).length, entriesBefore);
});

test("没有超阈值就不压", async () => {
  const s = Session.create();
  s.append(user("hi"));
  const ok = await compactSession(s, {
    provider: scriptedProvider([]),
    contextWindow: 100_000,
    summarize: async () => "never",
  });
  assert.equal(ok, false);
});

test("默认走 provider 生成摘要", async () => {
  const s = Session.create();
  for (let i = 0; i < 10; i++) {
    s.append(user("u".repeat(400)));
    s.append(assistant("a".repeat(400)));
  }
  const provider = scriptedProvider([textTurn("模型生成的摘要")]);
  const ok = await compactSession(s, {
    provider,
    contextWindow: 300,
    reserveTokens: 50,
    keepRecentTokens: 100,
  });
  assert.equal(ok, true);
  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0].tools.length, 0);
  const first = s.messages()[0].content[0];
  assert.match((first as { text: string }).text, /模型生成的摘要/);
});
