/**
 * Generate 100 test appointments across 2 weeks with diverse statuses, patients,
 * follow-ups, reschedules, and breaks. Run via: npx tsx seed-test-data.ts
 */
import { prisma } from '@clinic/db';
import { randomBytes } from 'crypto';

const NAMES_EN = [
  'Ahmed', 'Sarah', 'John', 'Fatma', 'Omar', 'Monica', 'Hassan', 'Noor', 'Ali', 'Layla',
  'Mohamed', 'Amina', 'David', 'Hana', 'Ibrahim', 'Zainab', 'Karim', 'Dina', 'Mustafa', 'Reem',
];
const NAMES_AR = [
  'أحمد', 'سارة', 'جون', 'فاطمة', 'عمر', 'مونيكا', 'حسن', 'نور', 'علي', 'ليلى',
  'محمد', 'أمينة', 'داود', 'هناء', 'إبراهيم', 'زينب', 'كريم', 'دينا', 'مصطفى', 'ريم',
];

const STATUSES = ['booked', 'confirmed', 'arrived', 'in_consultation', 'done', 'no_show', 'cancelled'] as const;
const STATUS_WEIGHTS = [30, 0, 20, 10, 20, 10, 10]; // booked 30%, no confirmed, etc.

const pickStatus = () => {
  const r = Math.random() * 100;
  let sum = 0;
  for (let i = 0; i < STATUSES.length; i++) {
    sum += STATUS_WEIGHTS[i];
    if (r < sum) return STATUSES[i];
  }
  return STATUSES[0];
};

const randomName = () => (Math.random() > 0.5 ? NAMES_EN : NAMES_AR)[Math.floor(Math.random() * 20)];
const randomTime = () => `${String(Math.floor(Math.random() * 8) + 14).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}`;

