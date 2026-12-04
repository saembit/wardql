import { isScalar, type Operator, type Scalar } from "../schema/common";
import { isComparison, type FilterValue } from "../schema/filter";
import type { Condition } from "../schema/policy";
import { readPrincipalPath, type Principal } from "../schema/principal";
import { isDatetime, parseDatetime } from "../validate/datetime";

/** Three valued truth: null means unknown, which happens when a claim is missing */
export type Truth = boolean | null;

function toComparable(input: unknown): number | null {
  if (typeof input === "number") {
    return Number.isFinite(input) ? input : null;
  }
  // A datetime with no offset is UTC, so matching never depends on the server's timezone
  return typeof input === "string" && isDatetime(input) ? parseDatetime(input).getTime() : null;
}

// Numbers compare numerically, ISO datetimes by instant, anything else is unknown
function compareOrdered(actual: unknown, op: Operator, value: FilterValue | undefined): Truth {
  const left = toComparable(actual);
  const right = toComparable(value);
  if (left === null || right === null || typeof actual !== typeof value) {
    return null;
  }

  switch (op) {
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
    case "gt":
      return left > right;
    default:
      return left >= right;
  }
}

// Same JS type on both sides, otherwise the comparison means nothing
function isSameScalarType(actual: unknown, value: unknown): actual is Scalar {
  return isScalar(actual) && isScalar(value) && typeof actual === typeof value;
}

function compareMembership(actual: unknown, value: FilterValue | undefined): Truth {
  if (!Array.isArray(value) || !isScalar(actual)) {
    return null;
  }
  const list = value as readonly Scalar[];
  if (!list.some((item) => typeof item === typeof actual)) {
    return null;
  }
  return list.includes(actual);
}

// Array membership. A member that is not a scalar, or an array with no member of the literal's
// type, is a wrongly shaped claim and so unknown. An empty array contains nothing, a definite false
function compareContains(actual: unknown, value: FilterValue | undefined): Truth {
  if (!Array.isArray(actual) || !isScalar(value)) {
    return null;
  }
  if (actual.length === 0) {
    return false;
  }
  const members: readonly unknown[] = actual;
  const isWellShaped = members.every(isScalar) && members.some((member) => typeof member === typeof value);
  return isWellShaped ? members.includes(value) : null;
}

/**
 * Compares one principal attribute. A missing or wrongly shaped attribute is unknown for every
 * operator except isNull, and unknown never satisfies a rule, even under `not`. `contains` is
 * array membership only, so `"superadmin"` never contains `"admin"`
 * @params actual - the principal attribute
 * @params op - the operator
 * @params value - the literal from the policy
 * @returns {Truth} - true, false, or null when unknown
 */
export function compareAttribute(actual: unknown, op: Operator, value: FilterValue | undefined): Truth {
  const isMissing = actual === undefined || actual === null;
  if (op === "isNull") {
    return isMissing === value;
  }
  if (isMissing) {
    return null;
  }

  switch (op) {
    case "eq":
      return isSameScalarType(actual, value) ? actual === value : null;
    case "ne":
      return isSameScalarType(actual, value) ? actual !== value : null;
    case "in":
      return compareMembership(actual, value);
    case "nin": {
      const isMember = compareMembership(actual, value);
      return isMember === null ? null : !isMember;
    }
    case "contains":
      return compareContains(actual, value);
    case "startsWith":
      return typeof actual === "string" && typeof value === "string" ? actual.startsWith(value) : null;
    default:
      return compareOrdered(actual, op, value);
  }
}

/**
 * Evaluates a condition with Kleene logic: false beats unknown in `and`, true beats unknown in `or`
 * @params condition - the condition tree
 * @params principal - the verified principal
 * @returns {Truth} - true, false, or null when unknown
 */
export function evaluateTruth(condition: Condition, principal: Principal): Truth {
  if (isComparison(condition)) {
    return compareAttribute(readPrincipalPath(principal, condition.field), condition.op, condition.value);
  }
  if ("not" in condition) {
    const inner = evaluateTruth(condition.not, principal);
    return inner === null ? null : !inner;
  }

  const results = ("and" in condition ? condition.and : condition.or).map((child) => evaluateTruth(child, principal));
  const decisive = "and" in condition ? false : true;
  if (results.includes(decisive)) {
    return decisive;
  }
  return results.includes(null) ? null : !decisive;
}

/**
 * Evaluates a rule's `when` condition. Only a definite true matches
 * @params condition - the condition tree
 * @params principal - the verified principal
 * @returns {boolean} - whether the rule applies
 */
export function evaluateCondition(condition: Condition, principal: Principal): boolean {
  return evaluateTruth(condition, principal) === true;
}
