import { randomBytes, scryptSync } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/** Hash a password as `salt:hash` (hex). Mirrored by the API's auth verification. */
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

/** A Date today at the given local hour/minute. */
function todayAt(hour: number, minute = 0): Date {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function main() {
  // Clean slate (dev only).
  await prisma.break.deleteMany();
  await prisma.appointment.deleteMany();
  await prisma.session.deleteMany();
  await prisma.visitType.deleteMany();
  await prisma.patient.deleteMany();
  await prisma.doctor.deleteMany();
  await prisma.clinic.deleteMany();
  await prisma.portalUser.deleteMany();

  const clinic = await prisma.clinic.create({
    data: {
      name: 'Cairo Family Clinic',
      lat: 30.0444,
      lng: 31.2357,
      mapLink: 'https://maps.google.com/?q=30.0444,31.2357',
      timezone: 'Africa/Cairo',
    },
  });

  const doctor = await prisma.doctor.create({
    data: { clinicId: clinic.id, name: 'Dr. Mona Hassan' },
  });

  const newPatient = await prisma.visitType.create({
    data: { doctorId: doctor.id, name: 'New patient', defaultDurationMin: 20 },
  });
  const followUp = await prisma.visitType.create({
    data: { doctorId: doctor.id, name: 'Follow-up', defaultDurationMin: 10 },
  });

  const session = await prisma.session.create({
    data: {
      clinicId: clinic.id,
      doctorId: doctor.id,
      label: `Evening ${new Date().toISOString().slice(0, 10)}`,
      plannedStartAt: todayAt(18, 0),
      status: 'active',
    },
  });

  // A spread of patients across visit types and statuses for a realistic demo board.
  const demo = [
    { name: 'Ahmed Saleh', lang: 'ar', type: newPatient, window: todayAt(18, 0), status: 'done', pos: 1 },
    { name: 'Sara Ibrahim', lang: 'ar', type: followUp, window: todayAt(18, 20), status: 'in_consultation', pos: 2 },
    { name: 'John Miller', lang: 'en', type: newPatient, window: todayAt(18, 40), status: 'arrived', pos: 3 },
    { name: 'Fatma Ali', lang: 'ar', type: followUp, window: todayAt(19, 0), status: 'confirmed', pos: 4 },
    { name: 'Omar Khaled', lang: 'ar', type: newPatient, window: todayAt(19, 20), status: 'booked', pos: 5 },
  ];

  for (const d of demo) {
    const patient = await prisma.patient.create({
      data: { name: d.name, lang: d.lang, phone: '+2010' + Math.floor(10000000 + Math.random() * 80000000) },
    });
    await prisma.appointment.create({
      data: {
        sessionId: session.id,
        patientId: patient.id,
        doctorId: doctor.id,
        visitTypeId: d.type.id,
        queuePosition: d.pos,
        targetWindowStart: d.window,
        status: d.status,
        statusToken: randomBytes(12).toString('hex'),
        noteToDoctor: d.name === 'John Miller' ? 'Has lab results to review.' : null,
        startedAt: d.status === 'in_consultation' || d.status === 'done' ? todayAt(18, 20) : null,
        endedAt: d.status === 'done' ? todayAt(18, 18) : null,
        arrivedAt: ['arrived', 'in_consultation', 'done'].includes(d.status) ? todayAt(17, 55) : null,
      },
    });
  }

  await prisma.portalUser.create({
    data: {
      email: 'secretary@clinic.test',
      passwordHash: hashPassword('password'),
      name: 'Front Desk',
      role: 'secretary',
    },
  });

  console.log('Seeded clinic, doctor, 2 visit types, 1 active session with 5 appointments.');
  console.log('Portal login: secretary@clinic.test / password');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
