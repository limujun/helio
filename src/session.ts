import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Message } from "./types.ts";

export interface SessionEntry {
  id: string;
  parentId: string | null;
  timestamp: number;
  message: Message;
}

/**
 * 会话 = append-only 的 JSONL 事件日志，每条记录带 id / parentId —— 所以它天然是一棵树。
 *
 * 「当前分支」= 从 activeLeaf 往根走的那条路径。
 * fork(entryId) 只是把 activeLeaf 挪回去，之后的 append 就从那里长出新分支。
 * 原文一条不删。
 */
export class Session {
  private entries: SessionEntry[] = [];
  private leafId: string | null = null;
  private seq = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly filePath: string | null;

  private constructor(filePath: string | null) {
    this.filePath = filePath;
  }

  static create(): Session {
    return new Session(null);
  }

  static async open(filePath: string): Promise<Session> {
    const session = new Session(filePath);
    try {
      const text = await readFile(filePath, "utf8");
      for (const line of text.split("\n")) {
        if (line.trim().length === 0) continue;
        try {
          session.entries.push(JSON.parse(line) as SessionEntry);
        } catch {
          // 坏行跳过：append-only 的好处是顶多丢最后一行
        }
      }
    } catch {
      // 文件还不存在：从空会话开始
    }
    session.seq = session.entries.length;
    session.leafId = session.entries.at(-1)?.id ?? null;
    return session;
  }

  get allEntries(): readonly SessionEntry[] {
    return this.entries;
  }

  get activeLeafId(): string | null {
    return this.leafId;
  }

  get path(): string | null {
    return this.filePath;
  }

  append(message: Message): SessionEntry {
    const entry: SessionEntry = {
      id: `e${++this.seq}`,
      parentId: this.leafId,
      timestamp: Date.now(),
      message,
    };
    this.entries.push(entry);
    this.leafId = entry.id;
    this.persist(entry);
    return entry;
  }

  /** 把当前分支切到某个历史节点上：之后的 append 就是一条新分支 */
  fork(entryId: string): void {
    if (!this.entries.some((e) => e.id === entryId)) {
      throw new Error(`unknown session entry: ${entryId}`);
    }
    this.leafId = entryId;
  }

  /** 从 leaf 往根走，反转成时间顺序 */
  messages(leafId: string | null = this.leafId): Message[] {
    const byId = new Map(this.entries.map((e) => [e.id, e]));
    const out: Message[] = [];
    let cur = leafId;
    while (cur !== null) {
      const entry = byId.get(cur);
      if (!entry) break;
      out.push(entry.message);
      cur = entry.parentId;
    }
    return out.reverse();
  }

  private persist(entry: SessionEntry): void {
    const file = this.filePath;
    if (!file) return;
    const line = `${JSON.stringify(entry)}\n`;
    this.writeChain = this.writeChain.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await appendFile(file, line, "utf8");
    });
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }
}
