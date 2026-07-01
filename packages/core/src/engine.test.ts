import { describe, it, expect } from 'vitest';
import { computeEtas } from './engine.js';
import { computeNotifications, makeShiftBreak } from './notifications.js';
import { EngineAppointment, EngineBreak } from './types.js';

/** Build a Date at June 29 2026, local time — used as the clinic's wall clock in tests. */
const at = (h: number, m: number): Date => new Date(2026, 5, 29, h, m, 0, 0);

/** Minutes between two engine times, for concise assertions. */
const mins = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 60_000);

function appt(partial: Partial<EngineAppointment> & Pick<EngineAppointment, 'id' | 'queuePosition'>): EngineAppointment {
  return {
    targetWindowStart: null,
    durationMin: 20,
    status: 'arrived',
    ...partial,
  };
}

const etaOf = (result: ReturnType<typeof computeEtas>, id: string) =>
  result.perAppointment.find((e) => e.id === id)!;

describe('computeEtas', () => {
  it('on-time day: every ETA equals its booked window', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, targetWindowStart: at(18, 0), durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, targetWindowStart: at(18, 20), durationMin: 20 }),
      appt({ id: 'c', queuePosition: 3, targetWindowStart: at(18, 40), durationMin: 20 }),
    ];
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts });

    expect(etaOf(r, 'a').eta).toEqual(at(18, 0));
    expect(etaOf(r, 'b').eta).toEqual(at(18, 20));
    expect(etaOf(r, 'c').eta).toEqual(at(18, 40));
    expect(r.summary.behindByMin).toBe(0);
  });

  it('a consultation running 20 min over shifts every later patient by ~20 min', () => {
    const appts = [
      // Patient a started at 18:00, expected 20 min (should have ended 18:20) but it is now 18:40.
      appt({ id: 'a', queuePosition: 1, targetWindowStart: at(18, 0), status: 'in_consultation', startedAt: at(18, 0), durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, targetWindowStart: at(18, 20), durationMin: 20 }),
      appt({ id: 'c', queuePosition: 3, targetWindowStart: at(18, 40), durationMin: 20 }),
    ];
    const r = computeEtas({ now: at(18, 40), sessionPlannedStartAt: at(18, 0), appointments: appts });

    expect(etaOf(r, 'b').delayVsTargetMin).toBe(20);
    expect(etaOf(r, 'c').delayVsTargetMin).toBe(20);
    expect(r.summary.nowServingId).toBe('a');
    expect(r.summary.behindByMin).toBe(20);
  });

  it('respects the later booked window when the queue slot comes up early', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, targetWindowStart: at(18, 0), durationMin: 10 }),
      appt({ id: 'b', queuePosition: 2, targetWindowStart: at(18, 40), durationMin: 20 }),
    ];
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts });

    // a frees the doctor at 18:10, but b booked 18:40 — b waits for the window, not the queue.
    expect(etaOf(r, 'b').eta).toEqual(at(18, 40));
    expect(etaOf(r, 'b').delayVsTargetMin).toBe(0);
  });

  it('inserts a walk-in mid-queue and recomputes order/ETAs', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, durationMin: 20 }),
      appt({ id: 'w', queuePosition: 2, durationMin: 20 }), // walk-in slotted second
      appt({ id: 'b', queuePosition: 3, durationMin: 20 }),
    ];
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts });

    expect(etaOf(r, 'a').eta).toEqual(at(18, 0));
    expect(etaOf(r, 'w').eta).toEqual(at(18, 20));
    expect(etaOf(r, 'b').eta).toEqual(at(18, 40));
    expect(etaOf(r, 'w').peopleAhead).toBe(1);
    expect(etaOf(r, 'b').peopleAhead).toBe(2);
  });

  it('a no-show is skipped and pulls later patients earlier', () => {
    const base = [
      appt({ id: 'a', queuePosition: 1, durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, durationMin: 20 }),
      appt({ id: 'c', queuePosition: 3, durationMin: 20 }),
    ];
    const withAll = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: base });
    expect(etaOf(withAll, 'c').eta).toEqual(at(18, 40));

    const noShow = base.map((a) => (a.id === 'b' ? { ...a, status: 'no_show' as const } : a));
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: noShow });

    expect(etaOf(r, 'b').eta).toBeNull();
    expect(etaOf(r, 'c').eta).toEqual(at(18, 20)); // pulled 20 min earlier
  });

  it('a 20-min break pushes everyone after it by 20 min', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, durationMin: 20 }),
      appt({ id: 'c', queuePosition: 3, durationMin: 20 }),
    ];
    const breaks: EngineBreak[] = [{ id: 'br', startsAt: at(18, 20), durationMin: 20 }];
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts, breaks });

    expect(etaOf(r, 'a').eta).toEqual(at(18, 0));
    expect(etaOf(r, 'b').eta).toEqual(at(18, 40)); // was 18:20, +20 for the break
    expect(etaOf(r, 'c').eta).toEqual(at(19, 0)); // was 18:40, +20
  });

  it('ending a break early pulls later ETAs back in', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, durationMin: 20 }),
    ];
    const ongoing: EngineBreak[] = [{ id: 'br', startsAt: at(18, 20), durationMin: 20 }];
    const ended: EngineBreak[] = [{ id: 'br', startsAt: at(18, 20), durationMin: 20, endedAt: at(18, 25) }];

    const withBreak = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts, breaks: ongoing });
    const resumed = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts, breaks: ended });

    expect(etaOf(withBreak, 'b').eta).toEqual(at(18, 40));
    expect(etaOf(resumed, 'b').eta).toEqual(at(18, 20)); // gap removed, pulled back in
  });

  it('"push my day back X min" shifts every remaining patient by X', () => {
    const appts = [
      appt({ id: 'a', queuePosition: 1, durationMin: 20 }),
      appt({ id: 'b', queuePosition: 2, durationMin: 20 }),
    ];
    const shift = makeShiftBreak(at(18, 0), 30);
    const r = computeEtas({ now: at(18, 0), sessionPlannedStartAt: at(18, 0), appointments: appts, breaks: [shift] });

    expect(mins(etaOf(r, 'a').eta!, at(18, 0))).toBe(30);
    expect(mins(etaOf(r, 'b').eta!, at(18, 0))).toBe(50); // 30 shift + 20 for a
  });
});

describe('computeNotifications', () => {
  const appts = [
    appt({ id: 'a', queuePosition: 1, targetWindowStart: at(18, 30), durationMin: 20 }),
  ];

  it('notifies only when the ETA drifts more than the threshold', () => {
    const big = computeNotifications([{ id: 'a', eta: at(18, 50), peopleAhead: 0, delayVsTargetMin: 20, status: 'arrived' }], appts);
    expect(big).toHaveLength(1);

    const small = computeNotifications([{ id: 'a', eta: at(18, 40), peopleAhead: 0, delayVsTargetMin: 10, status: 'arrived' }], appts);
    expect(small).toHaveLength(0);
  });

  it('compares against the last notified ETA when present', () => {
    const withLast = [{ ...appts[0]!, lastNotifiedEta: at(18, 45) }];
    const r = computeNotifications([{ id: 'a', eta: at(18, 50), peopleAhead: 0, delayVsTargetMin: 20, status: 'arrived' }], withLast);
    expect(r).toHaveLength(0); // only 5 min from what we last told them
  });

  it('does not notify appointments without an ETA', () => {
    const r = computeNotifications([{ id: 'a', eta: null, peopleAhead: 0, delayVsTargetMin: null, status: 'done' }], appts);
    expect(r).toHaveLength(0);
  });
});
