/**
 * The CalDAV error types, in their own module so `recurrence.ts` can throw one
 * without importing `caldav.ts` (which imports `recurrence.ts` in turn).
 * Both are re-exported from `caldav.ts`, which stays the public entry point.
 */

/** A configuration problem: a secret is missing. Never carries a value. */
export class CalDavConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalDavConfigError";
  }
}

/**
 * Anything that makes the calendar unreadable or unwritable, including a
 * recurrence rule the local expander does not support. Both booking routes map
 * this to a 502 with the phone fallback, so throwing it is how this module
 * fails closed. Messages never include a credential or an event detail.
 */
export class CalDavError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "CalDavError";
    this.status = status;
  }
}
