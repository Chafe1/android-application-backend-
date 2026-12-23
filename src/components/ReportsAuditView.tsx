import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiRequest, downloadAuthenticatedCsv, type UserRole } from '../lib/api.ts';

interface AuditItem {
  id: string;
  action: string;
  entity_type: string;
  actor_name: string;
  actor_role: string;
  reason: string | null;
  created_at: string;
}

interface RiskItem {
  student_name: string;
  student_number: string;
  course_code: string;
  attendance_percentage: number;
  threshold_pct: number;
  risk_level: 'watch' | 'at_risk' | 'critical';
  recommendation: string;
}

interface CorrectionItem {
  id: string;
  student_name: string;
  student_number: string | null;
  course_code: string | null;
  session_title: string | null;
  requested_status: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

interface ReportsAuditViewProps {
  accessToken: string;
  role: UserRole;
}

export function ReportsAuditView({ accessToken, role }: ReportsAuditViewProps) {
  const [audits, setAudits] = useState<AuditItem[]>([]);
  const [risks, setRisks] = useState<RiskItem[]>([]);
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const corrRes = await apiRequest<{ items: CorrectionItem[] }>('/correction-requests', {
      token: accessToken,
    });
    if (corrRes.ok) setCorrections(corrRes.data.items || []);

    if (role === 'administrator' || role === 'lecturer') {
      const riskRes = await apiRequest<{ items: RiskItem[] }>('/analytics/risk', { token: accessToken });
      if (riskRes.ok) setRisks(riskRes.data.items || []);
    }
    if (role === 'administrator') {
      const audRes = await apiRequest<{ items: AuditItem[] }>('/audit-logs?limit=50', { token: accessToken });
      if (audRes.ok) setAudits(audRes.data.items || []);
    }
  }, [accessToken, role]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleReview(id: string, status: 'approved' | 'rejected') {
    const note = status === 'approved' ? 'Approved after verification.' : 'Declined after reviewing attendance log.';
    const res = await apiRequest(`/correction-requests/${id}`, {
      method: 'PATCH',
      token: accessToken,
      body: { status, review_note: note },
    });
    if (res.ok) {
      setStatusMsg(`Correction request ${status}.`);
      await loadData();
    }
  }

  async function handleExportAttendanceCsv() {
    const ok = await downloadAuthenticatedCsv(
      '/api/v1/reports/attendance?format=csv',
      accessToken,
      'smartattend-attendance-report.csv'
    );
    setStatusMsg(ok ? 'Attendance CSV report downloaded.' : 'Export requires Administrator or HR Manager role.');
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Reports, Risk Review &amp; Audit History</h2>
          <p className="text-xs text-slate-500">All timestamps stored in UTC. CSV exports apply formula-injection protection.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          {(role === 'administrator' || role === 'hr_manager') && (
            <button
              type="button"
              onClick={() => void handleExportAttendanceCsv()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] rounded-md"
            >
              <Download className="w-3.5 h-3.5" /> Export Attendance CSV
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {statusMsg}
        </div>
      )}

      {/* Correction Requests */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Correction Requests ({corrections.length})
          </h3>
        </div>
        {corrections.length === 0 ? (
          <p className="p-4 text-xs text-slate-500">No correction requests submitted yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {corrections.map((c) => (
              <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-slate-900">
                    {c.student_name} <span className="text-xs font-mono text-slate-500">{c.course_code}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Requests <strong>{c.requested_status}</strong> — {c.reason}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {c.status === 'pending' && (role === 'administrator' || role === 'lecturer') ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleReview(c.id, 'approved')}
                        className="px-3 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded hover:bg-emerald-100"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReview(c.id, 'rejected')}
                        className="px-3 py-1 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded hover:bg-rose-100"
                      >
                        Reject
                      </button>
                    </>
                  ) : (
                    <span className="px-2 py-0.5 text-xs font-semibold uppercase rounded bg-slate-100 text-slate-600">
                      {c.status}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Risk Indicators */}
      {(role === 'administrator' || role === 'lecturer') && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Attendance Risk Indicators ({risks.length})
            </h3>
          </div>
          {risks.length === 0 ? (
            <p className="p-4 text-xs text-slate-500">No students are currently below attendance thresholds.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {risks.map((r, i) => (
                <div key={`${r.student_number}-${r.course_code}-${i}`} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-slate-900">
                      {r.student_name} <span className="text-xs font-mono text-slate-500">{r.course_code}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">{r.recommendation}</p>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-sm font-semibold text-slate-900">{r.attendance_percentage}%</div>
                    <div className="text-[11px] uppercase font-semibold text-amber-700">{r.risk_level.replace('_', ' ')}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Immutable Audit Log */}
      {role === 'administrator' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Immutable Audit Log ({audits.length})
            </h3>
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50/70 text-slate-500 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Action</th>
                  <th className="text-left px-4 py-2 font-medium">Entity</th>
                  <th className="text-left px-4 py-2 font-medium">Actor</th>
                  <th className="text-left px-4 py-2 font-medium">Reason</th>
                  <th className="text-left px-4 py-2 font-medium">UTC Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {audits.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-2 font-mono text-slate-800">{a.action}</td>
                    <td className="px-4 py-2 text-slate-600">{a.entity_type}</td>
                    <td className="px-4 py-2 text-slate-700">{a.actor_name}</td>
                    <td className="px-4 py-2 text-slate-500 max-w-xs truncate">{a.reason || '—'}</td>
                    <td className="px-4 py-2 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {a.created_at.replace('T', ' ').slice(0, 19)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
