import { Session, isCompactionEntry, isMessageEntry, type CompactionEntry, type MessageEntry } from "./session.ts";
import type { Message, Provider } from "./types.ts";

export const DEFAULT_RESERVE_TOKENS = 16_384;
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

/** 粗估：4 字符 ≈ 1 token */
export function estimateTokens(messages: Message[]): number {
  let chars = 0;
  for (const m of messages) {
    for (const block of m.content) {
      if (block.type === "text") chars += block.text.length;
      else if (block.type === "tool_call") chars += block.name.length + JSON.stringify(block.args).length;
      else chars += block.content.length;
    }
  }
  return Math.ceil(chars / 4);
}

export function shouldCompact(
  messages: Message[],
  options: { contextWindow: number; reserveTokens?: number },
): boolean {
  const reserve = options.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
  return estimateTokens(messages) > options.contextWindow - reserve;
}

/** 当前上下文实际用到的那批 message entry（跳过被压缩掉的旧消息） */
function contextMessageEntries(session: Session): MessageEntry[] {
  const chain = session.chain();
  let compactionIdx = -1;
  for (let i = chain.length - 1; i >= 0; i--) {
    if (isCompactionEntry(chain[i])) {
      compactionIdx = i;
      break;
    }
  }
  let from = 0;
  if (compactionIdx !== -1) {
    const compaction = chain[compactionIdx] as CompactionEntry;
    const keptIdx = chain.findIndex((e) => e.id === compaction.firstKeptEntryId);
    from = keptIdx !== -1 && keptIdx <= compactionIdx ? keptIdx : compactionIdx + 1;
  }
  return chain.slice(from).filter(isMessageEntry);
}

function previousCompaction(chain: ReturnType<Session["chain"]>): CompactionEntry | null {
  for (let i = chain.length - 1; i >= 0; i--) {
    if (isCompactionEntry(chain[i])) return chain[i] as CompactionEntry;
  }
  return null;
}

/** 把结构化消息翻成摘要模型能读的纯文本 */
export function serializeConversation(messages: Message[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      const text = m.content.filter((b) => b.type === "text").map((b) => (b.type === "text" ? b.text : "")).join("");
      const calls = m.content.filter((b) => b.type === "tool_call");
      if (text.length > 0) parts.push(`[Assistant]\n${text}`);
      if (calls.length > 0) {
        parts.push(
          `[Assistant tool calls]\n${calls
            .map((c) => (c.type === "tool_call" ? `- ${c.name}(${JSON.stringify(c.args)})` : ""))
            .join("\n")}`,
        );
      }
    } else if (m.role === "tool") {
      for (const b of m.content) {
        if (b.type === "tool_result") {
          const body = b.content.length > 2000 ? `${b.content.slice(0, 2000)}\n...[truncated]` : b.content;
          parts.push(`[Tool result: ${b.name}${b.isError ? " (error)" : ""}]\n${body}`);
        }
      }
    } else {
      const text = m.content.filter((b) => b.type === "text").map((b) => (b.type === "text" ? b.text : "")).join("");
      parts.push(`[User]\n${text}`);
    }
  }
  return parts.join("\n\n");
}

/** 从尾部往前累加，够 keepRecentTokens 就停；切点必须落在 user 消息上 */
export function findCutPoint(entries: MessageEntry[], keepRecentTokens: number): number {
  let accumulated = 0;
  let cut = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    accumulated += estimateTokens([entries[i].message]);
    if (accumulated >= keepRecentTokens) {
      cut = i;
      break;
    }
  }
  if (cut >= entries.length) return -1;

  // 不能把 tool_call 和它的 tool_result 切开
  while (cut < entries.length && entries[cut].message.role !== "user") cut++;
  if (cut === 0 || cut >= entries.length) return -1;
  return cut;
}

const COMPACT_PROMPT = (conversation: string) => `You are a context compactor for a coding agent. Summarize the conversation below so the agent can continue the work. Do NOT continue the conversation, do not answer the user, do not call tools. Output only the summary.

<conversation>
${conversation}
</conversation>

Write a compact summary using these sections:
## Goal
## Constraints & Preferences
## Progress (Done / In Progress / Blocked)
## Key Decisions
## Next Steps
## Critical Context

Keep file paths, commands and identifiers exact.`;

async function summarizeWithProvider(provider: Provider, conversation: string): Promise<string> {
  const prompt: Message = { role: "user", content: [{ type: "text", text: COMPACT_PROMPT(conversation) }] };
  let text = "";
  for await (const event of provider.stream({ messages: [prompt], tools: [] })) {
    if (event.type === "text_delta") text += event.text;
    else if (event.type === "done") break;
  }
  return text;
}

export interface CompactOptions {
  provider: Provider;
  contextWindow: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  /** 注入自定义摘要逻辑（测试用）；默认调 provider */
  summarize?: (messages: Message[]) => Promise<string>;
}

/**
 * 超阈值就压一次：摘要掉上下文前半段，追加一条 compaction 记录。
 * 原文一条不删——只是不再进 messages() 的投影。
 */
export async function compactSession(session: Session, options: CompactOptions): Promise<boolean> {
  const messages = session.messages();
  if (!shouldCompact(messages, options)) return false;

  const entries = contextMessageEntries(session);
  const cut = findCutPoint(entries, options.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS);
  if (cut === -1) return false;

  const toSummarize = entries.slice(0, cut).map((e) => e.message);
  const previous = previousCompaction(session.chain());
  const conversation =
    (previous ? `[Previous summary]\n${previous.summary}\n\n` : "") + serializeConversation(toSummarize);

  const summary = options.summarize
    ? await options.summarize(toSummarize)
    : await summarizeWithProvider(options.provider, conversation);
  if (summary.trim().length === 0) return false;

  session.appendCompaction({
    summary,
    firstKeptEntryId: entries[cut].id,
    tokensBefore: estimateTokens(messages),
  });
  return true;
}
