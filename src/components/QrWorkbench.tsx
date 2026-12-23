import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Lock, Play, QrCode, RefreshCw, UserCheck } from 'lucide-react';
import { apiRequest, extractErrorMessage, type UserRole } from '../lib/api.ts';

interface CourseItem {
  id: string;
  code: string;
  title: string;
  enrollment_count: number;
}

interface SessionItem {
  id: string;
  course_id: string;
  course_code: string | null;
  course_title: string | null;
  title: string;
  status: 'draft' | 'open' | 'closed';
  method: string;
  qr_rotation_seconds: number;
  location_required: boolean;
  expires_at: string | null;
  enrolled_count: number;
  recorded_count: number;
  present_count: number;
  late_count: number;
  absent_count: number;
  excused_count: number;
}

interface QrPayload {
  qr_token: string;
  qr_data_url: string;
  expires_at: string;
  rotation_seconds: number;
  seconds_remaining: number;
  slot: number;
}

interface RecordItem {
  id: string;
  student_id: string;
  student_name: string;
  student_number: string | null;
  status: string;
  method: string;
  checked_in_at: string;
  correction_reason: string | null;
}

interface StudentItem {
  id: string;
  full_name: string;
  student_number: string;
}

interface QrWorkbenchProps {
  accessToken: string;
  role: UserRole;
}

