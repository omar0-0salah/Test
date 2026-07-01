import {
  AppointmentEta,
  EngineAppointment,
  EngineBreak,
  EngineInput,
  EngineResult,
  WAITING_STATUSES,
} from './types.js';

const MS_PER_MIN = 60_000;

const addMinutes = (d: Date, min: number): Date => new Date(d.getTime() + min * MS_PER_MIN);
const maxDate = (a: Date, b: Date): Date => (a.getTime() >= b.getTime() ? a : b);
const diffMin = (a: Date, b: Date): number => Math.round((a.getTime() - b.getTime()) / MS_PER_MIN);

const isWaiting = (a: EngineAppointment) => WAITING_STATUSES.includes(a.status);

/**
 * Push a time forward past any unfinished break that overlaps it.
 *
 * A break that has been ended early (`endedAt` set) is already reflected in real
 * timestamps, so it no longer pushes future ETAs. We loop until stable because pushing
 * past one break can land inside another.
 */
function applyBreaks(t: Date, breaks: EngineBreak[]): Date {
  let result = t;
  let moved = true;
  while (moved) {
    moved = false;
    for (const b of breaks) {
      if (b.endedAt) continue;
      const end = addMinutes(b.startsAt, b.durationMin);
      if (b.startsAt.getTime() <= result.getTime() && result.getTime() < end.getTime()) {
        result = end;
        moved = true;
      }
    }
  }
  return result;
}

/**
 * Compute live ETAs for every appointment in a session.
 *
 * Hybrid model: each waiting patient is projected at `max(queue cursor, booked window)`,
 * so the result respects both the order of the queue and the time the patient booked.
 * The cursor accounts for a consultation currently running over and for any active breaks.
 */
export function computeEtas(input: EngineInput): EngineResult {
  const { now, sessionPlannedStartAt } = input;
  const breaks = input.breaks ?? [];

  const ordered = [...input.appointments].sort((a, b) => a.queuePosition - b.queuePosition);

  const inConsultation = ordered.find((a) => a.status === 'in_consultation');

  // The doctor's projected free time. If someone is being seen, project from their actual
  // start + expected duration (but never earlier than now). Otherwise from now / planned start.
  let cursor: Date;
  if (inConsultation) {
    const startedAt = inConsultation.startedAt ?? now;
    cursor = maxDate(now, addMinutes(startedAt, inConsultation.durationMin));
  } else {
    cursor = maxDate(now, sessionPlannedStartAt);
  }
  cursor = applyBreaks(cursor, breaks);

  const perAppointment: AppointmentEta[] = [];
  let peopleSeenSoFar = inConsultation ? 1 : 0; // the in-consultation patient is "ahead" of everyone waiting
  let firstWaitingDelay: number | null = null;

  for (const appt of ordered) {
    if (!isWaiting(appt)) {
      // done / cancelled / no_show / in_consultation: no projected start.
      perAppointment.push({
        id: appt.id,
        eta: appt.status === 'in_consultation' ? (appt.startedAt ?? now) : null,
        peopleAhead: appt.status === 'in_consultation' ? 0 : 0,
        delayVsTargetMin: null,
        status: appt.status,
      });
      continue;
    }

    let projectedStart = appt.targetWindowStart
      ? maxDate(cursor, appt.targetWindowStart)
      : cursor;
    projectedStart = applyBreaks(projectedStart, breaks);

    const delayVsTargetMin = appt.targetWindowStart
      ? diffMin(projectedStart, appt.targetWindowStart)
      : null;

    if (firstWaitingDelay === null) firstWaitingDelay = delayVsTargetMin ?? 0;

    perAppointment.push({
      id: appt.id,
      eta: projectedStart,
      peopleAhead: peopleSeenSoFar,
      delayVsTargetMin,
      status: appt.status,
    });

    cursor = addMinutes(projectedStart, appt.durationMin);
    peopleSeenSoFar += 1;
  }

  const waitingCount = ordered.filter(isWaiting).length;

  return {
    perAppointment,
    summary: {
      nowServingId: inConsultation?.id ?? null,
      behindByMin: Math.max(0, firstWaitingDelay ?? 0),
      waitingCount,
    },
  };
}
