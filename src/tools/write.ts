import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Tool } from "../types.ts";
import { resolveInside } from "./paths.ts";

export function writeTool(cwd: string): Tool {
  return {
    name: "write",
    description:
      "Write a file inside the workspace, creating parent directories. Overwrites the whole file; use edit for small changes.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
    async execute(args, signal) {
      if (signal?.aborted) throw new Error("Operation aborted");
      const input = String(args.path ?? "");
      const content = String(args.content ?? "");
      const abs = resolveInside(cwd, input);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
      return `wrote ${Buffer.byteLength(content, "utf8")} bytes to ${input}`;
    },
  };
}
