import { Fragment, useEffect, useState, useCallback } from 'react';
import { api, getToken, setToken, clearToken } from './api.js';
import { strings, useLang, type Lang } from './i18n.js';
import { PatientRecord } from './PatientRecord.js';

type VisitType = { id: string; name: string; durationMin: number };
type SessionMeta = {
  id: string;
  label: string;
  doctorName: string;
  status?: string;
  appointmentCount?: number;
  visitTypes: VisitType[];
};
type Row = {
  id: string;
  queuePosition: number;
  patientId: string;
  patientName: string;
  visitType: string;
  status: string;
  targetWindowStart: string | null;
  eta: string | null;
  peopleAhead: number;
  delayVsTargetMin: number | null;
  noteToDoctor: string | null;
  privateNote: string | null;
  lastChangedBy: string | null;
};
type View = {
  summary: { nowServingId: string | null; behindByMin: number; waitingCount: number };
  activeBreaks: { id: string; durationMin: number; reason: string | null }[];
  appointments: Row[];
  nextPatient: (Row & { history: { date: string | null; visitType: string }[] }) | null;
};

const ALL_STATUSES = ['booked', 'confirmed', 'arrived', 'in_consultation', 'done', 'no_show', 'cancelled'];

/** 12-hour time with AM/PM (not 24-hour). Arabic uses Egyptian numerals + ص/م. */
const fmtTime = (iso: string | null, lang: Lang) =>
  iso
    ? new Date(iso).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })
    : '—';

/** Convert an ISO datetime to the value a <input type="time"> expects (local HH:mm). */
const toTimeInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
/** Combine a HH:mm value with today's date into an ISO string. */
const timeInputToIso = (hhmm: string) => {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="langToggle">
      <button className={lang === 'ar' ? 'on' : ''} onClick={() => setLang('ar')}>عربي</button>
      <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button>
    </div>
  );
}

function CurrentTime({ lang }: { lang: Lang }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="liveClock" aria-label="Current time" aria-live="polite">
      {now.toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })}
    </div>
  );
}

function Login({ onLogin, lang, setLang }: { onLogin: () => void; lang: Lang; setLang: (l: Lang) => void }) {
  const t = strings[lang];
  const [email, setEmail] = useState('secretary@clinic.test');
  const [password, setPassword] = useState('password');
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.login(email, password);
      setToken(r.token);
      onLogin();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form className="login" onSubmit={submit}>
      <CurrentTime lang={lang} />
      <LangToggle lang={lang} setLang={setLang} />
      <h1>{t.title}</h1>
      <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t.email} />
      <input value={password} type="password" onChange={(e) => setPassword(e.target.value)} placeholder={t.password} />
      <button type="submit">{t.signIn}</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

