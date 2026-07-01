import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '@clinic/db';
import { MessagingProvider } from '@clinic/messaging';
import { login, resolveToken } from './auth.js';
import { buildBoard, buildPersonalStatus, buildPortalView } from './etaService.js';
import { dispatchNotifications, notifyAppointmentEvent } from './notifier.js';
import { runReminderSweep } from './reminders.js';
import { bilingual } from './messages.js';
import { AppointmentStatus } from '@clinic/core';
import { publish, subscribe } from './events.js';
import { now, setOffsetMinutes, advanceMinutes, getOffsetMinutes } from './clock.js';
import { describeError } from './errors.js';

/** Recompute side effects after any state change: push SSE + fire throttled notifications. */
async function afterChange(sessionId: string, provider: MessagingProvider) {
  await dispatchNotifications(sessionId, provider);
  publish(sessionId);
}

/** Default clinic start time (local hour) for an auto-created future session. */
const DEFAULT_SESSION_HOUR = 18;

/**
 * Find the session for a given day (YYYY-MM-DD, defaults to today), or create one. Lets the
 * secretary book patients into upcoming days that don't have a session yet. v1 is single
 * doctor/clinic, so we attach to the first doctor.
 */
async function getOrCreateSessionForDate(date?: string) {
  const day = date ? new Date(`${date}T00:00:00`) : new Date();
  const dayStart = new Date(day);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const existing = await prisma.session.findFirst({
    where: { plannedStartAt: { gte: dayStart, lt: dayEnd } },
    orderBy: { plannedStartAt: 'asc' },
  });
  if (existing) return existing;

  const doctor = await prisma.doctor.findFirstOrThrow();
  const plannedStartAt = new Date(dayStart);
  plannedStartAt.setHours(DEFAULT_SESSION_HOUR, 0, 0, 0);
  const isToday = dayStart.toDateString() === new Date().toDateString();

  return prisma.session.create({
    data: {
      clinicId: doctor.clinicId,
      doctorId: doctor.id,
      label: `Clinic ${dayStart.toLocaleDateString('en-CA')}`,
      plannedStartAt,
      // Today's session is live; future sessions are scheduled until their day arrives.
      status: isToday ? 'active' : 'scheduled',
    },
  });
}

export function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  const user = resolveToken(token);
  if (!user) {
    reply.code(401).send({ error: 'unauthorized' });
    return null;
  }
  return user;
}

