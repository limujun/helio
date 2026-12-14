import { parseArgs } from "node:util";

import { runAgent } from "./agent-loop.ts";
import { compactSession } from "./compaction.ts";
import { scriptedProvider } from "./mock-provider.ts";
import { openaiProvider } from "./providers/openai.ts";
import { Session } from "./session.ts";
import { createTools } from "./tools/index.ts";
import type { LoopEvent, Message, Tool } from "./types.ts";

/** mock demo 用的小工具 */
const demoEcho: Tool = {
  name: "echo",
  description: "Echo back the given text.",
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  execute: (args) => `echo: ${String(args.text ?? "")}`,
};

/** 原来的离线 demo：不依赖网络 */
async function mockDemo(): Promise<void> {
  const provider = scriptedProvider([
    [{ type: "tool_call", id: "call_1", name: "echo", args: { text: "hi" } }, { type: "done" }],
    [{ type: "text_delta", text: "done: echo: hi" }, { type: "done" }],
  ]);

  const result = await runAgent(
    [{ role: "user", content: [{ type: "text", text: "say hi" }] }],
    {
      provider,
      tools: [demoEcho],
      onEvent: (event) => console.log(JSON.stringify(event)),
    },
  );

  console.log("\nfinal:", result.finalText);
}

function render(event: LoopEvent): void {
  if (event.type === "text_delta") {
    process.stdout.write(event.text);
  } else if (event.type === "tool_result") {
    process.stderr.write(`\n[tool] ${event.name} -> ${event.isError ? "error" : "ok"}\n`);
  }
}

async function realRun(
  prompt: string,
  model: string,
  baseUrl: string | undefined,
  sessionPath: string | undefined,
  contextWindow: number,
): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error("missing api key: set OPENAI_API_KEY (or DEEPSEEK_API_KEY), or pass --mock");
    process.exitCode = 1;
    return;
  }

  const provider = openaiProvider({ model, apiKey, baseUrl });
  const tools = createTools(process.cwd());
  const userMessage: Message = { role: "user", content: [{ type: "text", text: prompt }] };

  if (!sessionPath) {
    const result = await runAgent([userMessage], { provider, tools, onEvent: render });
    console.log(`\n\nfinal: ${result.finalText}`);
    return;
  }

  const session = await Session.open(sessionPath);

  // 发新问题之前先看要不要压缩 —— 摘要掉旧历史
  const compacted = await compactSession(session, {
    provider,
    contextWindow,
    reserveTokens: Math.min(16_384, Math.floor(contextWindow / 8)),
    keepRecentTokens: Math.min(20_000, Math.floor(contextWindow / 4)),
  });
  if (compacted) process.stderr.write("[compaction] older history summarized\n");

  session.append(userMessage);
  const input = session.messages();

  const result = await runAgent(input, { provider, tools, onEvent: render });

  for (const message of result.messages.slice(input.length)) {
    session.append(message);
  }
  await session.flush();

  process.stderr.write(`\n[session] ${sessionPath}\n`);
  console.log(`\n\nfinal: ${result.finalText}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string", default: process.env.HELIO_MODEL ?? "deepseek-chat" },
      "base-url": { type: "string", default: process.env.HELIO_BASE_URL ?? process.env.OPENAI_BASE_URL },
      session: { type: "string" },
      "context-window": { type: "string", default: "128000" },
      mock: { type: "boolean", default: false },
    },
  });

  const prompt = positionals.join(" ").trim();
  if (values.mock || prompt.length === 0) {
    await mockDemo();
    return;
  }

  await realRun(
    prompt,
    values.model ?? "deepseek-chat",
    values["base-url"],
    values.session,
    Number(values["context-window"] ?? "128000"),
  );
}

main().catch((err: unknown) => {
  console.error(`\n[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
