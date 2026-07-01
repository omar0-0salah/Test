import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { FakeMessagingProvider } from '@clinic/messaging';
import { prisma } from '@clinic/db';
import { buildServer } from './server.js';
import { DocumentStorage } from './storage.js';
import { resetClock, setOffsetMinutes } from './clock.js';

/** In-memory document storage so tests never touch disk. */
class InMemoryStorage implements DocumentStorage {
  readonly files = new Map<string, Buffer>();
  async save(key: string, data: Buffer) { this.files.set(key, data); }
  async read(key: string) {
    const b = this.files.get(key);
    if (!b) throw new Error('not found');
    return b;
  }
  async remove(key: string) { this.files.delete(key); }
}

const provider = new FakeMessagingProvider();
const storage = new InMemoryStorage();
let app: FastifyInstance;
let token: string;
let sessionId: string;
let patientId0: string;
const apptIds: string[] = [];

/** A Date relative to real now (the engine clock starts at real now with zero offset). */
const inMin = (m: number) => new Date(Date.now() + m * 60_000);

beforeAll(async () => {
  app = await buildServer(provider, storage);

  // Reuse the seeded portal user, doctor, clinic, and a 20-min visit type.
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { email: 'secretary@clinic.test', password: 'password' },
  });
  token = login.json().token;

  const doctor = await prisma.doctor.findFirstOrThrow();
  const visitType = await prisma.visitType.findFirstOrThrow({ where: { defaultDurationMin: 20 } });

  const session = await prisma.session.create({
    data: {
      clinicId: doctor.clinicId,
      doctorId: doctor.id,
      label: 'TEST SESSION',
      plannedStartAt: inMin(0),
      status: 'active',
    },
  });
  sessionId = session.id;

  const windows = [inMin(0), inMin(20), inMin(40)];
  for (let i = 0; i < windows.length; i++) {
    const patient = await prisma.patient.create({ data: { name: `Test P${i}`, lang: 'en' } });
    if (i === 0) patientId0 = patient.id;
    const appt = await prisma.appointment.create({
      data: {
        sessionId,
        patientId: patient.id,
        doctorId: doctor.id,
        visitTypeId: visitType.id,
        queuePosition: i + 1,
        targetWindowStart: windows[i],
        status: 'confirmed',
        statusToken: `test-token-${i}-${Date.now()}`,
      },
    });
    apptIds.push(appt.id);
  }
});

afterEach(() => {
  resetClock();
  provider.clear();
});

afterAll(async () => {
  // Remove every appointment belonging to the test patients (covers follow-ups in other
  // sessions too), then any now-empty auto-created sessions, then the patients.
  const patients = await prisma.patient.findMany({ where: { name: { startsWith: 'Test P' } } });
  const pids = patients.map((p) => p.id);
  const theirAppts = await prisma.appointment.findMany({ where: { patientId: { in: pids } } });
  const touchedSessions = [...new Set(theirAppts.map((a) => a.sessionId))];
  // Medical records reference patients/appointments — remove them first (medicines/labTests
  // cascade on prescription delete).
  await prisma.prescription.deleteMany({ where: { patientId: { in: pids } } });
  await prisma.document.deleteMany({ where: { patientId: { in: pids } } });
  await prisma.appointment.deleteMany({ where: { patientId: { in: pids } } });
  await prisma.session.delete({ where: { id: sessionId } }).catch(() => {});
  for (const sid of touchedSessions) {
    const remaining = await prisma.appointment.count({ where: { sessionId: sid } });
    if (remaining === 0) await prisma.session.deleteMany({ where: { id: sid, label: { startsWith: 'Clinic ' } } });
  }
  await prisma.patient.deleteMany({ where: { id: { in: pids } } });
  await app.close();
  await prisma.$disconnect();
});

const auth = () => ({ authorization: `Bearer ${token}` });

