import type { FastifyInstance } from 'fastify';
import { prisma } from '@clinic/db';
import { requireAuth } from './routes.js';
import { DocumentStorage, buildStorageKey } from './storage.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME = /^(image\/|application\/pdf$|application\/msword|application\/vnd\.|text\/plain$)/;

type MedicineInput = { name: string; dosage?: string; instructions?: string };
type LabTestInput = { name: string; notes?: string };

/** Shape a prescription (with its medicines + lab tests) for API responses. */
const prescriptionInclude = { medicines: true, labTests: true } as const;

/** Full visit + records history for a patient, newest first. */
async function getPatientHistory(patientId: string) {
  const [patient, appointments, prescriptions, documents] = await Promise.all([
    prisma.patient.findUniqueOrThrow({ where: { id: patientId } }),
    prisma.appointment.findMany({
      where: { patientId },
      orderBy: [{ endedAt: 'desc' }, { createdAt: 'desc' }],
      include: { visitType: true },
    }),
    prisma.prescription.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
      include: prescriptionInclude,
    }),
    prisma.document.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' } }),
  ]);

  return {
    patient: { id: patient.id, name: patient.name, phone: patient.phone, lang: patient.lang },
    visits: appointments.map((a) => ({
      id: a.id,
      date: a.endedAt ?? a.targetWindowStart ?? a.createdAt,
      visitType: a.visitType.name,
      status: a.status,
      noteToDoctor: a.noteToDoctor,
    })),
    prescriptions: prescriptions.map(serializePrescription),
    documents: documents.map(serializeDocument),
  };
}

const serializePrescription = (p: {
  id: string;
  appointmentId: string | null;
  diagnosis: string;
  createdBy: string;
  createdAt: Date;
  medicines: { id: string; name: string; dosage: string | null; instructions: string | null }[];
  labTests: { id: string; name: string; notes: string | null }[];
}) => ({
  id: p.id,
  appointmentId: p.appointmentId,
  diagnosis: p.diagnosis,
  createdBy: p.createdBy,
  createdAt: p.createdAt,
  medicines: p.medicines.map((m) => ({ name: m.name, dosage: m.dosage, instructions: m.instructions })),
  labTests: p.labTests.map((t) => ({ name: t.name, notes: t.notes })),
});

const serializeDocument = (d: {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  appointmentId: string | null;
  uploadedBy: string;
  createdAt: Date;
}) => ({
  id: d.id,
  fileName: d.fileName,
  mimeType: d.mimeType,
  sizeBytes: d.sizeBytes,
  appointmentId: d.appointmentId,
  uploadedBy: d.uploadedBy,
  createdAt: d.createdAt,
});

export function registerMedicalRoutes(app: FastifyInstance, storage: DocumentStorage) {
  // ── Documents ──────────────────────────────────────────────────────────────
  // Upload a document (photo/PDF/...) for a patient, optionally tied to a visit.
  app.post('/api/patients/:id/documents', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id: patientId } = req.params as { id: string };
    const { appointmentId } = req.query as { appointmentId?: string };

    const file = await req.file({ limits: { fileSize: MAX_FILE_BYTES } });
    if (!file) return reply.code(400).send({ error: 'no file provided' });
    if (!ALLOWED_MIME.test(file.mimetype)) {
      return reply.code(415).send({ error: `unsupported file type: ${file.mimetype}` });
    }

    const data = await file.toBuffer();
    if (file.file.truncated) return reply.code(413).send({ error: 'file too large (max 10MB)' });

    const storageKey = buildStorageKey(patientId, file.filename);
    await storage.save(storageKey, data);

    const doc = await prisma.document.create({
      data: {
        patientId,
        appointmentId: appointmentId ?? null,
        fileName: file.filename,
        mimeType: file.mimetype,
        sizeBytes: data.length,
        storageKey,
        uploadedBy: user.email,
      },
    });
    return serializeDocument(doc);
  });

  // Stream a document inline (image/pdf render in the browser).
  app.get('/api/documents/:id', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const doc = await prisma.document.findUnique({ where: { id } });
    if (!doc) return reply.code(404).send({ error: 'not found' });
    const bytes = await storage.read(doc.storageKey);
    return reply
      .header('Content-Type', doc.mimeType)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(doc.fileName)}"`)
      .send(bytes);
  });

  app.delete('/api/documents/:id', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    const doc = await prisma.document.findUnique({ where: { id } });
    if (!doc) return reply.code(404).send({ error: 'not found' });
    await storage.remove(doc.storageKey);
    await prisma.document.delete({ where: { id } });
    return { ok: true };
  });

  // ── Prescriptions ────────────────────────────────────────────────────────────
  // Upsert the prescription for a visit (one per appointment): diagnosis + medicines + labs.
  app.post('/api/appointments/:id/prescription', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { id: appointmentId } = req.params as { id: string };
    const body = req.body as { diagnosis: string; medicines?: MedicineInput[]; labTests?: LabTestInput[] };

    const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
    if (!appt) return reply.code(404).send({ error: 'appointment not found' });

    // One prescription per visit: replace any existing one for this appointment.
    await prisma.prescription.deleteMany({ where: { appointmentId } });

    const created = await prisma.prescription.create({
      data: {
        patientId: appt.patientId,
        appointmentId,
        diagnosis: body.diagnosis ?? '',
        createdBy: user.email,
        medicines: { create: (body.medicines ?? []).filter((m) => m.name?.trim()).map((m) => ({
          name: m.name.trim(),
          dosage: m.dosage?.trim() || null,
          instructions: m.instructions?.trim() || null,
        })) },
        labTests: { create: (body.labTests ?? []).filter((t) => t.name?.trim()).map((t) => ({
          name: t.name.trim(),
          notes: t.notes?.trim() || null,
        })) },
      },
      include: prescriptionInclude,
    });
    return serializePrescription(created);
  });

  // ── Patient history (staff) ──────────────────────────────────────────────────
  app.get('/api/patients/:id/history', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { id } = req.params as { id: string };
    return getPatientHistory(id);
  });

  // ── Patient-facing (read-only, via status token) ─────────────────────────────
  // Resolve a status token to its patient, returning that patient's own records only.
  const patientForToken = async (token: string) => {
    const appt = await prisma.appointment.findUnique({ where: { statusToken: token } });
    return appt?.patientId ?? null;
  };

  app.get('/api/status/:token/records', async (req, reply) => {
    const { token } = req.params as { token: string };
    const patientId = await patientForToken(token);
    if (!patientId) return reply.code(404).send({ error: 'not found' });
    const [prescriptions, documents] = await Promise.all([
      prisma.prescription.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' }, include: prescriptionInclude }),
      prisma.document.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { prescriptions: prescriptions.map(serializePrescription), documents: documents.map(serializeDocument) };
  });

  app.get('/api/status/:token/documents/:docId', async (req, reply) => {
    const { token, docId } = req.params as { token: string; docId: string };
    const patientId = await patientForToken(token);
    if (!patientId) return reply.code(404).send({ error: 'not found' });
    const doc = await prisma.document.findUnique({ where: { id: docId } });
    // Authorize: the document must belong to the token's own patient.
    if (!doc || doc.patientId !== patientId) return reply.code(404).send({ error: 'not found' });
    const bytes = await storage.read(doc.storageKey);
    return reply
      .header('Content-Type', doc.mimeType)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(doc.fileName)}"`)
      .send(bytes);
  });
}
