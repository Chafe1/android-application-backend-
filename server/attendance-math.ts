import type { AttendanceRecord, AttendanceSession, Course, Institution } from './types.ts';
import { escapeCsvCell } from './security.ts';

export interface AttendanceSummary {
  total_sessions: number;
  recorded_sessions: number;
  present_count: number;
  late_count: number;
  excused_count: number;
  absent_count: number;
  unmarked_count: number;
  late_weight: number;
  threshold_pct: number;
  attendance_percentage: number;
  meets_threshold: boolean;
  risk_level: 'healthy' | 'watch' | 'at_risk' | 'critical';
  formula: string;
}

/**
 * Documented SmartAttend Attendance Calculation Rule (Blueprint Section 4 & 13):
 *   effective_attended = present_count + excused_count + (late_count * late_weight)
 *   denominator        = total_closed_or_recorded_sessions
 *   percentage         = denominator === 0 ? 100 : round((effective_attended / denominator) * 100, 2)
 */
export function calculateAttendanceSummary(params: {
  records: AttendanceRecord[];
  sessions: AttendanceSession[];
  institution: Institution;
  course?: Course | null;
}): AttendanceSummary {
  const { records, sessions, institution, course } = params;
  const lateWeight = institution.late_weight;
  const threshold = course ? course.min_attendance_pct : institution.attendance_threshold_pct;

  const present_count = records.filter((r) => r.status === 'present').length;
  const late_count = records.filter((r) => r.status === 'late').length;
  const excused_count = records.filter((r) => r.status === 'excused').length;
  const absent_count = records.filter((r) => r.status === 'absent').length;

  const relevantSessionIds = new Set(
    sessions.filter((s) => s.status === 'closed' || s.status === 'open').map((s) => s.id)
  );
  for (const rec of records) {
    relevantSessionIds.add(rec.attendance_session_id);
  }
  const total_sessions = relevantSessionIds.size;
  const recorded_sessions = records.length;
  const unmarked_count = Math.max(0, total_sessions - recorded_sessions);

  const effectiveAttended = present_count + excused_count + late_count * lateWeight;
  const percentage =
    total_sessions === 0 ? 100 : Math.round((effectiveAttended / total_sessions) * 10000) / 100;

  let risk_level: AttendanceSummary['risk_level'] = 'healthy';
  if (total_sessions > 0) {
    if (percentage < Math.max(50, threshold - 15)) {
      risk_level = 'critical';
    } else if (percentage < threshold) {
      risk_level = 'at_risk';
    } else if (percentage < threshold + 10) {
      risk_level = 'watch';
    }
  }

  return {
    total_sessions,
    recorded_sessions,
    present_count,
    late_count,
    excused_count,
    absent_count,
    unmarked_count,
    late_weight: lateWeight,
    threshold_pct: threshold,
    attendance_percentage: percentage,
    meets_threshold: percentage >= threshold,
    risk_level,
    formula: '((present + excused + late * late_weight) / total_sessions) * 100',
  };
}

export function buildCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}
