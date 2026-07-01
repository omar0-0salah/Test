import { prisma } from '@clinic/db';
import { MessagingProvider } from '@clinic/messaging';
import { now } from './clock.js';
import { describeError } from './errors.js';
import { bilingual, dateEn, dateAr, timeEn, timeAr } from './messages.js';

/** Days before an appointment at which we send advance reminders. */
export const REMINDER_DAYS = [5, 3] as const;

const startOfDay = (d: Date) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

/** Whole calendar days from `from` to `to` (positive = in the future). */
const calendarDaysUntil = (to: Date, from: Date) =>
  Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000);

/**
 * Sweep upcoming appointments and send the 5-day and 3-day reminders. Each reminder is
 * stamped (reminder5SentAt / reminder3SentAt) so it is sent at most once, which also makes
 * the sweep safe to run frequently. Returns how many reminders were sent.
 */
export async function runReminderSweep(provider: MessagingProvider): Promise<number> {
  const today = now();
  // Only future, still-pending appointments with a known time can be reminded.
  const upcoming = await prisma.appointment.findMany({
    where: {
      status: { in: ['booked', 'confirmed'] },
      targetWindowStart: { gte: startOfDay(today) },
    },
    include: { patient: true },
  });

  let sent = 0;
  for (const appt of upcoming) {
    if (!appt.targetWindowStart) continue;
    const daysUntil = calendarDaysUntil(appt.targetWindowStart, today);

    for (const mark of REMINDER_DAYS) {
      const already = mark === 5 ? appt.reminder5SentAt : appt.reminder3SentAt;
      if (daysUntil !== mark || already) continue;

      const w = appt.targetWindowStart;
      const text = bilingual(
        `Reminder: you have a follow-up appointment in ${mark} days — ${dateEn(w)} at ${timeEn(w)}.`,
        `تذكير: لديك موعد متابعة بعد ${mark} أيام، يوم ${dateAr(w)} الساعة ${timeAr(w)}.`,
      );

      try {
        await provider.send({ to: appt.patient.telegramId ?? appt.patientId, text });
        await prisma.appointment.update({
          where: { id: appt.id },
          data: mark === 5 ? { reminder5SentAt: today } : { reminder3SentAt: today },
        });
        sent += 1;
      } catch (err) {
        const d = describeError(err, `reminder:${mark}d:${appt.id}`);
        console.error(`[ERROR ${d.ref}] ${d.where} -> ${d.type}: ${d.message}`, err);
      }
    }
  }
  return sent;
}
