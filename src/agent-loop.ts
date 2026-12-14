import type { LoopOptions, LoopResult, Message } from "./types.ts";

export class MaxStepsError extends Error {
  readonly steps: number;

  constructor(steps: number) {
    super(`agent loop exceeded maxSteps (${steps})`);
    this.name = "MaxStepsError";
    this.steps = steps;
  }
}

/**
 * helio 的核心：一个极小的 tool-calling agent loop。
 *
 * 行为契约写在 test/agent-loop.test.ts 和 README 里。
 * 现在它还没实现——这是留给你自己的。
 */
export async function runAgent(
  messages: Message[],
  options: LoopOptions,
): Promise<LoopResult> {
  throw new Error("runAgent not implemented yet");
}
