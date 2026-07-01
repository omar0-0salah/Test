import { prisma } from '@clinic/db';
import { MessagingProvider } from '@clinic/messaging';
import { dispatchNotifications } from './notifier.js';
import { runReminderSweep } from './reminders.js';
import { publish } from './events.js';
import { describeError } from './errors.js';

/**
 * 60s tick: recompute every active session so a consultation running over is reflected
 * live (ETAs drift even when nobody clicks anything), pushing SSE + notifications.
 *
 * Wrapped so a failure in one session is logged with an explainable message and never
 * crashes the timer or blocks the other sessions.
 */
export function startScheduler(provider: MessagingProvider, intervalMs = 60_000) {
  const tick = async () => {
    let sessions: { id: string }[] = [];
    try {
      sessions = await prisma.session.findMany({ where: { status: 'active' }, select: { id: true } });
    } catch (err) {
      const d = describeError(err, 'scheduler:listSessions');
      console.error(`[ERROR ${d.ref}] ${d.where} -> ${d.type}: ${d.message}`, err);
      return;
    }
    for (const s of sessions) {
      try {
        await dispatchNotifications(s.id, provider);
        publish(s.id);
      } catch (err) {
        const d = describeError(err, `scheduler:session:${s.id}`);
        console.error(`[ERROR ${d.ref}] ${d.where} -> ${d.type}: ${d.message}`, err);
      }
    }

    // Advance follow-up reminders (5-day / 3-day). Deduped via columns, so safe each tick.
    try {
      await runReminderSweep(provider);
    } catch (err) {
      const d = describeError(err, 'scheduler:reminderSweep');
      console.error(`[ERROR ${d.ref}] ${d.where} -> ${d.type}: ${d.message}`, err);
    }
  };
  const handle = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(handle);
}