export function QrWorkbench({ accessToken, role }: QrWorkbenchProps) {
  const isStaff = role === 'administrator' || role === 'lecturer';
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [students, setStudents] = useState<StudentItem[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [qrData, setQrData] = useState<QrPayload | null>(null);
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Create session form
  const [courseId, setCourseId] = useState('');
  const [sessionTitle, setSessionTitle] = useState('Lecture Session');
  const [rotationSeconds, setRotationSeconds] = useState(30);
  const [durationMinutes, setDurationMinutes] = useState(90);

  // Manual mark form
  const [manualStudentId, setManualStudentId] = useState('');
  const [manualStatus, setManualStatus] = useState<'present' | 'late' | 'excused' | 'absent'>('present');
  const [manualReason, setManualReason] = useState('');

  // Student check-in form
  const [scanToken, setScanToken] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const loadBaseData = useCallback(async () => {
    const [coursesRes, sessionsRes] = await Promise.all([
      apiRequest<{ items: CourseItem[] }>('/courses', { token: accessToken }),
      apiRequest<{ items: SessionItem[] }>('/sessions', { token: accessToken }),
    ]);
    if (coursesRes.ok && Array.isArray(coursesRes.data.items)) {
      setCourses(coursesRes.data.items);
      if (!courseId && coursesRes.data.items.length > 0) {
        setCourseId(coursesRes.data.items[0].id);
      }
    }
    if (sessionsRes.ok && Array.isArray(sessionsRes.data.items)) {
      setSessions(sessionsRes.data.items);
      if (!selectedSessionId && sessionsRes.data.items.length > 0) {
        setSelectedSessionId(sessionsRes.data.items[0].id);
      }
    }
    if (isStaff) {
      const stuRes = await apiRequest<{ items: StudentItem[] }>('/students', { token: accessToken });
      if (stuRes.ok && Array.isArray(stuRes.data.items)) {
        setStudents(stuRes.data.items);
        if (!manualStudentId && stuRes.data.items.length > 0) {
          setManualStudentId(stuRes.data.items[0].id);
        }
      }
    }
  }, [accessToken, courseId, isStaff, manualStudentId, selectedSessionId]);

  useEffect(() => {
    void loadBaseData();
  }, [loadBaseData]);

  const activeSession = sessions.find((s) => s.id === selectedSessionId) || null;

  const fetchQrAndRecords = useCallback(async () => {
    if (!isStaff || !selectedSessionId) return;
    const recRes = await apiRequest<{ items: RecordItem[]; session: SessionItem }>(
      `/sessions/${selectedSessionId}/records`,
      { token: accessToken }
    );
    if (recRes.ok) {
      setRecords(recRes.data.items || []);
      if (recRes.data.session) {
        setSessions((prev) =>
          prev.map((s) => (s.id === recRes.data.session.id ? recRes.data.session : s))
        );
      }
      if (recRes.data.session?.status === 'open') {
        const qrRes = await apiRequest<QrPayload>(`/sessions/${selectedSessionId}/qr`, {
          token: accessToken,
        });
        if (qrRes.ok) {
          setQrData(qrRes.data);
          setSecondsLeft(qrRes.data.seconds_remaining);
        } else {
          setQrData(null);
        }
      } else {
        setQrData(null);
        setSecondsLeft(0);
      }
    }
  }, [accessToken, isStaff, selectedSessionId]);

  useEffect(() => {
    void fetchQrAndRecords();
  }, [fetchQrAndRecords]);

  // Countdown tick & automatic QR rotation refresh
  useEffect(() => {
    if (!isStaff || !activeSession || activeSession.status !== 'open') return;
    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          void fetchQrAndRecords();
          return activeSession.qr_rotation_seconds;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [activeSession, fetchQrAndRecords, isStaff]);

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (!courseId) {
      setFeedback({ kind: 'err', text: 'Create or load a course first in Overview.' });
      return;
    }
    const res = await apiRequest<SessionItem>('/sessions', {
      method: 'POST',
      token: accessToken,
      body: {
        course_id: courseId,
        title: sessionTitle,
        method: 'qr',
        qr_rotation_seconds: rotationSeconds,
        duration_minutes: durationMinutes,
        auto_open: true,
      },
    });
    if (res.ok) {
      setSessions((prev) => [res.data, ...prev]);
      setSelectedSessionId(res.data.id);
      setFeedback({ kind: 'ok', text: `Session "${res.data.title}" opened with rotating QR tokens.` });
    } else {
      setFeedback({ kind: 'err', text: extractErrorMessage(res.data) });
    }
  }

  async function handleSessionAction(action: 'open' | 'close') {
    if (!activeSession) return;
    setFeedback(null);
    const res = await apiRequest<SessionItem>(`/sessions/${activeSession.id}/${action}`, {
      method: 'POST',
      token: accessToken,
      body: action === 'close' ? { mark_unmarked_absent: false } : { duration_minutes: 90, rotate_secret: true },
    });
    if (res.ok) {
      setFeedback({ kind: 'ok', text: `Session ${action === 'open' ? 'opened' : 'closed'}.` });
      await loadBaseData();
      await fetchQrAndRecords();
    } else {
      setFeedback({ kind: 'err', text: extractErrorMessage(res.data) });
    }
  }

  async function handleManualMark(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession || !manualStudentId) return;
    setFeedback(null);
    const res = await apiRequest(`/sessions/${activeSession.id}/manual`, {
      method: 'POST',
      token: accessToken,
      body: {
        student_id: manualStudentId,
        status: manualStatus,
        ...(manualReason.trim() ? { reason: manualReason.trim() } : {}),
      },
    });
    if (res.ok) {
      setFeedback({ kind: 'ok', text: 'Attendance record saved and logged to audit history.' });
      setManualReason('');
      await fetchQrAndRecords();
    } else {
      setFeedback({ kind: 'err', text: extractErrorMessage(res.data) });
    }
  }

  async function handleStudentCheckIn(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await apiRequest<{ message?: string; idempotent_replay?: boolean }>('/attendance/check-in', {
      method: 'POST',
      token: accessToken,
      headers: idempotencyKey.trim() ? { 'Idempotency-Key': idempotencyKey.trim() } : undefined,
      body: { qr_token: scanToken.trim() },
    });
    if (res.ok) {
      setFeedback({
        kind: 'ok',
        text: res.data.idempotent_replay
          ? 'Idempotent replay confirmed — no duplicate created.'
          : res.data.message || 'Check-in confirmed.',
      });
    } else {
      setFeedback({ kind: 'err', text: extractErrorMessage(res.data) });
    }
  }

  async function copyToken() {
    if (!qrData) return;
    await navigator.clipboard.writeText(qrData.qr_token);
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 1800);
  }

  if (!isStaff) {
    return (
      <div className="max-w-xl bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex items-center gap-2.5 mb-4">
          <QrCode className="w-5 h-5 text-[#1D4ED8]" />
          <h2 className="text-base font-semibold text-slate-900">Student QR Check-In Tester</h2>
        </div>
        <p className="text-sm text-slate-600 mb-4">
          Submit an active rotating QR token issued by your lecturer. The server validates the signature, time slot, session status, enrollment, and uniqueness.
        </p>
        {feedback && (
          <div
            className={`mb-4 px-3 py-2 text-xs rounded-md border ${
              feedback.kind === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {feedback.text}
          </div>
        )}
        <form onSubmit={handleStudentCheckIn} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">QR Token</label>
            <textarea
              rows={3}
              required
              value={scanToken}
              onChange={(e) => setScanToken(e.target.value)}
              placeholder="sa1.<sessionId>.<slot>.<exp>.<signature>"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Optional Idempotency-Key (for retry safety)
            </label>
            <input
              type="text"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="e.g. device-scan-001"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
          <button
            type="submit"
            className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] rounded-md transition-colors"
          >
            Verify &amp; Check In
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          className={`px-4 py-2.5 text-sm rounded-md border ${
            feedback.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: create & select sessions */}
        <div className="lg:col-span-5 space-y-5">
          <form onSubmit={handleCreateSession} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Open New QR Attendance Session</h2>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Course</label>
              <select
                value={courseId}
                onChange={(e) => setCourseId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {courses.length === 0 && <option value="">No courses yet</option>}
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.title} ({c.enrollment_count} enrolled)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Session Title</label>
              <input
                type="text"
                required
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">QR Rotation (sec)</label>
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={rotationSeconds}
                  onChange={(e) => setRotationSeconds(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm tabular-nums border border-slate-200 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Duration (min)</label>
                <input
                  type="number"
                  min={5}
                  max={480}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm tabular-nums border border-slate-200 rounded-md"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 py-2 text-sm font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] rounded-md transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              Create &amp; Open Session
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Sessions ({sessions.length})
              </h3>
              <button
                type="button"
                onClick={() => void loadBaseData()}
                className="text-xs text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" /> Refresh
              </button>
            </div>
            <div className="divide-y divide-slate-100 max-h-[300px] overflow-y-auto">
              {sessions.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">No attendance sessions created yet.</p>
              ) : (
                sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedSessionId(s.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      s.id === selectedSessionId ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 truncate">{s.title}</span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold uppercase rounded border ${
                          s.status === 'open'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : s.status === 'closed'
                              ? 'bg-slate-100 text-slate-600 border-slate-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        {s.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      {s.course_code} · {s.recorded_count}/{s.enrolled_count} recorded
                    </p>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right: Active QR display + live records + manual mark */}
        <div className="lg:col-span-7 space-y-5">
          {!activeSession ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <QrCode className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm text-slate-500">Select or create a session to view its rotating QR code and live attendance list.</p>
            </div>
          ) : (
            <>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                  <div>
                    <p className="text-xs font-mono text-slate-500">{activeSession.course_code}</p>
                    <h2 className="text-base font-semibold text-slate-900">{activeSession.title}</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    {activeSession.status === 'open' ? (
                      <button
                        type="button"
                        onClick={() => void handleSessionAction('close')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-md"
                      >
                        <Lock className="w-3.5 h-3.5" /> Close Session
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSessionAction('open')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md"
                      >
                        <Play className="w-3.5 h-3.5" /> Re-open Session
                      </button>
                    )}
                  </div>
                </div>

                {qrData && activeSession.status === 'open' ? (
                  <div className="flex flex-col sm:flex-row items-center gap-6 pt-3 border-t border-slate-100">
                    <div className="p-2 bg-white border border-slate-200 rounded-lg shrink-0">
                      <img src={qrData.qr_data_url} alt="Active SmartAttend QR code" className="w-48 h-48 block" />
                    </div>
                    <div className="flex-1 min-w-0 space-y-3 w-full">
                      <div>
                        <div className="flex items-center justify-between text-xs text-slate-600 mb-1 tabular-nums">
                          <span>Next rotation in</span>
                          <span className="font-mono font-semibold text-[#0F2942]">{secondsLeft}s</span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#1D4ED8] transition-all duration-700"
                            style={{
                              width: `${Math.min(100, Math.round((secondsLeft / Math.max(1, qrData.rotation_seconds)) * 100))}%`,
                            }}
                          />
                        </div>
                      </div>
                      <div>
                        <span className="block text-[11px] font-medium text-slate-500 mb-1">
                          Signed QR Token (no student data embedded)
                        </span>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 min-w-0 truncate px-2.5 py-1.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded">
                            {qrData.qr_token}
                          </code>
                          <button
                            type="button"
                            onClick={copyToken}
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 rounded"
                          >
                            {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            {copiedToken ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-slate-500 tabular-nums">
                        Slot #{qrData.slot} · {activeSession.present_count} present · {activeSession.late_count} late · {activeSession.absent_count} absent
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 pt-3 border-t border-slate-100">
                    Session is currently {activeSession.status}. QR tokens are only issued while a session is open.
                  </p>
                )}
              </div>

              {/* Manual mark / override */}
              {students.length > 0 && (
                <form onSubmit={handleManualMark} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-slate-700" />
                    <h3 className="text-sm font-semibold text-slate-900">Manual Attendance / Justified Correction</h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <select
                      value={manualStudentId}
                      onChange={(e) => setManualStudentId(e.target.value)}
                      className="sm:col-span-2 px-3 py-2 text-sm bg-white border border-slate-200 rounded-md"
                    >
                      {students.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.student_number} — {st.full_name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={manualStatus}
                      onChange={(e) => setManualStatus(e.target.value as typeof manualStatus)}
                      className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-md"
                    >
                      <option value="present">Present</option>
                      <option value="late">Late</option>
                      <option value="excused">Excused</option>
                      <option value="absent">Absent</option>
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={manualReason}
                      onChange={(e) => setManualReason(e.target.value)}
                      placeholder="Justification reason (required when overriding an existing record)"
                      className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-md"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-blue-700 rounded-md"
                    >
                      Save
                    </button>
                  </div>
                </form>
              )}

              {/* Live records */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                    Recorded Attendance ({records.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => void fetchQrAndRecords()}
                    className="text-xs text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" /> Refresh
                  </button>
                </div>
                {records.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">No students have checked in to this session yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50/70 text-xs text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="text-left px-4 py-2 font-medium">Student</th>
                          <th className="text-left px-4 py-2 font-medium">Status</th>
                          <th className="text-left px-4 py-2 font-medium">Method</th>
                          <th className="text-left px-4 py-2 font-medium">UTC Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {records.map((r) => (
                          <tr key={r.id}>
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-slate-900">{r.student_name}</div>
                              <div className="text-xs font-mono text-slate-500">{r.student_number}</div>
                            </td>
                            <td className="px-4 py-2.5 uppercase text-xs font-semibold text-slate-700">{r.status}</td>
                            <td className="px-4 py-2.5 text-xs font-mono text-slate-600">{r.method}</td>
                            <td className="px-4 py-2.5 text-xs font-mono text-slate-500 tabular-nums">
                              {r.checked_in_at.replace('T', ' ').slice(0, 19)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
