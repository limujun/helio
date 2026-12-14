import { runAgent } from "./agent-loop.ts";
import { scriptedProvider } from "./mock-provider.ts";
import type { Tool } from "./types.ts";

const echo: Tool = {
  name: "echo",
  description: "Echo back the given text.",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  execute: (args) => `echo: ${String(args.text ?? "")}`,
};

const provider = scriptedProvider([
  [
    { type: "tool_call", id: "call_1", name: "echo", args: { text: "hi" } },
    { type: "done" },
  ],
  [
    { type: "text_delta", text: "done: echo: hi" },
    { type: "done" },
  ],
]);

const result = await runAgent(
  [{ role: "user", content: [{ type: "text", text: "say hi" }] }],
  {
    provider,
    tools: [echo],
    onEvent: (event) => console.log(JSON.stringify(event)),
  },
);

console.log("\nfinal:", result.finalText);