export function App() {
  const [lang, setLang] = useLang();
  const t = strings[lang];
  const [authed, setAuthed] = useState(!!getToken());
  // Local YYYY-MM-DD for the calendar; defaults to today.
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [session, setSession] = useState<SessionMeta | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [err, setErr] = useState('');
  const [editingTime, setEditingTime] = useState<string | null>(null);
  const [followUpFor, setFollowUpFor] = useState<string | null>(null);
  const [recordFor, setRecordFor] = useState<{ patientId: string; appointmentId: string } | null>(null);

  const onAuthError = useCallback((e: unknown) => {
    if ((e as Error).message === 'unauthorized') {
      clearToken();
      setAuthed(false);
    } else setErr((e as Error).message);
  }, []);

  const [visitTypes, setVisitTypes] = useState<VisitType[]>([]);

  const refresh = useCallback(async (id: string) => {
    try {
      setView(await api.getSession(id));
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  // Load the sessions for the selected day. `preferId` keeps a just-created session selected.
  const loadSessions = useCallback(
    async (preferId?: string) => {
      const s: SessionMeta[] = await api.listSessions(date);
      setSessions(s);
      const pick = (preferId ? s.find((x) => x.id === preferId) : undefined) ?? s[0] ?? null;
      setSession(pick);
      if (pick) refresh(pick.id);
      else setView(null);
    },
    [date, refresh],
  );

  useEffect(() => {
    if (!authed) return;
    loadSessions().catch(onAuthError);
  }, [authed, loadSessions, onAuthError]);

  // Visit types are needed by the Add-patient form even on days with no session yet.
  useEffect(() => {
    if (!authed) return;
    api.listVisitTypes().then(setVisitTypes).catch(() => {});
  }, [authed]);

  useEffect(() => {
    if (!session) return;
    const tm = setInterval(() => refresh(session.id), 5000);
    return () => clearInterval(tm);
  }, [session, refresh]);

  if (!authed) return <Login onLogin={() => setAuthed(true)} lang={lang} setLang={setLang} />;

  const selectSession = (id: string) => {
    const s = sessions.find((x) => x.id === id) ?? null;
    setSession(s);
    if (s) refresh(s.id);
  };

  const act = async (fn: () => Promise<unknown>) => {
    if (!session) return;
    try {
      const updated = (await fn()) as View;
      if (updated?.appointments) setView(updated);
      else refresh(session.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const n = view?.nextPatient ?? null;

  return (
    <div className="portal">
      {err && <ErrorBanner message={err} onDismiss={() => setErr('')} t={t} />}
      <header>
        <div className="headerTitle">
          <strong>{t.title}</strong>
        </div>
        <div className="headerRight">
          <CurrentTime lang={lang} />
          <LangToggle lang={lang} setLang={setLang} />
          <button className="link" onClick={() => { clearToken(); setAuthed(false); }}>{t.signOut}</button>
        </div>
      </header>

      <div className="calendar">
        <label>
          {t.day}:{' '}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {sessions.length > 1 && (
          <select value={session?.id ?? ''} onChange={(e) => selectSession(e.target.value)}>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} · {s.doctorName} ({s.appointmentCount ?? 0})
              </option>
            ))}
          </select>
        )}
        {session && view && (
          <span className={`delay ${view.summary.behindByMin > 0 ? 'late' : 'ontime'}`}>
            {view.summary.behindByMin > 0 ? t.behind(view.summary.behindByMin) : t.onTime} · {t.waiting(view.summary.waitingCount)}
          </span>
        )}
      </div>

      {!session && (
        <div className="empty">
          <p>{t.noSessions}</p>
          <AddPatient date={date} visitTypes={visitTypes} t={t} onAdded={(sid) => loadSessions(sid)} />
        </div>
      )}
      {session && !view && <div className="loading">{t.loading}</div>}

      {session && view && (
      <>
      {view.activeBreaks.length > 0 && (
        <div className="breaks">
          {view.activeBreaks.map((b) => (
            <span key={b.id} className="breakChip">
              ⏸ {b.reason ?? t.break} ({b.durationMin}m){' '}
              <button onClick={() => act(() => api.resumeBreak(b.id))}>{t.resume}</button>
            </span>
          ))}
        </div>
      )}

      <div className="controls">
        <button onClick={() => act(() => api.addBreak(session.id, 15, t.break))}>{t.addBreak}</button>
        <button onClick={() => act(() => api.pushBack(session.id, 30))}>{t.pushBack}</button>
        <AddPatient date={date} visitTypes={visitTypes} t={t} onAdded={(sid) => loadSessions(sid)} />
        <button className="dev" onClick={() => act(() => api.setClock(10))}>{t.devFwd}</button>
      </div>

      {n && (
        <div className="glance">
          <h2>{t.nextPatient}</h2>
          <div className="glanceName">
            #{n.queuePosition} {n.patientName} · {n.visitType} · {t.eta} {fmtTime(n.eta, lang)}
          </div>
          {n.noteToDoctor && <p className="note">📝 {n.noteToDoctor}</p>}
          <div className="history">
            {n.history.length ? (
              n.history.map((h, i) => (
                <span key={i}>{h.visitType} ({h.date ? new Date(h.date).toLocaleDateString() : '—'})</span>
              ))
            ) : (
              <span className="muted">{t.noHistory}</span>
            )}
          </div>
        </div>
      )}

      <table className="queue">
        <thead>
          <tr>
            <th>{t.colNum}</th>
            <th>{t.colPatient}</th>
            <th>{t.colType}</th>
            <th>{t.colTime}</th>
            <th>{t.colStatus}</th>
            <th>{t.colActions}</th>
          </tr>
        </thead>
        <tbody>
          {view.appointments.map((r) => (
            <Fragment key={r.id}>
            <tr className={`status-${r.status}`}>
              <td>{r.queuePosition}</td>
              <td>
                {r.patientName}
                {r.lastChangedBy && <div className="changedBy" title={t.lastBy}>✎ {r.lastChangedBy}</div>}
              </td>
              <td>{r.visitType}</td>
              <td>
                {editingTime === r.id ? (
                  <span className="timeEdit">
                    <input
                      type="time"
                      defaultValue={toTimeInput(r.targetWindowStart)}
                      id={`time-${r.id}`}
                    />
                    <button
                      onClick={() => {
                        const el = document.getElementById(`time-${r.id}`) as HTMLInputElement;
                        setEditingTime(null);
                        act(() => api.reschedule(r.id, timeInputToIso(el.value)));
                      }}
                    >
                      {t.save}
                    </button>
                    <button className="muted" onClick={() => setEditingTime(null)}>✕</button>
                  </span>
                ) : (
                  <>
                    {fmtTime(r.eta, lang)}
                    {r.delayVsTargetMin != null && r.delayVsTargetMin > 0 && (
                      <span className="late"> (+{r.delayVsTargetMin}m)</span>
                    )}
                    {['booked', 'confirmed', 'arrived'].includes(r.status) && (
                      <button className="tiny" title={t.editTime} onClick={() => setEditingTime(r.id)}>✎</button>
                    )}
                  </>
                )}
              </td>
              <td>
                <select value={r.status} onChange={(e) => act(() => api.setStatus(r.id, e.target.value))}>
                  {ALL_STATUSES.map((s) => (
                    <option key={s} value={s}>{t.statuses[s]}</option>
                  ))}
                </select>
              </td>
              <td className="actions">
                {(r.status === 'booked' || r.status === 'confirmed') && (
                  <button onClick={() => act(() => api.arrive(r.id))}>{t.arrived}</button>
                )}
                {r.status === 'arrived' && <button onClick={() => act(() => api.start(r.id))}>{t.start}</button>}
                {r.status === 'in_consultation' && (
                  <button
                    onClick={() => {
                      const note = prompt(t.privateNotePrompt) ?? undefined;
                      act(() => api.end(r.id, note));
                    }}
                  >
                    {t.end}
                  </button>
                )}
                {['booked', 'confirmed', 'arrived'].includes(r.status) && (
                  <button className="warn" onClick={() => act(() => api.cancel(r.id))}>{t.cancel}</button>
                )}
                {(r.status === 'done' || r.status === 'in_consultation') && (
                  <button onClick={() => setFollowUpFor(followUpFor === r.id ? null : r.id)}>{t.followUp}</button>
                )}
                <button onClick={() => setRecordFor({ patientId: r.patientId, appointmentId: r.id })}>📋 {t.record}</button>
                <button
                  className="muted"
                  onClick={() => {
                    if (confirm(t.confirmRemove)) act(() => api.remove(r.id));
                  }}
                >
                  {t.remove}
                </button>
              </td>
            </tr>
            {followUpFor === r.id && (
              <tr className="followUpRow">
                <td colSpan={6}>
                  <FollowUpForm
                    apptId={r.id}
                    visitTypes={visitTypes}
                    t={t}
                    onCancel={() => setFollowUpFor(null)}
                    onDone={(n) => {
                      setFollowUpFor(null);
                      if (session) loadSessions(session.id);
                      alert(t.followUpScheduled(n));
                    }}
                  />
                </td>
              </tr>
            )}
            </Fragment>
          ))}
        </tbody>
      </table>
      </>
      )}
      {recordFor && (
        <PatientRecord
          patientId={recordFor.patientId}
          appointmentId={recordFor.appointmentId}
          lang={lang}
          t={t}
          onClose={() => setRecordFor(null)}
        />
      )}
    </div>
  );
}

/** Inline form to schedule recurring follow-ups for a patient, e.g. "every 1 week x4". */
function FollowUpForm({
  apptId,
  visitTypes,
  t,
  onDone,
  onCancel,
}: {
  apptId: string;
  visitTypes: VisitType[];
  t: typeof strings['en'];
  onDone: (count: number) => void;
  onCancel: () => void;
}) {
  const [every, setEvery] = useState(1);
  const [unit, setUnit] = useState<'weeks' | 'days'>('weeks');
  const [occurrences, setOccurrences] = useState(1);
  const [time, setTime] = useState('');
  const [visitTypeId, setVisitTypeId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visitTypeId && visitTypes[0]) setVisitTypeId(visitTypes[0].id);
  }, [visitTypes, visitTypeId]);

  return (
    <div className="followUpForm">
      <strong>{t.followUp}:</strong>
      <span>{t.every}</span>
      <input type="number" min={1} value={every} onChange={(e) => setEvery(Number(e.target.value))} style={{ width: 56 }} />
      <select value={unit} onChange={(e) => setUnit(e.target.value as 'weeks' | 'days')}>
        <option value="weeks">{t.weeks}</option>
        <option value="days">{t.days}</option>
      </select>
      <span>×</span>
      <input type="number" min={1} value={occurrences} onChange={(e) => setOccurrences(Number(e.target.value))} style={{ width: 56 }} />
      <span>{t.repeat}</span>
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      <select value={visitTypeId} onChange={(e) => setVisitTypeId(e.target.value)}>
        {visitTypes.map((v) => (
          <option key={v.id} value={v.id}>{v.name}</option>
        ))}
      </select>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const body = {
              [unit === 'weeks' ? 'everyWeeks' : 'everyDays']: every,
              occurrences,
              time: time || undefined,
              visitTypeId,
            };
            const r = await api.scheduleFollowUps(apptId, body);
            onDone(r.created.length);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t.schedule}
      </button>
      <button className="muted" onClick={onCancel}>✕</button>
    </div>
  );
}

