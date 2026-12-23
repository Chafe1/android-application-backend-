import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Database,
  FileBarChart2,
  LayoutDashboard,
  LogOut,
  QrCode,
  Shield,
  Sparkles,
} from 'lucide-react';
import { ApiExplorer } from './components/ApiExplorer.tsx';
import { QrWorkbench } from './components/QrWorkbench.tsx';
import { ReportsAuditView } from './components/ReportsAuditView.tsx';
import { SchemaSpecsView } from './components/SchemaSpecsView.tsx';
import {
  apiRequest,
  extractErrorMessage,
  type AuthSession,
  type SetupStatus,
} from './lib/api.ts';

type TabId = 'overview' | 'qr' | 'explorer' | 'reports' | 'specs';
type AuthMode = 'bootstrap' | 'login' | 'register';

interface OverviewData {
  totals: {
    faculties: number;
    departments: number;
    courses: number;
    students: number;
    lecturers: number;
    sessions: number;
    open_sessions: number;
    records: number;
    pending_corrections: number;
  };
  overall_rate_pct: number;
  threshold_pct: number;
  late_weight: number;
}

const CHECKLIST_ITEMS = [
  'Unenrolled students are blocked from QR check-in (HTTP 403)',
  'Expired or closed session QR tokens are rejected (HTTP 400 / 410)',
  'Duplicate check-ins blocked by unique (session_id, student_id) constraint',
  'Students cannot view another student’s private attendance records',
  'Only authorized lecturers or admins can manage assigned courses',
  'Network retries with Idempotency-Key never create duplicate records',
  'All attendance corrections require a reason and write immutable audit logs',
  'No sensitive student data is embedded in rotating QR tokens',
];

