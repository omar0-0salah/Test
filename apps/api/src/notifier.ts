import { prisma } from '@clinic/db';
import { MessagingProvider } from '@clinic/messaging';
import { computeSessionEtas, computeNotifications } from './etaService.js';
import { describeError } from './errors.js';
import { bilingual, timeEn, timeAr } from './messages.js';

/**
 * Run the engine's notification pass for a session and dispatch one message per patient
 * whose ETA drifted past the threshold, then record the new ETA so we don't re-notify for
 * the same shift. This is the anti-spam guarantee from the plan.
 */
export async function dispatchNotifications(
  sessionId: string,
  provider: MessagingProvider,
): Promise<number> {
  const { result, appointments } = await computeSessionEtas(sessionId);
  const decisions = computeNotifications(result.perAppointment, appointments);
  if (decisions.length === 0) return 0;

  const appts = await prisma.appointment.findMany({
    where: { id: { in: decisions.map((d) => d.id) } },
    include: { patient: true },
  });
  const byId = new Map(appts.map((a) => [a.id, a]));

  let sentCount = 0;
  for (const d of decisions) {
    const appt = byId.get(d.id);
    if (!appt) continue;
    const text = bilingual(
      `Appointment update: you're now expected at about ${timeEn(d.newEta)}.`,
      `تحديث موعدك: من المتوقع دخولك حوالي ${timeAr(d.newEta)}.`,
    );

    // A single patient's send/update failing must not stop the rest of the batch.
    try {
      // Phase 1 has no chat channel; address by patient id via the console provider.
      await provider.send({ to: appt.patient.telegramId ?? appt.patientId, text });
      await prisma.appointment.update({ where: { id: d.id }, data: { lastNotifiedEta: d.newEta } });
      sentCount += 1;
    } catch (err) {
      const info = describeError(err, `notify:drift:${d.id}`);
      console.error(`[ERROR ${info.ref}] ${info.where} -> ${info.type}: ${info.message}`, err);
    }
  }

  return sentCount;
}

/**
 * Send a one-off notification for an explicit secretary action (cancellation or a time
 * change). These are distinct from the drift-based pass: the affected patient must always
 * be told, even though their own ETA may not have "drifted" in the engine sense.
 */
export async function notifyAppointmentEvent(
  appointmentId: string,
  kind: 'cancelled' | 'rescheduled',
  provider: MessagingProvider,
  newWindow?: Date | null,
): Promise<void> {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { patient: true },
  });
  if (!appt) return;

  let text: string;
  if (kind === 'cancelled') {
    text = bilingual(
      'Your appointment has been cancelled. Please contact the clinic to rebook.',
      'تم إلغاء موعدك. برجاء التواصل مع العيادة لإعادة الحجز.',
    );
  } else {
    const when = newWindow ?? appt.targetWindowStart;
    text = bilingual(
      `Your appointment time has been changed${when ? ` to about ${timeEn(when)}` : ''}.`,
      `تم تغيير موعدك${when ? ` إلى حوالي ${timeAr(when)}` : ''}.`,
    );
  }

  await provider.send({ to: appt.patient.telegramId ?? appt.patientId, text });
}
