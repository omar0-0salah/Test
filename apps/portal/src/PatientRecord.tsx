import { useEffect, useState, useRef } from 'react';
import { api } from './api.js';
import { strings, type Lang } from './i18n.js';

type Medicine = { name: string; dosage?: string; instructions?: string };
type LabTest = { name: string; notes?: string };
type Prescription = {
  id: string;
  appointmentId: string | null;
  diagnosis: string;
  createdBy: string;
  createdAt: string;
  medicines: Medicine[];
  labTests: LabTest[];
};
type Doc = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  appointmentId: string | null;
  createdAt: string;
};
type History = {
  patient: { id: string; name: string; phone: string | null; lang: string };
  visits: { id: string; date: string; visitType: string; status: string; noteToDoctor: string | null }[];
  prescriptions: Prescription[];
  documents: Doc[];
};

const fmtDate = (iso: string, lang: Lang) =>
  new Date(iso).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' });

export function PatientRecord({
  patientId,
  appointmentId,
  lang,
  t,
  onClose,
}: {
  patientId: string;
  appointmentId: string;
  lang: Lang;
  t: typeof strings['en'];
  onClose: () => void;
}) {
  const [data, setData] = useState<History | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Prescription form for the current visit.
  const [diagnosis, setDiagnosis] = useState('');
  const [medicines, setMedicines] = useState<Medicine[]>([{ name: '', dosage: '', instructions: '' }]);
  const [labTests, setLabTests] = useState<LabTest[]>([{ name: '' }]);
  const [savedFlash, setSavedFlash] = useState(false);

  const load = async () => {
    try {
      const h: History = await api.patientHistory(patientId);
      setData(h);
      // Prefill the form if this visit already has a prescription.
      const existing = h.prescriptions.find((p) => p.appointmentId === appointmentId);
      if (existing) {
        setDiagnosis(existing.diagnosis);
        setMedicines(existing.medicines.length ? existing.medicines : [{ name: '', dosage: '', instructions: '' }]);
        setLabTests(existing.labTests.length ? existing.labTests : [{ name: '' }]);
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

  const savePrescription = async () => {
    setBusy(true);
    try {
      await api.savePrescription(appointmentId, {
        diagnosis,
        medicines: medicines.filter((m) => m.name.trim()),
        labTests: labTests.filter((l) => l.name.trim()),
      });
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File) => {
    setBusy(true);
    try {
      await api.uploadDocument(patientId, file, appointmentId);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modalOverlay" onClick={onClose}>
      <div className="modal record" onClick={(e) => e.stopPropagation()}>
        <header className="recordHeader">
          <h2>{t.patientRecord}{data ? ` — ${data.patient.name}` : ''}</h2>
          <button className="muted" onClick={onClose}>{t.close} ✕</button>
        </header>
        {err && <div className="errorBanner"><code className="errorMsg">{err}</code></div>}
        {!data ? (
          <div className="loading">{t.loading}</div>
        ) : (
          <div className="recordBody">
            {/* New / current-visit prescription */}
            <section className="recordSection">
              <h3>{t.newPrescription}</h3>
              <textarea
                className="diagnosis"
                placeholder={t.diagnosis}
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
              />
              <h4>{t.medicines}</h4>
              {medicines.map((m, i) => (
                <div key={i} className="rowInputs">
                  <input placeholder={t.medName} value={m.name}
                    onChange={(e) => setMedicines(upd(medicines, i, { name: e.target.value }))} />
                  <input placeholder={t.dosage} value={m.dosage ?? ''}
                    onChange={(e) => setMedicines(upd(medicines, i, { dosage: e.target.value }))} />
                  <input placeholder={t.instructions} value={m.instructions ?? ''}
                    onChange={(e) => setMedicines(upd(medicines, i, { instructions: e.target.value }))} />
                  <button className="muted" onClick={() => setMedicines(rm(medicines, i))}>✕</button>
                </div>
              ))}
              <button className="addRow" onClick={() => setMedicines([...medicines, { name: '', dosage: '', instructions: '' }])}>{t.addRow}</button>

              <h4>{t.labTests}</h4>
              {labTests.map((l, i) => (
                <div key={i} className="rowInputs">
                  <input placeholder={t.testName} value={l.name}
                    onChange={(e) => setLabTests(upd(labTests, i, { name: e.target.value }))} />
                  <input placeholder={t.instructions} value={l.notes ?? ''}
                    onChange={(e) => setLabTests(upd(labTests, i, { notes: e.target.value }))} />
                  <button className="muted" onClick={() => setLabTests(rm(labTests, i))}>✕</button>
                </div>
              ))}
              <button className="addRow" onClick={() => setLabTests([...labTests, { name: '' }])}>{t.addRow}</button>

              <div className="recordActions">
                <button disabled={busy} onClick={savePrescription}>{t.savePrescription}</button>
                {savedFlash && <span className="savedFlash">{t.saved}</span>}
              </div>
            </section>

            {/* Documents */}
            <section className="recordSection">
              <h3>{t.documents}</h3>
              <input
                ref={fileInput}
                type="file"
                accept="image/*,application/pdf"
                style={{ display: 'none' }}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }}
              />
              <button disabled={busy} onClick={() => fileInput.current?.click()}>
                {busy ? t.uploading : t.upload}
              </button>
              <ul className="docList">
                {data.documents.map((d) => (
                  <li key={d.id}>
                    <span>{mimeIcon(d.mimeType)} {d.fileName} <em>({Math.round(d.sizeBytes / 1024)} KB · {fmtDate(d.createdAt, lang)})</em></span>
                    <span className="docActions">
                      <button onClick={() => api.openDocument(d.id).catch((e) => setErr((e as Error).message))}>{t.view}</button>
                      <button className="warn" onClick={async () => { await api.deleteDocument(d.id); load(); }}>{t.delete}</button>
                    </span>
                  </li>
                ))}
                {data.documents.length === 0 && <li className="muted">—</li>}
              </ul>
            </section>

            {/* Past prescriptions */}
            <section className="recordSection">
              <h3>{t.prescriptions}</h3>
              {data.prescriptions.length === 0 && <p className="muted">—</p>}
              {data.prescriptions.map((p) => (
                <div key={p.id} className="pastRx">
                  <div className="pastRxHead">{fmtDate(p.createdAt, lang)} · <strong>{p.diagnosis || '—'}</strong> <em>{t.by} {p.createdBy}</em></div>
                  {p.medicines.length > 0 && (
                    <ul>{p.medicines.map((m, i) => <li key={i}>💊 {m.name}{m.dosage ? ` — ${m.dosage}` : ''}{m.instructions ? ` (${m.instructions})` : ''}</li>)}</ul>
                  )}
                  {p.labTests.length > 0 && (
                    <ul>{p.labTests.map((l, i) => <li key={i}>🧪 {l.name}{l.notes ? ` — ${l.notes}` : ''}</li>)}</ul>
                  )}
                </div>
              ))}
            </section>

            {/* Visit history */}
            <section className="recordSection">
              <h3>{t.visitHistory}</h3>
              {data.visits.length === 0 ? (
                <p className="muted">{t.noVisits}</p>
              ) : (
                <ul className="visitList">
                  {data.visits.map((v) => (
                    <li key={v.id}>{fmtDate(v.date, lang)} · {v.visitType} · <span className={`status-${v.status}`}>{t.statuses[v.status] ?? v.status}</span></li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

// Immutable helpers for the editable medicine/lab-test row lists.
function upd<T>(list: T[], i: number, patch: Partial<T>): T[] {
  return list.map((x, j) => (j === i ? { ...x, ...patch } : x));
}
function rm<T>(list: T[], i: number): T[] {
  const next = list.filter((_, j) => j !== i);
  return next.length ? next : list.slice(0, 1).map(() => ({}) as T);
}
const mimeIcon = (mime: string) => (mime.startsWith('image/') ? '🖼️' : mime === 'application/pdf' ? '📄' : '📎');