export default function App() {
  // Tokens live exclusively in React memory (never persisted in localStorage/sessionStorage).
  const [session, setSession] = useState<AuthSession | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [copiedBase, setCopiedBase] = useState(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [seedMsg, setSeedMsg] = useState<string | null>(null);

  // Auth form fields
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [institutionName, setInstitutionName] = useState('SmartAttend Demo University');
  const [institutionCode, setInstitutionCode] = useState('SAU');
  const [registerRole, setRegisterRole] = useState<'student' | 'lecturer' | 'hr_manager'>('student');
  const [passcode, setPasscode] = useState('');

  const loadSetupStatus = useCallback(async () => {
    const res = await apiRequest<SetupStatus>('/setup/status');
    if (res.ok) {
      setSetupStatus(res.data);
      if (!res.data.admin_initialized) {
        setAuthMode('bootstrap');
      }
    }
  }, []);

  useEffect(() => {
    void loadSetupStatus();
  }, [loadSetupStatus]);

  const loadOverview = useCallback(async () => {
    if (!session) return;
    if (session.user.role === 'student') {
      setOverview(null);
      return;
    }
    const res = await apiRequest<OverviewData>('/analytics/overview', {
      token: session.access_token,
    });
    if (res.ok) {
      setOverview(res.data);
    }
  }, [session]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      let path = '/auth/login';
      let payload: Record<string, unknown> = { email, password };
      if (authMode === 'bootstrap') {
        path = '/auth/bootstrap-admin';
        payload = {
          full_name: fullName,
          email,
          password,
          institution_name: institutionName,
          institution_code: institutionCode,
          ...(passcode.trim() ? { passcode: passcode.trim() } : {}),
        };
      } else if (authMode === 'register') {
        path = '/auth/register';
        payload = {
          full_name: fullName,
          email,
          password,
          role: registerRole,
        };
      }
      const res = await apiRequest<AuthSession>(path, { method: 'POST', body: payload });
      if (res.ok && res.data.access_token) {
        setSession(res.data);
        setPassword('');
        setPasscode('');
        void loadSetupStatus();
      } else {
        setAuthError(extractErrorMessage(res.data, 'Authentication failed.'));
      }
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    if (session?.refresh_token) {
      await apiRequest('/auth/logout', {
        method: 'POST',
        body: { refresh_token: session.refresh_token },
      });
    }
    setSession(null);
    setOverview(null);
    setSeedMsg(null);
    void loadSetupStatus();
  }

  async function handleSeedSample() {
    if (!session) return;
    setSeedMsg(null);
    const res = await apiRequest<{ faculty: string; department: string; created_courses: number; created_rooms: number }>(
      '/admin/seed-sample',
      { method: 'POST', token: session.access_token }
    );
    if (res.ok) {
      setSeedMsg(
        `Loaded ${res.data.faculty} (${res.data.created_rooms} classrooms, ${res.data.created_courses} courses).`
      );
      void loadOverview();
    } else {
      setSeedMsg(extractErrorMessage(res.data));
    }
  }

  async function copyBaseUrl() {
    await navigator.clipboard.writeText(`${window.location.origin}/api/v1`);
    setCopiedBase(true);
    setTimeout(() => setCopiedBase(false), 1800);
  }

  const tabs: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'qr', label: 'QR & Sessions', icon: QrCode },
    { id: 'explorer', label: 'API Explorer', icon: Code2 },
    { id: 'reports', label: 'Reports & Audit', icon: FileBarChart2 },
    { id: 'specs', label: 'PostgreSQL & OpenAPI', icon: Database },
  ];

  const apiBaseUrl = `${window.location.origin}/api/v1`;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="bg-[#0F2942] text-white border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#1D4ED8] flex items-center justify-center">
              <QrCode className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight leading-none">SmartAttend Backend</h1>
              <p className="text-xs text-slate-300 mt-1">REST API v1 Console &amp; Dynamic QR Workbench</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {session ? (
              <>
                <div className="hidden sm:block text-right">
                  <div className="text-xs font-medium text-white">{session.user.full_name}</div>
                  <div className="text-[11px] uppercase tracking-wider text-blue-300">
                    {session.user.role.replace('_', ' ')} · {session.institution?.code}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded-md transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" /> Sign Out
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-300 font-mono hidden sm:inline">
                /api/v1
              </span>
            )}
          </div>
        </div>

        {/* Navigation bar */}
        <nav className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap transition-colors ${
                  active
                    ? 'border-blue-400 text-white'
                    : 'border-transparent text-slate-300 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'explorer' && <ApiExplorer accessToken={session?.access_token ?? null} />}
        {activeTab === 'specs' && <SchemaSpecsView />}

        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left column: Auth card or institution summary */}
            <div className="lg:col-span-5 space-y-5">
              {!session ? (
                <div className="bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex items-center gap-2 mb-4">
                    <Shield className="w-5 h-5 text-[#1D4ED8]" />
                    <h2 className="text-base font-semibold text-slate-900">
                      {authMode === 'bootstrap'
                        ? 'Initial Administrator Setup'
                        : authMode === 'register'
                          ? 'Create Role Account'
                          : 'Sign In to Backend Console'}
                    </h2>
                  </div>

                  <div className="flex gap-1 p-1 bg-slate-100 rounded-md mb-4">
                    {(!setupStatus?.admin_initialized || setupStatus?.env_passcode_configured) && (
                      <button
                        type="button"
                        onClick={() => { setAuthMode('bootstrap'); setAuthError(null); }}
                        className={`flex-1 py-1.5 text-xs font-medium rounded ${
                          authMode === 'bootstrap' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'
                        }`}
                      >
                        Setup Admin
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => { setAuthMode('login'); setAuthError(null); }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded ${
                        authMode === 'login' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAuthMode('register'); setAuthError(null); }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded ${
                        authMode === 'register' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'
                      }`}
                    >
                      Register
                    </button>
                  </div>

                  {authError && (
                    <div className="mb-4 px-3 py-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
                      {authError}
                    </div>
                  )}

                  <form onSubmit={handleAuthSubmit} className="space-y-3">
                    {authMode !== 'login' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                        <input
                          type="text"
                          required
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          placeholder="Abebe Kebede"
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        />
                      </div>
                    )}

                    {authMode === 'bootstrap' && (
                      <div className="grid grid-cols-3 gap-2">
                        <div className="col-span-2">
                          <label className="block text-xs font-medium text-slate-700 mb-1">Institution Name</label>
                          <input
                            type="text"
                            required
                            value={institutionName}
                            onChange={(e) => setInstitutionName(e.target.value)}
                            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Code</label>
                          <input
                            type="text"
                            required
                            value={institutionCode}
                            onChange={(e) => setInstitutionCode(e.target.value.toUpperCase())}
                            className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md"
                          />
                        </div>
                      </div>
                    )}

                    {authMode === 'bootstrap' && setupStatus?.env_passcode_configured && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Admin Setup Passcode</label>
                        <input
                          type="password"
                          required
                          value={passcode}
                          onChange={(e) => setPasscode(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md"
                        />
                      </div>
                    )}

                    {authMode === 'register' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                        <select
                          value={registerRole}
                          onChange={(e) => setRegisterRole(e.target.value as typeof registerRole)}
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-md"
                        >
                          <option value="student">Student</option>
                          <option value="lecturer">Lecturer / Teacher</option>
                          <option value="hr_manager">HR / Manager</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@university.edu"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                      <input
                        type="password"
                        required
                        minLength={authMode === 'login' ? 1 : 8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Minimum 8 characters"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={authBusy}
                      className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] disabled:opacity-60 rounded-md transition-colors"
                    >
                      {authBusy
                        ? 'Working...'
                        : authMode === 'bootstrap'
                          ? 'Initialize Admin Account'
                          : authMode === 'register'
                            ? 'Create Account'
                            : 'Sign In'}
                    </button>
                  </form>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                  <div>
                    <p className="text-xs font-mono text-slate-500 uppercase tracking-wider">Active Institution</p>
                    <h2 className="text-lg font-semibold text-slate-900 mt-1">{session.institution?.name}</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Timezone: {session.institution?.timezone} · Threshold: {session.institution?.attendance_threshold_pct}% · Late weight: {session.institution?.late_weight} · QR TTL: {session.institution?.qr_ttl_seconds}s
                    </p>
                  </div>

                  {session.user.role === 'administrator' && (
                    <div className="pt-4 border-t border-slate-100 space-y-2">
                      <button
                        type="button"
                        onClick={() => void handleSeedSample()}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-blue-700 rounded-md transition-colors"
                      >
                        <Sparkles className="w-3.5 h-3.5" /> Load Sample Courses &amp; Classrooms
                      </button>
                      {seedMsg && <p className="text-xs text-emerald-700">{seedMsg}</p>}
                    </div>
                  )}

                  {overview && (
                    <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-100 tabular-nums">
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-slate-900">{overview.totals.courses}</div>
                        <div className="text-[11px] text-slate-500">Courses</div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-slate-900">{overview.totals.students}</div>
                        <div className="text-[11px] text-slate-500">Students</div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-slate-900">{overview.totals.sessions}</div>
                        <div className="text-[11px] text-slate-500">Sessions</div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-slate-900">{overview.totals.records}</div>
                        <div className="text-[11px] text-slate-500">Check-Ins</div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-emerald-700">{overview.overall_rate_pct}%</div>
                        <div className="text-[11px] text-slate-500">Attendance</div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                        <div className="text-lg font-semibold text-amber-700">{overview.totals.pending_corrections}</div>
                        <div className="text-[11px] text-slate-500">Corrections</div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Integration base URL card */}
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Frontend / Mobile API Base URL
                </h3>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md">
                    {apiBaseUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyBaseUrl()}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                  >
                    {copiedBase ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedBase ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>

            {/* Right column: Blueprint Safeguards & Endpoint Summary */}
            <div className="lg:col-span-7 space-y-5">
              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <h2 className="text-base font-semibold text-slate-900 mb-1">
                  SmartAttend Security &amp; Testing Rules
                </h2>
                <p className="text-xs text-slate-500 mb-4">
                  Every requirement from the SmartAttend Project Blueprint is enforced server-side.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {CHECKLIST_ITEMS.map((item) => (
                    <div key={item} className="flex items-start gap-2.5 p-3 bg-slate-50 border border-slate-100 rounded-md">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span className="text-xs text-slate-700 leading-relaxed">{item}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <h3 className="text-sm font-semibold text-slate-900 mb-3">
                  Quick Integration Guide
                </h3>
                <ol className="space-y-2.5 text-xs text-slate-600 list-decimal list-inside leading-relaxed">
                  <li>Initialize the first administrator account (or sign in) to obtain your in-memory Bearer token.</li>
                  <li>Call <code className="font-mono text-slate-800">POST /api/v1/admin/seed-sample</code> to populate faculties, classrooms, and courses.</li>
                  <li>Use the <strong>QR &amp; Sessions</strong> tab to open a rotating QR attendance session and test check-ins.</li>
                  <li>Export <code className="font-mono text-slate-800">/api/v1/openapi.json</code> or <code className="font-mono text-slate-800">/api/v1/schema/postgres</code> from <strong>PostgreSQL &amp; OpenAPI</strong> to wire your Android or Next.js frontend.</li>
                </ol>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'qr' && (
          session ? (
            <QrWorkbench accessToken={session.access_token} role={session.user.role} />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <QrCode className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm text-slate-600">Sign in on the Overview tab to open sessions and test dynamic QR check-ins.</p>
            </div>
          )
        )}

        {activeTab === 'reports' && (
          session ? (
            <ReportsAuditView accessToken={session.access_token} role={session.user.role} />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <FileBarChart2 className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm text-slate-600">Sign in on the Overview tab to view risk indicators, reports, and audit logs.</p>
            </div>
          )
        )}
      </main>
    </div>
  );
}
