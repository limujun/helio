import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Session } from "../src/session.ts";
import type { Message } from "../src/types.ts";

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string): Message => ({ role: "assistant", content: [{ type: "text", text }] });

test("append 之后，messages() 按时间顺序还原", () => {
  const s = Session.create();
  s.append(user("hi"));
  s.append(assistant("hello"));

  assert.deepEqual(s.messages(), [user("hi"), assistant("hello")]);
});

test("JSONL 落盘后可以重新打开", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "helio-session-"));
  const file = path.join(dir, "s.jsonl");

  const s = await Session.open(file);
  s.append(user("hi"));
  s.append(assistant("hello"));
  await s.flush();

  const reopened = await Session.open(file);
  assert.equal(reopened.allEntries.length, 2);
  assert.deepEqual(reopened.messages(), s.messages());
  assert.equal(reopened.activeLeafId, s.activeLeafId);
});

test("fork：从历史节点继续长，旧分支不受影响", () => {
  const s = Session.create();
  const first = s.append(user("第一句"));
  const second = s.append(assistant("第一答"));
  s.append(user("第二句"));

  // 回到第一条，换一条路走
  s.fork(first.id);
  s.append(assistant("另一个回答"));

  // 当前分支
  assert.deepEqual(s.messages(), [user("第一句"), assistant("另一个回答")]);
  // 旧分支还在
  assert.deepEqual(s.messages(second.parentId !== null ? s.allEntries.at(-2)!.id : null), [
    user("第一句"),
    assistant("第一答"),
    user("第二句"),
  ]);

  // 一共 4 条记录，一条没删
  assert.equal(s.allEntries.length, 4);
});

test("fork 未知节点会抛错", () => {
  const s = Session.create();
  assert.throws(() => s.fork("nope"), /unknown session entry/);
});
