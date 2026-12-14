import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Message } from "./types.ts";

export interface EntryBase {
  id: string;
  parentId: string | null;
  timestamp: number;
}

export interface MessageEntry extends EntryBase {
  type: "message";
  message: Message;
}

/** 压缩不是删消息，而是往日志里追加一条 compaction 记录 */
export interface CompactionEntry extends EntryBase {
  type: "compaction";
  summary: string;
  /** 保留区间从哪条开始（软引用） */
  firstKeptEntryId: string;
  tokensBefore: number;
}

export type SessionEntry = MessageEntry | CompactionEntry;

export function isMessageEntry(entry: SessionEntry): entry is MessageEntry {
  return entry.type === "message";
}

export function isCompactionEntry(entry: SessionEntry): entry is CompactionEntry {
  return entry.type === "compaction";
}

/**
 * 会话 = append-only 的 JSONL 事件日志，每条记录带 id / parentId —— 所以它天然是一棵树。
 *
 * 「当前分支」= 从 activeLeaf 往根走的那条路径。
 * fork(entryId) 只是把 activeLeaf 挪回去，之后的 append 就从那里长出新分支。
 * 原文一条不删；压缩也只是追加一条 compaction 记录。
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

  append(message: Message): MessageEntry {
    const entry: MessageEntry = {
      type: "message",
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

  appendCompaction(input: { summary: string; firstKeptEntryId: string; tokensBefore: number }): CompactionEntry {
    const entry: CompactionEntry = {
      type: "compaction",
      id: `e${++this.seq}`,
      parentId: this.leafId,
      timestamp: Date.now(),
      summary: input.summary,
      firstKeptEntryId: input.firstKeptEntryId,
      tokensBefore: input.tokensBefore,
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

  /** 从根到 leaf 的整条链 */
  chain(leafId: string | null = this.leafId): SessionEntry[] {
    const byId = new Map(this.entries.map((e) => [e.id, e]));
    const out: SessionEntry[] = [];
    let cur = leafId;
    while (cur !== null) {
      const entry = byId.get(cur);
      if (!entry) break;
      out.push(entry);
      cur = entry.parentId;
    }
    return out.reverse();
  }

  /**
   * 从日志投影出当前上下文：
   *   - 没有压缩：整条链上的 message
   *   - 有压缩：摘要（合成一条 user 消息）+ firstKeptEntryId 之后的消息
   */
  messages(leafId: string | null = this.leafId): Message[] {
    const chain = this.chain(leafId);

    let compactionIdx = -1;
    for (let i = chain.length - 1; i >= 0; i--) {
      if (isCompactionEntry(chain[i])) {
        compactionIdx = i;
        break;
      }
    }
    if (compactionIdx === -1) {
      return chain.filter(isMessageEntry).map((e) => e.message);
    }

    const compaction = chain[compactionIdx] as CompactionEntry;
    const keptIdx = chain.findIndex((e) => e.id === compaction.firstKeptEntryId);
    const from = keptIdx !== -1 && keptIdx <= compactionIdx ? keptIdx : compactionIdx + 1;

    const summary: Message = {
      role: "user",
      content: [{ type: "text", text: `<summary>\n${compaction.summary}\n</summary>` }],
    };

    return [
      summary,
      ...chain
        .slice(from)
        .filter(isMessageEntry)
        .map((e) => e.message),
    ];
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
