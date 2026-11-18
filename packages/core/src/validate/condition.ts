import { wardError, type ErrorPath, type WardError } from "../errors";
import { isScalar } from "../schema/common";
import { isComparison, type Comparison } from "../schema/filter";
import type { PolicyFilter, PolicyValue } from "../schema/policy";
import { childEntries } from "./filter";
import { SET_OPERATORS } from "./values";

// Principal attributes have no declared type, so only the value's shape can be checked
function describeShapeProblem(comparison: Comparison<PolicyValue>, hasPrincipalRefs: boolean): string | null {
  const { op, value } = comparison;
  if (hasPrincipalRefs && typeof value === "object" && value !== null && "$principal" in value) {
    return null;
  }
  if (op === "isNull") {
    return typeof value === "boolean" ? null : "isNull takes true or false";
  }
  if (SET_OPERATORS.has(op)) {
    const isList = Array.isArray(value) && value.length > 0 && value.every(isScalar);
    return isList ? null : `\`${op}\` takes a non empty array of strings, numbers, or booleans`;
  }
  if (op === "startsWith") {
    return typeof value === "string" ? null : "startsWith takes a string";
  }
  return isScalar(value) ? null : `\`${op}\` takes a single string, number, or boolean`;
}

/**
 * Checks every literal comparison in a rule's condition or row filter for the right shape
 * @params condition - the `when` condition or row filter
 * @params path - JSON path of the condition inside the policy
 * @params hasPrincipalRefs - whether principal references defer value checks until planning
 * @returns {WardError | null} - INVALID_POLICY pointing at the bad value, or null
 */
export function checkConditionShape(condition: PolicyFilter, path: ErrorPath, hasPrincipalRefs = false): WardError | null {
  if (!isComparison(condition)) {
    for (const [child, childPath] of childEntries(condition, path)) {
      const error = checkConditionShape(child, childPath, hasPrincipalRefs);
      if (error) {
        return error;
      }
    }
    return null;
  }

  const problem = describeShapeProblem(condition, hasPrincipalRefs);
  return problem ? wardError("INVALID_POLICY", `Condition on \`${condition.field}\`: ${problem}`, [...path, "value"]) : null;
}
