import { readFile, stat } from "node:fs/promises";

import type { Tool } from "../types.ts";
import { resolveInside } from "./paths.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "./truncate.ts";

export interface ReadToolOptions {
  maxBytes?: number;
  maxLines?: number;
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

export function readTool(cwd: string, opts?: ReadToolOptions): Tool {
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxLines = opts?.maxLines ?? DEFAULT_MAX_LINES;

  return {
    name: "read",
    description: `Read a text file inside the workspace. Returns numbered lines. Output is truncated to ${maxLines} lines or ${formatSize(maxBytes)}; use offset/limit for large files.`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root" },
        offset: { type: "number", description: "1-based line number to start from" },
        limit: { type: "number", description: "Maximum number of lines to read" },
      },
      required: ["path"],
    },
    async execute(args, signal) {
      if (signal?.aborted) throw new Error("Operation aborted");
      const input = String(args.path ?? "");
      const abs = resolveInside(cwd, input);

      let isFile = false;
      try {
        isFile = (await stat(abs)).isFile();
      } catch {
        throw new Error(`file not found: ${input}`);
      }
      if (!isFile) throw new Error(`not a file: ${input}`);

      const text = await readFile(abs, "utf8");
      const allLines = text.split("\n");
      const offset = positiveInt(args.offset, 1);
      const limit = Math.min(maxLines, positiveInt(args.limit, maxLines));

      const slice = allLines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((line, i) => `${offset + i}\t${line}`).join("\n");
      const cut = truncateHead(numbered, maxBytes);

      const end = offset - 1 + slice.length;
      const notes: string[] = [];
      if (offset > 1 || end < allLines.length) notes.push(`showing lines ${offset}-${end} of ${allLines.length}`);
      if (cut.truncated) notes.push(`output truncated at ${formatSize(maxBytes)}; narrow the range with offset/limit`);

      return notes.length > 0 ? `${cut.text}\n\n[${notes.join("; ")}]` : cut.text;
    },
  };
}
