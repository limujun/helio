import { parseArgs } from "node:util";

import { runAgent } from "./agent-loop.ts";
import { scriptedProvider } from "./mock-provider.ts";
import { openaiProvider } from "./providers/openai.ts";
import { Session } from "./session.ts";
import { echoTool, readTool } from "./tools.ts";
import type { LoopEvent, Message } from "./types.ts";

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
      tools: [echoTool],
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
): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error("missing api key: set OPENAI_API_KEY (or DEEPSEEK_API_KEY), or pass --mock");
    process.exitCode = 1;
    return;
  }

  const provider = openaiProvider({ model, apiKey, baseUrl });
  const tools = [echoTool, readTool(process.cwd())];

  // 有 --session 就从磁盘续上，没有就开一个新会话
  const session = sessionPath ? await Session.open(sessionPath) : null;
  const userMessage: Message = { role: "user", content: [{ type: "text", text: prompt }] };
  const input: Message[] = [...(session ? session.messages() : []), userMessage];

  if (session) session.append(userMessage);

  const result = await runAgent(input, { provider, tools, onEvent: render });

  if (session) {
    // 只把这一轮新增的 assistant / tool 消息追加进去（入参已经写过了）
    for (const message of result.messages.slice(input.length)) {
      session.append(message);
    }
    await session.flush();
    process.stderr.write(`\n[session] ${sessionPath}\n`);
  }

  console.log(`\n\nfinal: ${result.finalText}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string", default: process.env.HELIO_MODEL ?? "deepseek-chat" },
      "base-url": { type: "string", default: process.env.HELIO_BASE_URL ?? process.env.OPENAI_BASE_URL },
      session: { type: "string" },
      mock: { type: "boolean", default: false },
    },
  });

  const prompt = positionals.join(" ").trim();
  if (values.mock || prompt.length === 0) {
    await mockDemo();
    return;
  }

  await realRun(prompt, values.model ?? "deepseek-chat", values["base-url"], values.session);
}

main().catch((err: unknown) => {
  console.error(`\n[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