async function seed() {
  console.log('Clearing old test data...');
  await prisma.appointment.deleteMany({ where: { noteToDoctor: { contains: '[TEST]' } } });
  await prisma.session.deleteMany({ where: { label: { contains: '[TEST]' } } });
  await prisma.break.deleteMany();
  await prisma.patient.deleteMany({ where: { name: { contains: '[TEST]' } } });

  console.log('Fetching clinic/doctor/visit types...');
  const clinic = await prisma.clinic.findFirstOrThrow();
  const doctor = await prisma.doctor.findFirstOrThrow();
  const visitTypes = await prisma.visitType.findMany();

  console.log('Creating sessions for 14 days...');
  const sessions: { id: string; date: string }[] = [];
  const baseDate = new Date();
  for (let d = 0; d < 14; d++) {
    const date = new Date(baseDate);
    date.setDate(date.getDate() + d);
    const dateStr = date.toLocaleDateString('en-CA');
    const plannedStart = new Date(date);
    plannedStart.setHours(18, 0, 0, 0);

    const session = await prisma.session.create({
      data: {
        clinicId: clinic.id,
        doctorId: doctor.id,
        label: `[TEST] ${dateStr}`,
        plannedStartAt: plannedStart,
        status: d === 0 ? 'active' : d < 3 ? 'active' : 'scheduled',
      },
    });
    sessions.push({ id: session.id, date: dateStr });
  }

  console.log('Creating 100 appointments...');
  const appointments: string[] = [];
  const patientNames = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const session = sessions[Math.floor(Math.random() * sessions.length)];
    const status = pickStatus();
    const name = `[TEST] ${randomName()}${patientNames.has(randomName()) ? ` #${i}` : ''}`;
    patientNames.add(name);

    const patient = await prisma.patient.create({
      data: { name, lang: Math.random() > 0.5 ? 'ar' : 'en' },
    });

    const visitType = visitTypes[Math.floor(Math.random() * visitTypes.length)];
    const targetWindowStart = new Date(session.date + `T${randomTime()}:00`);
    const queuePosition = Math.floor(Math.random() * 8) + 1;

    let arrivedAt: Date | null = null;
    let startedAt: Date | null = null;
    let endedAt: Date | null = null;

    if (['arrived', 'in_consultation', 'done'].includes(status)) {
      arrivedAt = new Date(targetWindowStart);
      arrivedAt.setMinutes(arrivedAt.getMinutes() + Math.floor(Math.random() * 30));
    }
    if (['in_consultation', 'done'].includes(status)) {
      startedAt = new Date(arrivedAt!);
      startedAt.setMinutes(startedAt.getMinutes() + Math.floor(Math.random() * 5));
    }
    if (status === 'done') {
      endedAt = new Date(startedAt!);
      endedAt.setMinutes(endedAt.getMinutes() + (10 + Math.floor(Math.random() * 15)));
    }

    const appt = await prisma.appointment.create({
      data: {
        sessionId: session.id,
        patientId: patient.id,
        doctorId: doctor.id,
        visitTypeId: visitType.id,
        queuePosition,
        status,
        targetWindowStart,
        arrivedAt,
        startedAt,
        endedAt,
        statusToken: randomBytes(12).toString('hex'),
        noteToDoctor: Math.random() > 0.7 ? `[TEST] Patient note: ${['allergy warning', 'prefers morning', 'first time', 'follow-up needed'][Math.floor(Math.random() * 4)]}` : null,
        lastChangedBy: 'seed@test.local',
      },
    });
    appointments.push(appt.id);
  }

  console.log('Adding breaks to some sessions...');
  for (const session of sessions.slice(0, 5)) {
    if (Math.random() > 0.5) {
      const breakStart = new Date(session.date + 'T15:30:00');
      await prisma.break.create({
        data: {
          sessionId: session.id,
          startsAt: breakStart,
          durationMin: 15 + Math.floor(Math.random() * 30),
          reason: ['Prayer break', 'Lunch', 'Admin work'][Math.floor(Math.random() * 3)],
        },
      });
    }
  }

  console.log('Creating some follow-ups...');
  const doneAppts = await prisma.appointment.findMany({ where: { status: 'done' }, take: 10 });
  for (const src of doneAppts) {
    if (Math.random() > 0.6) {
      const occurrences = Math.floor(Math.random() * 3) + 1;
      for (let i = 1; i <= occurrences; i++) {
        const futureDate = new Date(src.endedAt!);
        futureDate.setDate(futureDate.getDate() + 7 * i);
        const futureSession = await prisma.session.findFirst({
          where: {
            plannedStartAt: {
              gte: new Date(futureDate.toLocaleDateString('en-CA') + 'T00:00:00'),
              lt: new Date(futureDate.toLocaleDateString('en-CA') + 'T23:59:59'),
            },
          },
        });
        if (!futureSession) continue;

        const last = await prisma.appointment.aggregate({
          where: { sessionId: futureSession.id },
          _max: { queuePosition: true },
        });
        await prisma.appointment.create({
          data: {
            sessionId: futureSession.id,
            patientId: src.patientId,
            doctorId: doctor.id,
            visitTypeId: src.visitTypeId,
            queuePosition: (last._max.queuePosition ?? 0) + 1,
            status: 'booked',
            targetWindowStart: new Date(futureSession.plannedStartAt),
            statusToken: randomBytes(12).toString('hex'),
            followUpOfId: src.id,
            lastChangedBy: 'seed@test.local',
            noteToDoctor: '[TEST] Automatic follow-up',
          },
        });
      }
    }
  }

  console.log('Adding some reschedules...');
  const rescheduleable = await prisma.appointment.findMany({
    where: { status: { in: ['booked', 'confirmed'] } },
    take: 15,
  });
  for (const appt of rescheduleable) {
    if (Math.random() > 0.5) {
      const daysOffset = Math.floor(Math.random() * 7) + 1;
      const newWindow = new Date(appt.targetWindowStart!);
      newWindow.setDate(newWindow.getDate() + daysOffset);
      newWindow.setHours(Math.floor(Math.random() * 8) + 14, Math.floor(Math.random() * 60), 0, 0);

      await prisma.appointment.update({
        where: { id: appt.id },
        data: { targetWindowStart: newWindow, lastChangedBy: 'seed@test.local' },
      });
    }
  }

  console.log(`\n✅ Seeded database:`);
  console.log(`   ${sessions.length} sessions over 14 days`);
  console.log(`   ${appointments.length} appointments`);
  console.log(`   Statuses: 30% booked, 20% arrived, 20% done, 10% in_consultation, 10% cancelled, 10% no_show`);
  console.log(`   ${doneAppts.length} follow-ups scheduled`);
  console.log(`   Multiple breaks, reschedules, and mixed languages`);
  console.log(`\n   Data tagged with [TEST] for easy cleanup.\n`);

  await prisma.$disconnect();
}

seed().catch((e) => {
  console.error('Seed failed:', e);
  process.exit(1);
});
