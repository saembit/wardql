// At most millisecond precision, since a finer value would be silently truncated and the
// planner and the database would then compare different instants
const ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const HAS_TIME_PATTERN = /T\d{2}:\d{2}/;
const HAS_OFFSET_PATTERN = /(Z|[+-]\d{2}:\d{2})$/;

function hasValidCalendarFields(parts: RegExpExecArray): boolean {
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = parts;
  // Check wall clock fields before applying the offset, which may cross a day or year boundary
  const calendar = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  const actual = [calendar.getUTCFullYear(), calendar.getUTCMonth() + 1, calendar.getUTCDate(),
    calendar.getUTCHours(), calendar.getUTCMinutes(), calendar.getUTCSeconds()];
  const expected = [year, month, day, hour, minute, second].map(Number);
  return actual.every((value, index) => value === expected[index]);
}

/**
 * Parses an ISO 8601 datetime the way the protocol reads it: a time with no offset is UTC.
 * JavaScript would read it in the host's local timezone, so the result would depend on the server.
 * More than three fractional second digits is not a datetime, it is never truncated
 * @params text - an ISO 8601 date or datetime string
 * @returns {Date} - the instant, an invalid Date when the text does not parse
 */
export function parseDatetime(text: string): Date {
  const parts = ISO_DATETIME_PATTERN.exec(text);
  if (!parts || !hasValidCalendarFields(parts)) {
    return new Date(Number.NaN);
  }
  // Date only strings are already UTC in JavaScript, only a bare time needs the Z
  const isLocalTime = HAS_TIME_PATTERN.test(text) && !HAS_OFFSET_PATTERN.test(text);
  return new Date(isLocalTime ? `${text}Z` : text);
}

/**
 * Checks that a string is an ISO 8601 date or datetime that parses to a real instant
 * @params value - the candidate string
 * @returns {boolean} - true when the value is a usable datetime
 */
export function isDatetime(value: string): boolean {
  return !Number.isNaN(parseDatetime(value).getTime());
}
