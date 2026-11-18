import { wardError, type ErrorPath, type WardError } from "../errors";
import { isScalar } from "../schema/common";
import { isComparison, type Comparison, type FilterValue } from "../schema/filter";
import type { Condition } from "../schema/policy";
import { childEntries } from "./filter";
import { SET_OPERATORS } from "./values";

// Principal attributes have no declared type, so only the value's shape can be checked
function describeShapeProblem(comparison: Comparison<FilterValue>): string | null {
  const { op, value } = comparison;
  if (op === "isNull") {
    return typeof value === "boolean" ? null : "isNull takes true or false";
  }
  if (SET_OPERATORS.has(op)) {
    const isList = Array.isArray(value) && value.length > 0 && value.every(isScalar);
    return isList ? null : `\`${op}\` takes a non empty array of strings, numbers, or booleans`;
  }
  return isScalar(value) ? null : `\`${op}\` takes a single string, number, or boolean`;
}

/**
 * Checks every comparison in a rule's `when` for a value of the right shape. A malformed one
 * would evaluate to a definite false, so a deny rule built on it would silently never fire
 * @params condition - the `when` condition
 * @params path - JSON path of the condition inside the policy
 * @returns {WardError | null} - INVALID_POLICY pointing at the bad value, or null
 */
export function checkConditionShape(condition: Condition, path: ErrorPath): WardError | null {
  if (!isComparison(condition)) {
    for (const [child, childPath] of childEntries(condition, path)) {
      const error = checkConditionShape(child, childPath);
      if (error) {
        return error;
      }
    }
    return null;
  }

  const problem = describeShapeProblem(condition);
  return problem ? wardError("INVALID_POLICY", `Condition on \`${condition.field}\`: ${problem}`, [...path, "value"]) : null;
}
