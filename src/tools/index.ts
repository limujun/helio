import type { Tool } from "../types.ts";
import { bashTool } from "./bash.ts";
import { editTool } from "./edit.ts";
import { readTool } from "./read.ts";
import { writeTool } from "./write.ts";

export { bashTool, editTool, readTool, writeTool };
export { resolveInside } from "./paths.ts";
export {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  spillOutput,
  truncateHead,
  truncateTail,
} from "./truncate.ts";
export type { BashToolOptions } from "./bash.ts";
export type { ReadToolOptions } from "./read.ts";

/** 内置工具：read / write / edit / bash */
export function createTools(cwd: string, opts?: { bashTimeoutMs?: number }): Tool[] {
  return [
    readTool(cwd),
    writeTool(cwd),
    editTool(cwd),
    bashTool(cwd, opts?.bashTimeoutMs === undefined ? undefined : { timeoutMs: opts.bashTimeoutMs }),
  ];
}
