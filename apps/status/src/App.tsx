import { useEffect, useState } from 'react';
import { strings, dir, fmtTime, type Lang } from './i18n.js';

type Board = {
  sessionLabel: string;
  nowServing: number | null;
  behindByMin: number;
  waitingCount: number;
  queue: { position: number | null; eta: string | null; peopleAhead: number }[];
};
type Personal = {
  name: string;
  lang: Lang;
  status: string;
  eta: string | null;
  peopleAhead: number;
  delayVsTargetMin: number | null;
  behindByMin: number;
};

const params = new URLSearchParams(location.search);
const sessionId = params.get('session');
const token = params.get('t');

function useLang(initial: Lang): [Lang, (l: Lang) => void] {
  const [lang, setLang] = useState<Lang>(initial);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir(lang);
  }, [lang]);
  return [lang, setLang];
}

function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="langToggle">
      <button className={lang === 'ar' ? 'on' : ''} onClick={() => setLang('ar')}>
        عربي
      </button>
      <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>
        EN
      </button>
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

function TopBar({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="topBar">
      <LangToggle lang={lang} setLang={setLang} />
      <CurrentTime lang={lang} />
    </div>
  );
}

/** Personal status: the patient's own ETA (opened from the bot link). Polls every 10s. */
function PersonalView() {
  const [data, setData] = useState<Personal | null>(null);
  const [error, setError] = useState('');
  const [lang, setLang] = useLang('ar');

  useEffect(() => {
    const load = async () => {
      try {
        const r = await fetch(`/api/status/${token}`);
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error ?? `HTTP ${r.status}`);
        }
        const d: Personal = await r.json();
        setData(d);
        setLang(d.lang);
        setError('');
      } catch (e) {
        setError((e as Error).message);
      }
    };
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);

  if (error && !data) return <div className="loading">⚠️ {error}</div>;
  if (!data) return <div className="loading">…</div>;
  const t = strings[lang];

  return (
    <div className="page">
      <TopBar lang={lang} setLang={setLang} />
      <h1>{t.title}</h1>
      <p className="hello">{data.name}</p>
      <div className={`banner ${data.behindByMin > 0 ? 'late' : 'ontime'}`}>
        {data.behindByMin > 0 ? t.behind(data.behindByMin) : t.onTime}
      </div>
      <div className="bigEta">
        <span className="label">{t.yourTurn}</span>
        <span className="time">{fmtTime(data.eta, lang)}</span>
      </div>
      <p className="ahead">{t.peopleAhead(data.peopleAhead)}</p>
      <p className="status">
        {t.status}: {t.statuses[data.status] ?? data.status}
      </p>
      <MyRecords lang={lang} />
    </div>
  );
}

type Records = {
  prescriptions: {
    id: string;
    diagnosis: string;
    createdAt: string;
    medicines: { name: string; dosage?: string | null; instructions?: string | null }[];
    labTests: { name: string; notes?: string | null }[];
  }[];
  documents: { id: string; fileName: string; mimeType: string; createdAt: string }[];
};

/** Read-only medical records for the patient, fetched via their status token. */
function MyRecords({ lang }: { lang: Lang }) {
  const [rec, setRec] = useState<Records | null>(null);
  const t = strings[lang];

  useEffect(() => {
    fetch(`/api/status/${token}/records`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setRec)
      .catch(() => {});
  }, []);

  if (!rec) return null;
  const empty = rec.prescriptions.length === 0 && rec.documents.length === 0;

  return (
    <div className="records">
      <h2>{t.myRecords}</h2>
      {empty && <p className="muted">{t.noRecords}</p>}
      {rec.prescriptions.length > 0 && (
        <div className="recBlock">
          <h3>{t.prescriptions}</h3>
          {rec.prescriptions.map((p) => (
            <div key={p.id} className="recRx">
              <div className="recRxHead">
                {new Date(p.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')} · <strong>{p.diagnosis || '—'}</strong>
              </div>
              {p.medicines.map((m, i) => (
                <div key={i}>💊 {m.name}{m.dosage ? ` — ${m.dosage}` : ''}{m.instructions ? ` (${m.instructions})` : ''}</div>
              ))}
              {p.labTests.map((l, i) => (
                <div key={i}>🧪 {l.name}{l.notes ? ` — ${l.notes}` : ''}</div>
              ))}
            </div>
          ))}
        </div>
      )}
      {rec.documents.length > 0 && (
        <div className="recBlock">
          <h3>{t.documents}</h3>
          <ul className="recDocs">
            {rec.documents.map((d) => (
              <li key={d.id}>
                {d.mimeType.startsWith('image/') ? '🖼️' : '📄'} {d.fileName}{' '}
                {/* The token document endpoint is public-by-token, so a plain link works. */}
                <a href={`/api/status/${token}/documents/${d.id}`} target="_blank" rel="noreferrer">{t.view}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** General waiting-room board (the QR poster destination). Live via SSE. */
function BoardView() {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState('');
  const [lang, setLang] = useLang('ar');

  useEffect(() => {
    const es = new EventSource(`/api/sse/${sessionId}`);
    es.onmessage = (e) => {
      try {
        setBoard(JSON.parse(e.data));
        setError('');
      } catch (err) {
        setError(`Could not read update: ${(err as Error).message}`);
      }
    };
    // Server-side board errors arrive as a named "error" event with a reference id.
    es.addEventListener('error', (e) => {
      const data = (e as MessageEvent).data;
      if (data) {
        try {
          setError(JSON.parse(data).error ?? 'stream error');
        } catch {
          /* connection blips fire error events with no data; ignore those */
        }
      }
    });
    return () => es.close();
  }, []);

  if (error && !board) return <div className="loading">⚠️ {error}</div>;
  if (!board) return <div className="loading">…</div>;
  const t = strings[lang];

  return (
    <div className="page board">
      <TopBar lang={lang} setLang={setLang} />
      <h1>{board.sessionLabel}</h1>
      <div className={`banner ${board.behindByMin > 0 ? 'late' : 'ontime'}`}>
        {board.behindByMin > 0 ? t.behind(board.behindByMin) : t.onTime}
      </div>
      <div className="nowServing">
        <span className="label">{t.nowServing}</span>
        <span className="num">{board.nowServing ?? t.none}</span>
      </div>
      <p className="ahead">
        {board.waitingCount} {t.waiting}
      </p>
      <ul className="queueList">
        {board.queue.map((q, i) => (
          <li key={i}>
            <span className="pos">#{q.position}</span>
            <span className="qeta">{fmtTime(q.eta, lang)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function App() {
  if (token) return <PersonalView />;
  if (sessionId) return <BoardView />;
  return (
    <div className="page">
      <div className="topBar">
        <CurrentTime lang="en" />
      </div>
      <h1>Clinic Status</h1>
      <p className="muted">
        Open with <code>?session=SESSION_ID</code> for the waiting-room board, or{' '}
        <code>?t=STATUS_TOKEN</code> for a personal status link.
      </p>
    </div>
  );
}
