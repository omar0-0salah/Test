/**
 * Injectable clock. In production it's just `new Date()`, but a dev-only offset lets us
 * fast-forward an entire clinic session to watch ETAs and notifications behave — the same
 * "clock-override" the plan calls for in manual testing.
 */
let offsetMs = 0;

export const now = (): Date => new Date(Date.now() + offsetMs);

export const setOffsetMinutes = (minutes: number): void => {
  offsetMs = minutes * 60_000;
};

export const advanceMinutes = (minutes: number): void => {
  offsetMs += minutes * 60_000;
};

export const getOffsetMinutes = (): number => Math.round(offsetMs / 60_000);

export const resetClock = (): void => {
  offsetMs = 0;
};
