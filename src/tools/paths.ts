import path from "node:path";

/**
 * 把模型给的路径解析到工作区内；越界（../、指向外面的绝对路径）直接抛错。
 * 只是词法检查，不解析符号链接 —— 学习版够用，生产要补 realpath。
 */
export function resolveInside(cwd: string, input: string): string {
  if (input.trim().length === 0) throw new Error("missing argument: path");
  const abs = path.resolve(cwd, input);
  const rel = path.relative(cwd, abs);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`path escapes the workspace: ${input}`);
  }
  return abs;
}
