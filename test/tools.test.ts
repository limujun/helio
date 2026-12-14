import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { bashTool, editTool, readTool, writeTool } from "../src/tools/index.ts";

const tmp = (): Promise<string> => mkdtemp(path.join(tmpdir(), "helio-tools-"));

test("write → read → edit 闭环", async () => {
  const dir = await tmp();

  const w = await writeTool(dir).execute({ path: "a/b.txt", content: "line one\nline two\n" });
  assert.match(w, /wrote \d+ bytes/);

  const r = await readTool(dir).execute({ path: "a/b.txt" });
  assert.match(r, /1\tline one/);
  assert.match(r, /2\tline two/);

  await editTool(dir).execute({ path: "a/b.txt", oldString: "line two", newString: "line 2" });
  assert.equal(await readFile(path.join(dir, "a/b.txt"), "utf8"), "line one\nline 2\n");
});

test("edit：多处匹配默认拒绝", async () => {
  const dir = await tmp();
  await writeTool(dir).execute({ path: "x.txt", content: "a\na\n" });
  await assert.rejects(
    async () => editTool(dir).execute({ path: "x.txt", oldString: "a", newString: "b" }),
    /appears 2 times/,
  );
});

test("路径边界：越界读写都被拒绝", async () => {
  const dir = await tmp();
  await assert.rejects(async () => readTool(dir).execute({ path: "../outside.txt" }), /escapes the workspace/);
  await assert.rejects(
    async () => writeTool(dir).execute({ path: "../evil.txt", content: "x" }),
    /escapes the workspace/,
  );
  await assert.rejects(async () => readTool(dir).execute({ path: "/etc/passwd" }), /escapes the workspace/);
});

test("read：offset/limit 和字节截断提示", async () => {
  const dir = await tmp();
  const content = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
  await writeTool(dir).execute({ path: "big.txt", content });

  const r = await readTool(dir).execute({ path: "big.txt", offset: 10, limit: 3 });
  assert.match(r, /10\tline 10/);
  assert.match(r, /12\tline 12/);
  assert.match(r, /showing lines 10-12 of 100/);

  const cut = await readTool(dir, { maxBytes: 60 }).execute({ path: "big.txt" });
  assert.match(cut, /output truncated/);
});

test("bash：输出与退出码", async () => {
  const dir = await tmp();
  const ok = await bashTool(dir).execute({ command: "echo hello" });
  assert.match(ok, /hello/);

  await assert.rejects(async () => bashTool(dir).execute({ command: "exit 3" }), /exit code 3/);
});

test("bash：超时被杀掉", async () => {
  const dir = await tmp();
  await assert.rejects(
    async () => bashTool(dir, { timeoutMs: 200 }).execute({ command: "sleep 5" }),
    /timed out/,
  );
});

test("bash：超长输出保留头尾，完整内容落盘", async () => {
  const dir = await tmp();
  const result = await bashTool(dir, { maxOutputBytes: 200 }).execute({
    command: `node -e "process.stdout.write('x'.repeat(5000))"`,
  });
  assert.match(result, /truncated/);
  const match = result.match(/full output saved to (.+?)\]/);
  assert.ok(match, "结果里应该有落盘路径");
  const full = await readFile(match![1], "utf8");
  assert.equal(full.length, 5000);
});
