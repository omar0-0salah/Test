import { AppointmentEta, EngineAppointment, EngineBreak } from './types.js';

export const DEFAULT_NOTIFY_THRESHOLD_MIN = 15;

export interface NotificationDecision {
  id: string;
  /** The new ETA the patient should be told about. */
  newEta: Date;
}

const MS_PER_MIN = 60_000;

/**
 * Decide which patients should receive a proactive "your time has shifted" push.
 *
 * A patient is notified only when their new ETA drifts more than `thresholdMin` from the
 * last value we told them (`lastNotifiedEta`), falling back to their booked window if we
 * have never pushed them an ETA. This is the anti-spam guarantee: small recomputes that
 * stay within the threshold produce no messages.
 */
export function computeNotifications(
  etas: AppointmentEta[],
  appointments: EngineAppointment[],
  thresholdMin: number = DEFAULT_NOTIFY_THRESHOLD_MIN,
): NotificationDecision[] {
  const byId = new Map(appointments.map((a) => [a.id, a]));
  const decisions: NotificationDecision[] = [];

  for (const eta of etas) {
    if (!eta.eta) continue; // only waiting patients have a projected start
    const appt = byId.get(eta.id);
    if (!appt) continue;

    const reference = appt.lastNotifiedEta ?? appt.targetWindowStart;
    if (!reference) continue; // nothing to compare against; booking confirmation covered them

    const driftMin = Math.abs(eta.eta.getTime() - reference.getTime()) / MS_PER_MIN;
    if (driftMin > thresholdMin) {
      decisions.push({ id: eta.id, newEta: eta.eta });
    }
  }

  return decisions;
}

/**
 * "Push my whole day back X minutes" — modeled as a break starting now, so it reuses the
 * exact same gap logic the ETA engine already applies for pauses.
 */
export function makeShiftBreak(now: Date, minutes: number, id = `shift-${now.getTime()}`): EngineBreak {
  return { id, startsAt: now, durationMin: minutes };
}