export function registerRoutes(app: FastifyInstance, provider: MessagingProvider) {
  // ---- Meta ----
  app.get('/', async () => ({
    service: 'clinic-queue API',
    status: 'ok',
    note: 'This is the backend API. Open the portal (http://localhost:5173) or status page (http://localhost:5174).',
    endpoints: ['/health', '/api/board/:sessionId', '/api/status/:token', '/api/sse/:sessionId'],
  }));
  app.get('/health', async () => ({ ok: true }));

  // ---- Auth ----
  app.post('/api/login', async (req, reply) => {
    const { email, password } = req.body as { email: string; password: string };
    const result = await login(email, password);
    if (!result) return reply.code(401).send({ error: 'invalid credentials' });
    return result;
  });

  // ---- Portal (authenticated) ----
  // List sessions for a given day (calendar). `?date=YYYY-MM-DD`; defaults to today.
  app.get('/api/sessions', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { date } = req.query as { date?: string };

    const day = date ? new Date(`${date}T00:00:00`) : new Date();
    const dayStart = new Date(day);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const sessions = await prisma.session.findMany({
      where: { plannedStartAt: { gte: dayStart, lt: dayEnd } },
      orderBy: { plannedStartAt: 'asc' },
      include: {
        doctor: { include: { visitTypes: true } },
        _count: { select: { appointments: true } },
      },
    });
    return sessions.map((s) => ({
      id: s.id,
      label: s.label,
      doctorName: s.doctor.name,
      status: s.status,
      plannedStartAt: s.plannedStartAt,
      appointmentCount: s._count.appointments,
      visitTypes: s.doctor.visitTypes.map((v) => ({ id: v.id, name: v.name, durationMin: v.defaultDurationMin })),
    }));
  });

  // Visit types for the (single v1) doctor — available even on days with no session yet.
  app.get('/api/visit-types', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const doctor = await prisma.doctor.findFirstOrThrow({ include: { visitTypes: true } });
    return doctor.visitTypes.map((v) => ({ id: v.id, name: v.name, durationMin: v.defaultDurationMin }));
  });

  app.get('/api/sessions/:id', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    return buildPortalView(id);
  });

  // Patient flow events. Each maps to a real timestamp the ETA engine consumes, and stamps
  // the editing user's email onto `lastChangedBy` for the audit trail.
  const eventRoute = (
    path: string,
    apply: (id: string, body: any, by: string) => Promise<{ sessionId: string }>,
  ) => {
    app.post(path, async (req, reply) => {
      const user = requireAuth(req, reply);
      if (!user) return;
      const { id } = req.params as { id: string };
      const { sessionId } = await apply(id, req.body ?? {}, user.email);
      await afterChange(sessionId, provider);
      return buildPortalView(sessionId);
    });
  };

  eventRoute('/api/appointments/:id/arrive', async (id, _b, by) => {
    const a = await prisma.appointment.update({ where: { id }, data: { status: 'arrived', arrivedAt: now(), lastChangedBy: by } });
    return { sessionId: a.sessionId };
  });
  eventRoute('/api/appointments/:id/start', async (id, _b, by) => {
    const a = await prisma.appointment.update({ where: { id }, data: { status: 'in_consultation', startedAt: now(), lastChangedBy: by } });
    return { sessionId: a.sessionId };
  });
  eventRoute('/api/appointments/:id/end', async (id, body, by) => {
    const a = await prisma.appointment.update({
      where: { id },
      data: { status: 'done', endedAt: now(), privateNote: body.privateNote ?? undefined, lastChangedBy: by },
    });
    return { sessionId: a.sessionId };
  });
  eventRoute('/api/appointments/:id/no-show', async (id, _b, by) => {
    const a = await prisma.appointment.update({ where: { id }, data: { status: 'no_show', lastChangedBy: by } });
    return { sessionId: a.sessionId };
  });
  eventRoute('/api/appointments/:id/note', async (id, body, by) => {
    const a = await prisma.appointment.update({ where: { id }, data: { privateNote: body.privateNote ?? null, lastChangedBy: by } });
    return { sessionId: a.sessionId };
  });
  eventRoute('/api/appointments/:id/reorder', async (id, body, by) => {
    const a = await prisma.appointment.update({ where: { id }, data: { queuePosition: body.queuePosition, lastChangedBy: by } });
    return { sessionId: a.sessionId };
  });

  const VALID_STATUSES: AppointmentStatus[] = [
    'booked', 'confirmed', 'arrived', 'in_consultation', 'done', 'no_show', 'cancelled',
  ];

  // Cancel: explicitly tell the patient, then recompute (which pulls later patients earlier).
  app.post('/api/appointments/:id/cancel', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const a = await prisma.appointment.update({ where: { id }, data: { status: 'cancelled', lastChangedBy: user.email } });
    await notifyAppointmentEvent(id, 'cancelled', provider);
    await afterChange(a.sessionId, provider);
    return buildPortalView(a.sessionId);
  });

  // Generic status edit. Sets the matching real timestamp so the engine stays accurate,
  // and notifies the patient when the change is a cancellation.
  app.post('/api/appointments/:id/status', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const { status } = req.body as { status: AppointmentStatus };
    if (!VALID_STATUSES.includes(status)) return reply.code(400).send({ error: 'invalid status' });

    const data: Record<string, unknown> = { status, lastChangedBy: user.email };
    if (status === 'arrived') data.arrivedAt = now();
    if (status === 'in_consultation') data.startedAt = now();
    if (status === 'done') data.endedAt = now();
    const a = await prisma.appointment.update({ where: { id }, data });

    if (status === 'cancelled') await notifyAppointmentEvent(id, 'cancelled', provider);
    await afterChange(a.sessionId, provider);
    return buildPortalView(a.sessionId);
  });

  // Reschedule a patient's booked window (works for booked + in-queue patients). Always
  // notifies the patient of the new time, plus downstream patients via the drift pass.
  app.post('/api/appointments/:id/reschedule', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const { targetWindowStart } = req.body as { targetWindowStart: string | null };
    const newWindow = targetWindowStart ? new Date(targetWindowStart) : null;
    const a = await prisma.appointment.update({
      where: { id },
      // Clear the last-notified marker so the new time isn't suppressed by the drift check.
      data: { targetWindowStart: newWindow, lastNotifiedEta: null, lastChangedBy: user.email },
    });
    await notifyAppointmentEvent(id, 'rescheduled', provider, newWindow);
    await afterChange(a.sessionId, provider);
    return buildPortalView(a.sessionId);
  });

  // Remove a client/appointment entirely. Notify them it's cancelled before deleting.
  app.delete('/api/appointments/:id', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const appt = await prisma.appointment.findUnique({ where: { id } });
    if (!appt) return reply.code(404).send({ error: 'not found' });
    await notifyAppointmentEvent(id, 'cancelled', provider);
    await prisma.appointment.delete({ where: { id } });
    await afterChange(appt.sessionId, provider);
    return buildPortalView(appt.sessionId);
  });

  // Create a booking or walk-in (secretary). Creates the patient if needed, and — for
  // upcoming days — auto-creates that day's session so the secretary can book ahead.
  app.post('/api/appointments', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const b = req.body as {
      sessionId?: string;
      date?: string; // YYYY-MM-DD (used when there is no session yet for that day)
      time?: string; // HH:mm (the booked window on that day)
      name: string;
      phone?: string;
      lang?: string;
      visitTypeId: string;
      queuePosition?: number;
    };

    // Resolve the session: explicit id, else get-or-create the session for the given day.
    const session = b.sessionId
      ? await prisma.session.findUniqueOrThrow({ where: { id: b.sessionId } })
      : await getOrCreateSessionForDate(b.date);

    // Combine the day + chosen time into the booked window.
    let targetWindowStart: Date | null = null;
    if (b.time) {
      const dayStr = b.date ?? session.plannedStartAt.toLocaleDateString('en-CA');
      targetWindowStart = new Date(`${dayStr}T${b.time}:00`);
    }

    const last = await prisma.appointment.aggregate({
      where: { sessionId: session.id },
      _max: { queuePosition: true },
    });
    const patient = await prisma.patient.create({
      data: { name: b.name, phone: b.phone, lang: b.lang ?? 'ar' },
    });
    const appt = await prisma.appointment.create({
      data: {
        sessionId: session.id,
        patientId: patient.id,
        doctorId: session.doctorId,
        visitTypeId: b.visitTypeId,
        queuePosition: b.queuePosition ?? (last._max.queuePosition ?? 0) + 1,
        targetWindowStart,
        status: 'confirmed',
        statusToken: randomBytes(12).toString('hex'),
        lastChangedBy: user.email,
      },
    });
    await afterChange(session.id, provider);
    return { id: appt.id, statusToken: appt.statusToken, sessionId: session.id };
  });

  // Schedule one or more follow-up visits for the same patient, e.g. "every 1 week x4".
  // Each occurrence books into its day's session (auto-created), as a future "booked" visit.
  app.post('/api/appointments/:id/follow-ups', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const b = req.body as {
      everyDays?: number;
      everyWeeks?: number;
      occurrences?: number;
      time?: string;
      visitTypeId?: string;
    };

    const src = await prisma.appointment.findUniqueOrThrow({ where: { id }, include: { patient: true } });
    const intervalDays = b.everyDays ?? (b.everyWeeks ?? 1) * 7;
    const occurrences = Math.max(1, Math.min(b.occurrences ?? 1, 52)); // cap to a sane bound
    const visitTypeId = b.visitTypeId ?? src.visitTypeId;

    // Count from the day the source visit happened (or today if not yet ended).
    const base = new Date(src.endedAt ?? now());
    base.setHours(0, 0, 0, 0);

    const created: { id: string; date: string; sessionId: string }[] = [];
    for (let i = 1; i <= occurrences; i++) {
      const day = new Date(base);
      day.setDate(day.getDate() + intervalDays * i);
      const dayStr = day.toLocaleDateString('en-CA');
      const session = await getOrCreateSessionForDate(dayStr);
      const targetWindowStart = b.time ? new Date(`${dayStr}T${b.time}:00`) : null;
      const last = await prisma.appointment.aggregate({
        where: { sessionId: session.id },
        _max: { queuePosition: true },
      });
      const appt = await prisma.appointment.create({
        data: {
          sessionId: session.id,
          patientId: src.patientId,
          doctorId: session.doctorId,
          visitTypeId,
          queuePosition: (last._max.queuePosition ?? 0) + 1,
          targetWindowStart,
          status: 'booked',
          statusToken: randomBytes(12).toString('hex'),
          followUpOfId: src.id,
          lastChangedBy: user.email,
        },
      });
      created.push({ id: appt.id, date: dayStr, sessionId: session.id });
    }

    // Confirm to the patient; the 5-day/3-day reminders go out automatically later.
    const dates = created.map((c) => c.date).join(', ');
    const text = bilingual(
      `Your follow-up appointments are scheduled: ${dates}. You'll get a reminder before each.`,
      `تم تحديد مواعيد المتابعة: ${dates}. سيصلك تذكير قبل كل موعد.`,
    );
    await provider.send({ to: src.patient.telegramId ?? src.patientId, text });

    return { created };
  });

  // ---- Breaks / push-back ----
  app.post('/api/sessions/:id/breaks', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const b = req.body as { durationMin: number; reason?: string };
    await prisma.break.create({ data: { sessionId: id, startsAt: now(), durationMin: b.durationMin, reason: b.reason } });
    await afterChange(id, provider);
    return buildPortalView(id);
  });
  app.post('/api/breaks/:id/resume', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const br = await prisma.break.update({ where: { id }, data: { endedAt: now() } });
    await afterChange(br.sessionId, provider);
    return buildPortalView(br.sessionId);
  });
  app.post('/api/sessions/:id/push-back', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const b = req.body as { minutes: number };
    // "Push my day back X min" reuses the break mechanism: a gap starting now.
    await prisma.break.create({ data: { sessionId: id, startsAt: now(), durationMin: b.minutes, reason: 'Day pushed back' } });
    await afterChange(id, provider);
    return buildPortalView(id);
  });

  // ---- Public (no auth) ----
  app.get('/api/board/:sessionId', async (req) => {
    const { sessionId } = req.params as { sessionId: string };
    return buildBoard(sessionId);
  });
  app.get('/api/status/:token', async (req) => {
    const { token } = req.params as { token: string };
    return buildPersonalStatus(token);
  });

  // SSE live board stream.
  app.get('/api/sse/:sessionId', async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    const sendBoard = async () => {
      try {
        const board = await buildBoard(sessionId);
        reply.raw.write(`data: ${JSON.stringify(board)}\n\n`);
      } catch (err) {
        const d = describeError(err, `sse:board:${sessionId}`);
        console.error(`[ERROR ${d.ref}] ${d.where} -> ${d.type}: ${d.message}`, err);
        reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: `${d.type}: ${d.message}`, ref: d.ref })}\n\n`);
      }
    };
    await sendBoard();
    const unsubscribe = subscribe(sessionId, () => void sendBoard());
    const keepAlive = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);

    req.raw.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // ---- Dev: clock override for simulating a session ----
  app.post('/api/dev/clock', async (req) => {
    const b = req.body as { setMinutes?: number; advanceMinutes?: number };
    if (typeof b.setMinutes === 'number') setOffsetMinutes(b.setMinutes);
    if (typeof b.advanceMinutes === 'number') advanceMinutes(b.advanceMinutes);
    const sessions = await prisma.session.findMany({ select: { id: true } });
    for (const s of sessions) await afterChange(s.id, provider);
    return { offsetMinutes: getOffsetMinutes(), now: now() };
  });

  // Dev: run the follow-up reminder sweep immediately (5-day / 3-day notifications).
  app.post('/api/dev/run-reminders', async () => {
    const sent = await runReminderSweep(provider);
    return { sent };
  });
}
