import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Tool } from "./types.ts";

export const echoTool: Tool = {
  name: "echo",
  description: "Echo back the given text.",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  execute: (args) => `echo: ${String(args.text ?? "")}`,
};

/** 读工作区里的文本文件；越界（..）直接拒绝。 */
export function readTool(cwd: string = process.cwd()): Tool {
  return {
    name: "read_file",
    description: "Read a text file inside the workspace. Path is relative to the workspace root.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "File path relative to the workspace root" } },
      required: ["path"],
    },
    async execute(args) {
      const input = String(args.path ?? "");
      if (!input) return "missing argument: path";
      const abs = path.resolve(cwd, input);
      const rel = path.relative(cwd, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel)) return `path escapes the workspace: ${input}`;
      const text = await readFile(abs, "utf8");
      return text.length > 20_000 ? `${text.slice(0, 20_000)}\n...[truncated]` : text;
    },
  };
}
