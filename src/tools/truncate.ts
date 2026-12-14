import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MAX_BYTES = 32 * 1024;
export const DEFAULT_MAX_LINES = 2000;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface TruncateResult {
  text: string;
  truncated: boolean;
  totalBytes: number;
}

/** 保留开头 */
export function truncateHead(text: string, maxBytes = DEFAULT_MAX_BYTES): TruncateResult {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false, totalBytes: buf.length };
  return { text: buf.subarray(0, maxBytes).toString("utf8"), truncated: true, totalBytes: buf.length };
}

/** 保留结尾 */
export function truncateTail(text: string, maxBytes = DEFAULT_MAX_BYTES): TruncateResult {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false, totalBytes: buf.length };
  return { text: buf.subarray(buf.length - maxBytes).toString("utf8"), truncated: true, totalBytes: buf.length };
}

/** 完整内容写到临时文件，返回路径 —— 上下文里给指针，不给全文 */
export async function spillOutput(text: string, label = "output"): Promise<string> {
  const dir = path.join(os.tmpdir(), "helio-tool-output");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${label}.txt`);
  await writeFile(file, text, "utf8");
  return file;
}
