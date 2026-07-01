/** Thin API client for the portal. Token is kept in localStorage for v1. */

const TOKEN_KEY = 'clinic.portal.token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

async function req(path: string, options: RequestInit = {}) {
  const token = getToken();
  // Only declare a JSON content-type when we actually send a body — otherwise the server
  // rejects empty-body POSTs (FST_ERR_CTP_EMPTY_JSON_BODY).
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options.headers as Record<string, string>) ?? {}),
  };

  let res: Response;
  try {
    res = await fetch(path, { ...options, headers });
  } catch (networkErr) {
    // Could not reach the API at all (server down, network blocked).
    throw new Error(
      `NetworkError: could not reach the server. Is the API running? (${(networkErr as Error).message})`,
    );
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    // Prefer the server's explainable report line (includes the reference id) so the
    // secretary can copy one message to support.
    const message = body.report ?? body.error ?? `HTTP ${res.status} on ${path}`;
    throw new Error(message);
  }
  return res.json();
}

export const api = {
  login: (email: string, password: string) =>
    req('/api/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  listSessions: (date?: string) => req(`/api/sessions${date ? `?date=${date}` : ''}`),
  listVisitTypes: () => req('/api/visit-types'),
  getSession: (id: string) => req(`/api/sessions/${id}`),
  arrive: (id: string) => req(`/api/appointments/${id}/arrive`, { method: 'POST' }),
  start: (id: string) => req(`/api/appointments/${id}/start`, { method: 'POST' }),
  end: (id: string, privateNote?: string) =>
    req(`/api/appointments/${id}/end`, { method: 'POST', body: JSON.stringify({ privateNote }) }),
  noShow: (id: string) => req(`/api/appointments/${id}/no-show`, { method: 'POST' }),
  cancel: (id: string) => req(`/api/appointments/${id}/cancel`, { method: 'POST' }),
  setStatus: (id: string, status: string) =>
    req(`/api/appointments/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  reschedule: (id: string, targetWindowStart: string | null) =>
    req(`/api/appointments/${id}/reschedule`, { method: 'POST', body: JSON.stringify({ targetWindowStart }) }),
  remove: (id: string) => req(`/api/appointments/${id}`, { method: 'DELETE' }),
  scheduleFollowUps: (id: string, body: Record<string, unknown>) =>
    req(`/api/appointments/${id}/follow-ups`, { method: 'POST', body: JSON.stringify(body) }),
  reorder: (id: string, queuePosition: number) =>
    req(`/api/appointments/${id}/reorder`, { method: 'POST', body: JSON.stringify({ queuePosition }) }),
  addBreak: (sessionId: string, durationMin: number, reason?: string) =>
    req(`/api/sessions/${sessionId}/breaks`, { method: 'POST', body: JSON.stringify({ durationMin, reason }) }),
  resumeBreak: (breakId: string) => req(`/api/breaks/${breakId}/resume`, { method: 'POST' }),
  pushBack: (sessionId: string, minutes: number) =>
    req(`/api/sessions/${sessionId}/push-back`, { method: 'POST', body: JSON.stringify({ minutes }) }),
  addAppointment: (body: Record<string, unknown>) =>
    req('/api/appointments', { method: 'POST', body: JSON.stringify(body) }),
  setClock: (advanceMinutes: number) =>
    req('/api/dev/clock', { method: 'POST', body: JSON.stringify({ advanceMinutes }) }),

  // ── Medical records ──
  patientHistory: (patientId: string) => req(`/api/patients/${patientId}/history`),
  savePrescription: (appointmentId: string, body: Record<string, unknown>) =>
    req(`/api/appointments/${appointmentId}/prescription`, { method: 'POST', body: JSON.stringify(body) }),
  deleteDocument: (docId: string) => req(`/api/documents/${docId}`, { method: 'DELETE' }),
  /** Fetch a document with the auth header and open it in a new tab (a plain link can't
   * send the bearer token). */
  openDocument: async (docId: string) => {
    const res = await fetch(`/api/documents/${docId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error('could not load document');
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
  /** Upload a document; uses fetch directly because it's multipart, not JSON. */
  uploadDocument: async (patientId: string, file: File, appointmentId?: string) => {
    const form = new FormData();
    form.append('file', file);
    const qs = appointmentId ? `?appointmentId=${appointmentId}` : '';
    const res = await fetch(`/api/patients/${patientId}/documents${qs}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}` },
      body: form,
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.report ?? b.error ?? `HTTP ${res.status}`);
    }
    return res.json();
  },
};
