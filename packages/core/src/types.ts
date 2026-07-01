/**
 * Domain types for the ETA engine.
 *
 * The engine is intentionally framework- and database-agnostic: it works on plain
 * objects and an injected `now`, so an entire clinic day can be simulated in a unit test.
 */

/**
 * Lifecycle of a single appointment.
 *
 *   booked -> confirmed -> arrived -> in_consultation -> done
 *
 * `no_show` and `cancelled` are terminal off-ramps. Only `in_consultation` counts as the
 * patient currently with the doctor; `booked | confirmed | arrived` are "waiting".
 */
export type AppointmentStatus =
  | 'booked'
  | 'confirmed'
  | 'arrived'
  | 'in_consultation'
  | 'done'
  | 'no_show'
  | 'cancelled';

/** Statuses that still occupy a slot in the queue (the doctor has yet to finish them). */
export const WAITING_STATUSES: readonly AppointmentStatus[] = [
  'booked',
  'confirmed',
  'arrived',
];

/** Appointment as the engine needs to see it. Duration is already resolved from VisitType. */
export interface EngineAppointment {
  id: string;
  /** Order in the queue. Lower is served first. */
  queuePosition: number;
  /** Rough booked window start (hybrid model). May be null for pure walk-ins. */
  targetWindowStart: Date | null;
  /** Expected consultation length in minutes (from the appointment's visit type). */
  durationMin: number;
  status: AppointmentStatus;
  /** When the consultation actually started (set once status is in_consultation/done). */
  startedAt?: Date | null;
  /** The ETA we last told the patient about, used to throttle notifications. */
  lastNotifiedEta?: Date | null;
}

/** A reactive pause in the clinic (prayer, emergency, doctor stuck in surgery, etc.). */
export interface EngineBreak {
  id: string;
  startsAt: Date;
  durationMin: number;
  /** Set when the break is ended early via "Resume"; once set, it no longer pushes ETAs. */
  endedAt?: Date | null;
}

export interface EngineInput {
  /** Injected clock. The engine never reads the wall clock directly. */
  now: Date;
  /** When this clinic session was planned to start. */
  sessionPlannedStartAt: Date;
  appointments: EngineAppointment[];
  breaks?: EngineBreak[];
}

/** Per-appointment projection produced by the engine. */
export interface AppointmentEta {
  id: string;
  /** Projected start time, or null for appointments that are done/cancelled/no_show. */
  eta: Date | null;
  /** How many patients (incl. the one in consultation) will be seen before this one. */
  peopleAhead: number;
  /** Minutes later than the booked window (negative = early). Null when no target window. */
  delayVsTargetMin: number | null;
  status: AppointmentStatus;
}

export interface SessionSummary {
  /** Id of the patient currently with the doctor, if any. */
  nowServingId: string | null;
  /** How far behind the clinic is running, in minutes (0 = on time). */
  behindByMin: number;
  /** Number of patients still waiting to be seen. */
  waitingCount: number;
}

export interface EngineResult {
  perAppointment: AppointmentEta[];
  summary: SessionSummary;
}
