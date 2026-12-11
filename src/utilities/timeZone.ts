/**
 * The user's time zone, e.g. `Asia/Jakarta`. Decides which calendar day is "today" for
 * overdue / due-soon and recurrence. `NEXT_PUBLIC_` so the browser uses the same zone as the server.
 * Unset falls back to UTC, never to the runtime's zone: that is UTC on the server but the user's own
 * zone in the browser, so the two would disagree on "today" (and on hydration) part of every day.
 */
export const APP_TIME_ZONE = process.env.NEXT_PUBLIC_TIME_ZONE || 'UTC'