/** Prominent, copyable error so the secretary can forward the exact message to support. */
function ErrorBanner({ message, onDismiss, t }: { message: string; onDismiss: () => void; t: typeof strings['en'] }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="errorBanner" role="alert">
      <span className="errorIcon">⚠️</span>
      <code className="errorMsg">{message}</code>
      <button
        onClick={() => {
          navigator.clipboard?.writeText(message).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? t.copied : t.copy}
      </button>
      <button className="muted" onClick={onDismiss}>✕</button>
    </div>
  );
}

function AddPatient({
  date,
  visitTypes,
  t,
  onAdded,
}: {
  date: string;
  visitTypes: VisitType[];
  t: typeof strings['en'];
  onAdded: (sessionId?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [time, setTime] = useState('');
  const [visitTypeId, setVisitTypeId] = useState('');
  const [busy, setBusy] = useState(false);

  // Keep the visit-type default in sync once the list loads.
  useEffect(() => {
    if (!visitTypeId && visitTypes[0]) setVisitTypeId(visitTypes[0].id);
  }, [visitTypes, visitTypeId]);

  if (!open) return <button onClick={() => setOpen(true)}>{t.addPatient}</button>;
  return (
    <span className="addForm">
      <input placeholder={t.name} value={name} onChange={(e) => setName(e.target.value)} />
      <select value={visitTypeId} onChange={(e) => setVisitTypeId(e.target.value)}>
        {visitTypes.map((v) => (
          <option key={v.id} value={v.id}>{v.name}</option>
        ))}
      </select>
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} title={t.colTime} />
      <button
        disabled={busy || !name || !visitTypeId}
        onClick={async () => {
          setBusy(true);
          try {
            // Pass the calendar date so the API books on that day (creating the session if new).
            const r = await api.addAppointment({ date, time: time || undefined, name, visitTypeId });
            setName('');
            setTime('');
            setOpen(false);
            onAdded(r.sessionId);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t.save}
      </button>
      <button className="muted" onClick={() => setOpen(false)}>✕</button>
    </span>
  );
}
