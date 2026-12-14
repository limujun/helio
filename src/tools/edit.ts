import { readFile, writeFile } from "node:fs/promises";

import type { Tool } from "../types.ts";
import { resolveInside } from "./paths.ts";

export function editTool(cwd: string): Tool {
  return {
    name: "edit",
    description: "Replace an exact string in a file. oldString must appear exactly once unless replaceAll is true.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        oldString: { type: "string", description: "Exact text to replace" },
        newString: { type: "string", description: "Replacement text" },
        replaceAll: { type: "boolean", description: "Replace every occurrence (default false)" },
      },
      required: ["path", "oldString", "newString"],
    },
    async execute(args, signal) {
      if (signal?.aborted) throw new Error("Operation aborted");
      const input = String(args.path ?? "");
      const oldString = String(args.oldString ?? "");
      const newString = String(args.newString ?? "");
      const replaceAll = args.replaceAll === true;
      if (oldString.length === 0) throw new Error("oldString must not be empty");

      const abs = resolveInside(cwd, input);
      let before: string;
      try {
        before = await readFile(abs, "utf8");
      } catch {
        throw new Error(`file not found: ${input}`);
      }

      const count = before.split(oldString).length - 1;
      if (count === 0) throw new Error(`oldString not found in ${input}`);
      if (count > 1 && !replaceAll) {
        throw new Error(`oldString appears ${count} times in ${input}; add more context or set replaceAll=true`);
      }

      const after = replaceAll ? before.split(oldString).join(newString) : before.replace(oldString, newString);
      await writeFile(abs, after, "utf8");
      return `replaced ${replaceAll ? count : 1} occurrence(s) in ${input}`;
    },
  };
}
