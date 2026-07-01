import { prisma, Prisma } from '@clinic/db';
import {
  computeEtas,
  computeNotifications,
  EngineAppointment,
  EngineBreak,
  EngineResult,
} from '@clinic/core';
import { now } from './clock.js';

const sessionWithRelations = Prisma.validator<Prisma.SessionDefaultArgs>()({
  include: {
    breaks: true,
    appointments: { include: { visitType: true, patient: true } },
  },
});
type SessionWithRelations = Prisma.SessionGetPayload<typeof sessionWithRelations>;

/**
 * Load a session (with appointments/patients/visitTypes/breaks in one round trip) and run
 * the pure engine against it. Callers reuse `session` instead of re-querying the same rows —
 * each extra round trip costs real latency on a remote DB, so duplicate fetches are avoided
 * on purpose (see buildBoard/buildPortalView below).
 */
export async function computeSessionEtas(sessionId: string): Promise<{
  session: SessionWithRelations;
  result: EngineResult;
  appointments: EngineAppointment[];
}> {
  const session = await prisma.session.findUniqueOrThrow({
    where: { id: sessionId },
    ...sessionWithRelations,
  });

  const appointments: EngineAppointment[] = session.appointments.map((a) => ({
    id: a.id,
    queuePosition: a.queuePosition,
    targetWindowStart: a.targetWindowStart,
    durationMin: a.visitType.defaultDurationMin,
    status: a.status as EngineAppointment['status'],
    startedAt: a.startedAt,
    lastNotifiedEta: a.lastNotifiedEta,
  }));

  const breaks: EngineBreak[] = session.breaks.map((b) => ({
    id: b.id,
    startsAt: b.startsAt,
    durationMin: b.durationMin,
    endedAt: b.endedAt,
  }));

  const result = computeEtas({
    now: now(),
    sessionPlannedStartAt: session.plannedStartAt,
    appointments,
    breaks,
  });

  return { session, result, appointments };
}

/** Public-facing board payload for the live status page (no private data). */
export async function buildBoard(sessionId: string) {
  const { session, result } = await computeSessionEtas(sessionId);
  // Reuse the appointments we already fetched in computeSessionEtas instead of a second query.
  const posById = new Map(session.appointments.map((a) => [a.id, a.queuePosition]));

  return {
    sessionLabel: session.label,
    nowServing: result.summary.nowServingId ? posById.get(result.summary.nowServingId) ?? null : null,
    behindByMin: result.summary.behindByMin,
    waitingCount: result.summary.waitingCount,
    queue: result.perAppointment
      .filter((e) => e.eta && (e.status === 'booked' || e.status === 'confirmed' || e.status === 'arrived'))
      .map((e) => ({ position: posById.get(e.id) ?? null, eta: e.eta, peopleAhead: e.peopleAhead })),
  };
}

/** Full portal view for the secretary: every appointment with patient + ETA + notes. */
export async function buildPortalView(sessionId: string) {
  const { session, result } = await computeSessionEtas(sessionId);
  // Reuse session.appointments/breaks from computeSessionEtas — no second/third round trip.
  const appts = [...session.appointments].sort((a, b) => a.queuePosition - b.queuePosition);
  const breaks = session.breaks.filter((b) => !b.endedAt);
  const etaById = new Map(result.perAppointment.map((e) => [e.id, e]));

  const rows = appts.map((a) => {
    const e = etaById.get(a.id);
    return {
      id: a.id,
      queuePosition: a.queuePosition,
      patientId: a.patientId,
      patientName: a.patient.name,
      phone: a.patient.phone,
      lang: a.patient.lang,
      visitType: a.visitType.name,
      durationMin: a.visitType.defaultDurationMin,
      status: a.status,
      targetWindowStart: a.targetWindowStart,
      noteToDoctor: a.noteToDoctor,
      privateNote: a.privateNote,
      lastChangedBy: a.lastChangedBy,
      eta: e?.eta ?? null,
      peopleAhead: e?.peopleAhead ?? 0,
      delayVsTargetMin: e?.delayVsTargetMin ?? null,
    };
  });

  // Next-patient glance: the first waiting patient, with their note + recent visit history.
  const nextWaiting = rows.find((r) => ['booked', 'confirmed', 'arrived'].includes(r.status));
  let nextPatient = null;
  if (nextWaiting) {
    const patient = appts.find((a) => a.id === nextWaiting.id)!.patient;
    const history = await prisma.appointment.findMany({
      where: { patientId: patient.id, status: 'done' },
      orderBy: { endedAt: 'desc' },
      take: 3,
      include: { visitType: true },
    });
    nextPatient = {
      ...nextWaiting,
      history: history.map((h) => ({ date: h.endedAt, visitType: h.visitType.name })),
    };
  }

  return {
    // Explicit pick: `session` now carries the full relational object (appointments/breaks
    // nested inside), so spreading it would duplicate the `rows`/`activeBreaks` below.
    session: { id: session.id, label: session.label, plannedStartAt: session.plannedStartAt },
    summary: result.summary,
    activeBreaks: breaks.map((b) => ({ id: b.id, startsAt: b.startsAt, durationMin: b.durationMin, reason: b.reason })),
    appointments: rows,
    nextPatient,
  };
}

/** Personal status payload for one patient (resolved via their status token). */
export async function buildPersonalStatus(statusToken: string) {
  const appt = await prisma.appointment.findUniqueOrThrow({
    where: { statusToken },
    include: { patient: true },
  });
  const { result } = await computeSessionEtas(appt.sessionId);
  const mine = result.perAppointment.find((e) => e.id === appt.id);
  return {
    name: appt.patient.name,
    lang: appt.patient.lang,
    status: appt.status,
    eta: mine?.eta ?? null,
    peopleAhead: mine?.peopleAhead ?? 0,
    delayVsTargetMin: mine?.delayVsTargetMin ?? null,
    behindByMin: result.summary.behindByMin,
  };
}

export { computeNotifications };