describe('API integration', () => {
  it('returns the portal view with all appointments', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}`, headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.appointments).toHaveLength(3);
    expect(body.summary.waitingCount).toBe(3);
  });

  it('rejects unauthenticated portal access', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}` });
    expect(res.statusCode).toBe(401);
  });

  it('a consultation running over propagates delay to later patients', async () => {
    await app.inject({ method: 'POST', url: `/api/appointments/${apptIds[0]}/start`, headers: auth() });
    // Fast-forward 40 min: patient 0 (20-min visit) is now 20 min over.
    await app.inject({ method: 'POST', url: '/api/dev/clock', payload: { advanceMinutes: 40 }, headers: auth() });

    const body = (await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}`, headers: auth() })).json();
    const p1 = body.appointments.find((a: any) => a.id === apptIds[1]);
    expect(body.summary.nowServingId ?? body.summary.behindByMin).toBeTruthy();
    expect(p1.delayVsTargetMin).toBeGreaterThanOrEqual(15);
  });

  it('notifies on a big shift but not on repeated small recomputes (anti-spam)', async () => {
    // Reset notification memory so this test is independent of earlier ones.
    await prisma.appointment.updateMany({ where: { sessionId }, data: { lastNotifiedEta: null } });
    // Big jump -> later patients drift well past the 15-min threshold.
    await app.inject({ method: 'POST', url: '/api/dev/clock', payload: { advanceMinutes: 40 }, headers: auth() });
    const firstBatch = provider.sent.length;
    expect(firstBatch).toBeGreaterThan(0);

    provider.clear();
    // No real time change -> no new ETAs beyond threshold -> no messages.
    await app.inject({ method: 'POST', url: '/api/dev/clock', payload: { advanceMinutes: 0 }, headers: auth() });
    expect(provider.sent.length).toBe(0);
  });

  it('cancelling an appointment notifies that patient', async () => {
    provider.clear();
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[2]}/cancel`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    // The cancelled patient gets an explicit message (in addition to any downstream drift).
    const cancelled = await prisma.appointment.findUnique({ where: { id: apptIds[2] }, include: { patient: true } });
    expect(provider.sent.some((m) => m.to === (cancelled!.patient.telegramId ?? cancelled!.patientId))).toBe(true);
    expect(cancelled!.status).toBe('cancelled');
  });

  it('rescheduling notifies the patient of the new time', async () => {
    provider.clear();
    const newWindow = inMin(90).toISOString();
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[1]}/reschedule`,
      headers: auth(),
      payload: { targetWindowStart: newWindow },
    });
    expect(res.statusCode).toBe(200);
    const appt = await prisma.appointment.findUnique({ where: { id: apptIds[1] }, include: { patient: true } });
    expect(provider.sent.some((m) => m.to === (appt!.patient.telegramId ?? appt!.patientId))).toBe(true);
  });

  it('rejects an invalid status', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[0]}/status`,
      headers: auth(),
      payload: { status: 'teleported' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('removes an appointment and notifies the patient', async () => {
    const doctor = await prisma.doctor.findFirstOrThrow();
    const vt = await prisma.visitType.findFirstOrThrow();
    const patient = await prisma.patient.create({ data: { name: 'Test PX', lang: 'en' } });
    const appt = await prisma.appointment.create({
      data: {
        sessionId,
        patientId: patient.id,
        doctorId: doctor.id,
        visitTypeId: vt.id,
        queuePosition: 99,
        status: 'confirmed',
        statusToken: `test-px-${Date.now()}`,
      },
    });
    provider.clear();
    const res = await app.inject({ method: 'DELETE', url: `/api/appointments/${appt.id}`, headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(provider.sent.some((m) => m.to === patient.id)).toBe(true);
    expect(await prisma.appointment.findUnique({ where: { id: appt.id } })).toBeNull();
    await prisma.patient.delete({ where: { id: patient.id } });
  });

  it('tolerates empty-body POSTs with a JSON content-type (the resume/arrive bug)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[0]}/arrive`,
      headers: { ...auth(), 'content-type': 'application/json' }, // no payload
    });
    expect(res.statusCode).toBe(200);
  });

  it('returns an explainable, reportable error on failure', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/appointments/does-not-exist/start',
      headers: auth(),
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const body = res.json();
    expect(body.type).toBeTruthy(); // the JS error type name
    expect(body.ref).toBeTruthy(); // reference id to match the server log
    expect(body.report).toContain('support');
  });

  it('lists sessions for a selected day and stamps the editor on changes', async () => {
    const today = new Date().toLocaleDateString('en-CA');
    const res = await app.inject({ method: 'GET', url: `/api/sessions?date=${today}`, headers: auth() });
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list.some((s: any) => s.id === sessionId)).toBe(true);
    expect(list[0]).toHaveProperty('appointmentCount');

    // A far-past day should not include today's test session.
    const past = await app.inject({ method: 'GET', url: '/api/sessions?date=2020-01-01', headers: auth() });
    expect(past.json().some((s: any) => s.id === sessionId)).toBe(false);

    // lastChangedBy records who made the change.
    await app.inject({ method: 'POST', url: `/api/appointments/${apptIds[0]}/arrive`, headers: auth() });
    const appt = await prisma.appointment.findUnique({ where: { id: apptIds[0] } });
    expect(appt!.lastChangedBy).toBe('secretary@clinic.test');
  });

  it('books a patient on an upcoming day, auto-creating that day session', async () => {
    const vt = await prisma.visitType.findFirstOrThrow();
    const futureDate = '2099-12-31';
    const res = await app.inject({
      method: 'POST',
      url: '/api/appointments',
      headers: auth(),
      payload: { date: futureDate, time: '18:30', name: 'Future P', visitTypeId: vt.id, lang: 'en' },
    });
    expect(res.statusCode).toBe(200);
    const created = res.json();
    expect(created.sessionId).toBeTruthy();

    // The new session shows up under that calendar day.
    const list = await app.inject({ method: 'GET', url: `/api/sessions?date=${futureDate}`, headers: auth() });
    expect(list.json().some((s: any) => s.id === created.sessionId)).toBe(true);

    // Cleanup the future session + its patient.
    const appt = await prisma.appointment.findUnique({ where: { id: created.id } });
    await prisma.appointment.delete({ where: { id: created.id } });
    await prisma.session.delete({ where: { id: created.sessionId } });
    if (appt) await prisma.patient.delete({ where: { id: appt.patientId } });
  });

  it('schedules recurring follow-ups and sends 5-day/3-day reminders', async () => {
    const vt = await prisma.visitType.findFirstOrThrow();
    // Weekly x3 follow-ups for the patient of apptIds[0].
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[0]}/follow-ups`,
      headers: auth(),
      payload: { everyWeeks: 1, occurrences: 3, time: '18:00', visitTypeId: vt.id },
    });
    expect(res.statusCode).toBe(200);
    const { created } = res.json();
    expect(created).toHaveLength(3);

    // Move the clock so the first follow-up (≈7 days out) is exactly 5 days away, then sweep.
    setOffsetMinutes(2 * 24 * 60); // +2 days -> 7-day appt is now 5 days out
    provider.clear();
    const sweep1 = await app.inject({ method: 'POST', url: '/api/dev/run-reminders', headers: auth() });
    expect(sweep1.json().sent).toBeGreaterThanOrEqual(1);

    // Running the sweep again at the same time sends nothing (deduped).
    provider.clear();
    const sweep2 = await app.inject({ method: 'POST', url: '/api/dev/run-reminders', headers: auth() });
    expect(sweep2.json().sent).toBe(0);

    // Cleanup the created follow-up appointments + any now-empty sessions they made.
    const sessionIds = [...new Set(created.map((c) => c.sessionId))];
    await prisma.appointment.deleteMany({ where: { id: { in: created.map((c) => c.id) } } });
    for (const sid of sessionIds) {
      const remaining = await prisma.appointment.count({ where: { sessionId: sid } });
      if (remaining === 0) await prisma.session.delete({ where: { id: sid } }).catch(() => {});
    }
  });

  it('uploads a document and streams it back', async () => {
    const boundary = '----testboundary';
    const fileBytes = Buffer.from('\x89PNG\r\n\x1a\n fake image bytes');
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="scan.png"\r\nContent-Type: image/png\r\n\r\n`),
      fileBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await app.inject({
      method: 'POST',
      url: `/api/patients/${patientId0}/documents?appointmentId=${apptIds[0]}`,
      headers: { ...auth(), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(up.statusCode).toBe(200);
    const doc = up.json();
    expect(doc.fileName).toBe('scan.png');
    expect(doc.mimeType).toBe('image/png');

    const get = await app.inject({ method: 'GET', url: `/api/documents/${doc.id}`, headers: auth() });
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toContain('image/png');
    expect(Buffer.from(get.rawPayload).equals(fileBytes)).toBe(true);
  });

  it('rejects an unsupported file type', async () => {
    const boundary = '----testboundary2';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.exe"\r\nContent-Type: application/x-msdownload\r\n\r\n`),
      Buffer.from('MZ malicious'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await app.inject({
      method: 'POST',
      url: `/api/patients/${patientId0}/documents`,
      headers: { ...auth(), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(up.statusCode).toBe(415);
  });

  it('saves a prescription and surfaces it in patient history', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[0]}/prescription`,
      headers: auth(),
      payload: {
        diagnosis: 'Acute pharyngitis',
        medicines: [{ name: 'Amoxicillin', dosage: '500mg', instructions: '3x/day for 7 days' }],
        labTests: [{ name: 'CBC' }],
      },
    });
    expect(res.statusCode).toBe(200);

    const hist = await app.inject({ method: 'GET', url: `/api/patients/${patientId0}/history`, headers: auth() });
    expect(hist.statusCode).toBe(200);
    const body = hist.json();
    expect(body.prescriptions[0].diagnosis).toBe('Acute pharyngitis');
    expect(body.prescriptions[0].medicines[0].name).toBe('Amoxicillin');
    expect(body.prescriptions[0].labTests[0].name).toBe('CBC');
    expect(body.visits.length).toBeGreaterThanOrEqual(1);
  });

  it('replaces the prescription on re-submit (one per visit)', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/appointments/${apptIds[0]}/prescription`,
      headers: auth(),
      payload: { diagnosis: 'Revised diagnosis', medicines: [], labTests: [] },
    });
    const count = await prisma.prescription.count({ where: { appointmentId: apptIds[0] } });
    expect(count).toBe(1);
  });

  it('lets a patient read their own records but not another patient via token', async () => {
    // Patient 0's own token sees patient 0's prescriptions/documents.
    const appt0 = await prisma.appointment.findFirstOrThrow({ where: { patientId: patientId0 } });
    const myRecords = await app.inject({ method: 'GET', url: `/api/status/${appt0.statusToken}/records` });
    expect(myRecords.statusCode).toBe(200);
    expect(myRecords.json().prescriptions.length).toBeGreaterThanOrEqual(1);

    // A different patient's token must NOT expose patient 0's document.
    const myDoc = await prisma.document.findFirstOrThrow({ where: { patientId: patientId0 } });
    const otherAppt = await prisma.appointment.findFirstOrThrow({
      where: { patientId: { not: patientId0 }, statusToken: { not: null } },
    });
    const cross = await app.inject({ method: 'GET', url: `/api/status/${otherAppt.statusToken}/documents/${myDoc.id}` });
    expect(cross.statusCode).toBe(404);
  });

  it('serves a public board without auth', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/board/${sessionId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessionLabel).toBe('TEST SESSION');
  });
});
