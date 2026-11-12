import { z } from "zod";
import { fromZodError } from "../errors";
import { fail, ok, type Result } from "../result";

/**
 * The verified identity a request runs as. The host builds this from a verified token,
 * it never comes from the LLM
 */
export const principalSchema = z.strictObject({
  sub: z.string().min(1).describe("The end user the request is on behalf of"),
  act: z.string().min(1).optional().describe("The agent or bot acting for the user"),
  claims: z.record(z.string(), z.json()).default({}),
});

export type Principal = z.output<typeof principalSchema>;
export type PrincipalInput = z.input<typeof principalSchema>;

// A path into a principal: `sub`, `act`, or `claims.<key>[.<key>...]`
export const PRINCIPAL_PATH_PATTERN = /^(sub|act|claims(\.[^.]+)+)$/;

export const principalPathSchema = z
  .string()
  .regex(PRINCIPAL_PATH_PATTERN, "Must be `sub`, `act`, or `claims.<name>`");

export function parsePrincipal(input: unknown): Result<Principal> {
  const parsed = principalSchema.safeParse(input);
  if (!parsed.success) {
    return fail(fromZodError("INVALID_REQUEST", parsed.error));
  }
  return ok(parsed.data);
}

/**
 * Reads a dotted path out of a principal
 * @params principal - the verified principal
 * @params path - `sub`, `act`, or `claims.<key>...`
 * @returns {unknown} - the value, or undefined when absent
 */
export function readPrincipalPath(principal: Principal, path: string): unknown {
  const [head, ...rest] = path.split(".");
  if (head === "sub") {
    return principal.sub;
  }
  if (head === "act") {
    return principal.act;
  }

  // Walk claims one key at a time, bailing as soon as the shape stops matching
  let current: unknown = principal.claims;
  for (const key of rest) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    if (!Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
