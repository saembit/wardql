const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const HAS_TIME_PATTERN = /T\d{2}:\d{2}/;
const HAS_OFFSET_PATTERN = /(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses an ISO 8601 datetime the way the protocol reads it: a time with no offset is UTC.
 * JavaScript would read it in the host's local timezone, so the result would depend on the server
 * @params text - an ISO 8601 date or datetime string
 * @returns {Date} - the instant, an invalid Date when the text does not parse
 */
export function parseDatetime(text: string): Date {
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
  return ISO_DATETIME_PATTERN.test(value) && !Number.isNaN(parseDatetime(value).getTime());
}
