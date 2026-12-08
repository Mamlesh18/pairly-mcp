/**
 * All game time comes from the server clock, never from a client.
 * Tests move the clock forward with advanceClock instead of faking global timers,
 * so the MongoDB driver's own timers are unaffected.
 */
let offsetMs = 0;

export function now(): Date {
  return new Date(Date.now() + offsetMs);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function addHours(date: Date, hours: number): Date {
  return addMinutes(date, hours * 60);
}

/** Test helper: move the server clock forward. */
export function advanceClock(ms: number): void {
  offsetMs += ms;
}

/** Test helper: put the server clock back to real time. */
export function resetClock(): void {
  offsetMs = 0;
}
