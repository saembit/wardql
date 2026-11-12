import { wardError, type WardError } from "../errors";

export const RAW_MAX_DEPTH = 64;
export const RAW_MAX_NODES = 10_000;

/**
 * Bounds untrusted JSON before schema parsing so deep or huge inputs cannot blow the stack.
 * Iterative on purpose, recursion here would be the very thing it guards against
 * @params value - untrusted input
 * @returns {WardError | null} - QUERY_TOO_COMPLEX or null
 */
export function checkRawSize(value: unknown): WardError | null {
  const stack: [unknown, number][] = [[value, 1]];
  let nodes = 0;

  while (stack.length > 0) {
    const [current, depth] = stack.pop() as [unknown, number];
    nodes += 1;
    if (depth > RAW_MAX_DEPTH || nodes > RAW_MAX_NODES) {
      return wardError("QUERY_TOO_COMPLEX", "Query is too large or too deeply nested");
    }
    if (current === null || typeof current !== "object") {
      continue;
    }
    for (const child of Object.values(current)) {
      stack.push([child, depth + 1]);
    }
  }
  return null;
}
