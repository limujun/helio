import { parseArgs } from "node:util";

import { runAgent } from "./agent-loop.ts";
import { scriptedProvider } from "./mock-provider.ts";
import { openaiProvider } from "./providers/openai.ts";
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

async function realRun(prompt: string, model: string, baseUrl: string | undefined): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error("missing api key: set OPENAI_API_KEY (or DEEPSEEK_API_KEY), or pass --mock");
    process.exitCode = 1;
    return;
  }

  const provider = openaiProvider({ model, apiKey, baseUrl });
  const tools = [echoTool, readTool(process.cwd())];
  const messages: Message[] = [{ role: "user", content: [{ type: "text", text: prompt }] }];

  const result = await runAgent(messages, {
    provider,
    tools,
    onEvent: render,
  });

  console.log(`\n\nfinal: ${result.finalText}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string", default: process.env.HELIO_MODEL ?? "deepseek-chat" },
      "base-url": { type: "string", default: process.env.HELIO_BASE_URL ?? process.env.OPENAI_BASE_URL },
      mock: { type: "boolean", default: false },
    },
  });

  const prompt = positionals.join(" ").trim();
  if (values.mock || prompt.length === 0) {
    await mockDemo();
    return;
  }

  await realRun(prompt, values.model ?? "deepseek-chat", values["base-url"]);
}

main().catch((err: unknown) => {
  console.error(`\n[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
