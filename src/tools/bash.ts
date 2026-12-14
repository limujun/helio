import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import type { Tool } from "../types.ts";

export interface BashToolOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT = 32 * 1024;

/**
 * 执行 shell 命令。
 * 输出一边进 head/tail 缓存，一边落临时文件：短输出直接返回并删文件；
 * 超长输出只给模型看头尾，完整内容留在文件里（路径塞进结果）。
 */
export function bashTool(cwd: string, opts?: BashToolOptions): Tool {
  const defaultTimeout = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const outputDir = path.join(os.tmpdir(), "helio-tool-output");

  return {
    name: "bash",
    description:
      "Run a shell command in the workspace. stdout and stderr are merged. Long output is truncated (head + tail) and the full output is saved to a file.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command" },
        timeoutMs: { type: "number", description: "Kill after this many ms (default 30000)" },
      },
      required: ["command"],
    },
    execute(args, signal) {
      const command = String(args.command ?? "");
      if (command.trim().length === 0) throw new Error("missing argument: command");
      if (signal?.aborted) throw new Error("Operation aborted");
      const rawTimeout = Number(args.timeoutMs ?? defaultTimeout);
      const limit = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : defaultTimeout;

      return new Promise<string>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let onAbort: (() => void) | null = null;

        const finish = (error: Error | null, value?: string): void => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (onAbort) signal?.removeEventListener("abort", onAbort);
          if (error) reject(error);
          else resolve(value ?? "");
        };

        const child = spawn(command, { shell: true, cwd, env: process.env, signal });
        timer = setTimeout(() => {
          child.kill("SIGKILL");
          finish(new Error(`command timed out after ${limit}ms: ${command}`));
        }, Math.max(1, limit));

        onAbort = (): void => {
          child.kill("SIGKILL");
          finish(new Error("Operation aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        mkdirSync(outputDir, { recursive: true });
        const spillPath = path.join(outputDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
        const spill = createWriteStream(spillPath, "utf8");

        let head = "";
        let tail = "";
        let totalBytes = 0;
        const decoder = new StringDecoder("utf8");

        const append = (text: string): void => {
          if (text.length === 0) return;
          totalBytes += Buffer.byteLength(text, "utf8");
          if (head.length < maxBytes) head += text.slice(0, maxBytes - head.length);
          tail = (tail + text).slice(-maxBytes);
        };

        const onData = (chunk: Buffer): void => {
          const text = decoder.write(chunk);
          append(text);
          spill.write(text);
        };

        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        child.on("error", (err) => finish(new Error(`command failed: ${err.message}`)));

        child.on("close", (code) => {
          const rest = decoder.end();
          if (rest.length > 0) {
            append(rest);
            spill.write(rest);
          }

          spill.end(() => {
            if (totalBytes <= maxBytes) {
              void rm(spillPath, { force: true });
              const text = head.length > 0 ? head : "(no output)";
              if (code !== 0) finish(new Error(`${text}\n\n[exit code ${code}]`));
              else finish(null, text);
              return;
            }
            const half = Math.floor(maxBytes / 2);
            const summary = `${head.slice(0, half)}\n\n...[truncated: ${totalBytes} bytes total]...\n\n${tail.slice(-half)}`;
            const content = `${summary}\n\n[full output saved to ${spillPath}]`;
            if (code !== 0) finish(new Error(`${content}\n\n[exit code ${code}]`));
            else finish(null, content);
          });
        });
      });
    },
  };
}
