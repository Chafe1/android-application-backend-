import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { buildCsv, calculateAttendanceSummary } from '../attendance-math.ts';
import { getClientIp, parseBody, requireAuth, requireRoles, type AuthenticatedRequest } from '../middleware.ts';
import { openApiSpec } from '../openapi.ts';
import { newId, nowUtcIso } from '../security.ts';
import { ApiError, store } from '../store.ts';

const router = Router();

const employeeSchema = z.object({
  user_id: z.string().uuid(),
  department_id: z.string().uuid(),
  employee_number: z.string().trim().min(2).max(64),
  job_title: z.string().trim().min(2).max(120),
  shift_name: z.string().trim().min(2).max(80).default('Day Shift'),
  shift_start: z.string().regex(/^\d{2}:\d{2}$/).default('08:30'),
  shift_end: z.string().regex(/^\d{2}:\d{2}$/).default('17:00'),
});

const employeeCheckInSchema = z.object({
  employee_id: z.string().uuid().optional(),
  note: z.string().trim().max(250).optional(),
});

// Public OpenAPI 3.1 spec & PostgreSQL DDL export
router.get('/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});

router.get('/schema/postgres', (_req, res, next) => {
  try {
    const schemaPath = path.resolve(process.cwd(), 'database', 'schema.sql');
    const sql = fs.readFileSync(schemaPath, 'utf8');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(sql);
  } catch (err) {
    next(err);
  }
});

// Analytics overview
router.get(
  '/analytics/overview',
  requireAuth,
  requireRoles('administrator', 'lecturer', 'hr_manager'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const inst = store.db.institutions.find((i) => i.id === instId)!;

    let courses = store.db.courses.filter((c) => c.institution_id === instId);
    if (req.auth!.role === 'lecturer') {
      const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
      courses = courses.filter((c) => c.lecturer_id === lecturer?.id);
    }
    const courseIds = new Set(courses.map((c) => c.id));
    const sessions = store.db.attendance_sessions.filter(
      (s) => s.institution_id === instId && (req.auth!.role !== 'lecturer' || courseIds.has(s.course_id))
    );
    const records = store.db.attendance_records.filter(
      (r) => r.institution_id === instId && (req.auth!.role !== 'lecturer' || courseIds.has(r.course_id))
    );

    const methodBreakdown = {
      qr: records.filter((r) => r.method === 'qr').length,
      manual: records.filter((r) => r.method === 'manual').length,
      nfc: records.filter((r) => r.method === 'nfc').length,
      offline_sync: records.filter((r) => r.method === 'offline_sync').length,
    };

    const statusBreakdown = {
      present: records.filter((r) => r.status === 'present').length,
      late: records.filter((r) => r.status === 'late').length,
      excused: records.filter((r) => r.status === 'excused').length,
      absent: records.filter((r) => r.status === 'absent').length,
    };

    const totalPossible = records.length;
    const weighted =
      statusBreakdown.present +
      statusBreakdown.excused +
      statusBreakdown.late * inst.late_weight;
    const overall_rate_pct =
      totalPossible === 0 ? 100 : Math.round((weighted / totalPossible) * 10000) / 100;

    // Daily trend (UTC date)
    const byDate = new Map<string, { present: number; late: number; excused: number; absent: number }>();
    for (const r of records) {
      const day = r.checked_in_at.slice(0, 10);
      const bucket = byDate.get(day) ?? { present: 0, late: 0, excused: 0, absent: 0 };
      bucket[r.status] += 1;
      byDate.set(day, bucket);
    }
    const daily_trend = Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => {
        const total = counts.present + counts.late + counts.excused + counts.absent;
        const rate =
          total === 0
            ? 0
            : Math.round(((counts.present + counts.excused + counts.late * inst.late_weight) / total) * 10000) / 100;
        return { date, ...counts, total, attendance_rate_pct: rate };
      });

    res.json({
      institution: { id: inst.id, name: inst.name, code: inst.code, timezone: inst.timezone },
      totals: {
        faculties: store.db.faculties.filter((f) => f.institution_id === instId).length,
        departments: store.db.departments.filter((d) => d.institution_id === instId).length,
        courses: courses.length,
        students: store.db.students.filter((s) => s.institution_id === instId).length,
        lecturers: store.db.lecturers.filter((l) => l.institution_id === instId).length,
        employees: store.db.employees.filter((e) => e.institution_id === instId).length,
        sessions: sessions.length,
        open_sessions: sessions.filter((s) => s.status === 'open').length,
        records: records.length,
        pending_corrections: store.db.correction_requests.filter(
          (c) => c.institution_id === instId && c.status === 'pending'
        ).length,
      },
      overall_rate_pct,
      late_weight: inst.late_weight,
      threshold_pct: inst.attendance_threshold_pct,
      method_breakdown: methodBreakdown,
      status_breakdown: statusBreakdown,
      daily_trend,
    });
  }
);

// Risk indicators for supportive human review (Blueprint Section 4)
router.get(
  '/analytics/risk',
  requireAuth,
  requireRoles('administrator', 'lecturer'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const inst = store.db.institutions.find((i) => i.id === instId)!;

    let courses = store.db.courses.filter((c) => c.institution_id === instId);
    if (req.auth!.role === 'lecturer') {
      const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
      courses = courses.filter((c) => c.lecturer_id === lecturer?.id);
    }

    const flagged: Array<Record<string, unknown>> = [];
    for (const course of courses) {
      const sessions = store.db.attendance_sessions.filter((s) => s.course_id === course.id);
      if (sessions.length === 0) continue;
      const enrollments = store.db.enrollments.filter(
        (e) => e.course_id === course.id && e.status === 'active'
      );
      for (const enr of enrollments) {
        const student = store.db.students.find((s) => s.id === enr.student_id);
        if (!student) continue;
        const user = store.db.users.find((u) => u.id === student.user_id);
        const records = store.db.attendance_records.filter(
          (r) => r.course_id === course.id && r.student_id === student.id
        );
        const summary = calculateAttendanceSummary({ records, sessions, institution: inst, course });
        if (summary.risk_level !== 'healthy') {
          flagged.push({
            student_id: student.id,
            student_number: student.student_number,
            student_name: user?.full_name ?? 'Unknown',
            course_id: course.id,
            course_code: course.code,
            course_title: course.title,
            attendance_percentage: summary.attendance_percentage,
            threshold_pct: summary.threshold_pct,
            risk_level: summary.risk_level,
            absent_count: summary.absent_count,
            late_count: summary.late_count,
            total_sessions: summary.total_sessions,
            recommendation:
              summary.risk_level === 'critical'
                ? 'Schedule supportive academic advisor check-in immediately.'
                : summary.risk_level === 'at_risk'
                  ? 'Send supportive reminder and offer makeup guidance.'
                  : 'Monitor upcoming sessions for attendance trend.',
          });
        }
      }
    }

    const order: Record<string, number> = { critical: 0, at_risk: 1, watch: 2 };
    flagged.sort((a, b) => (order[String(a.risk_level)] ?? 9) - (order[String(b.risk_level)] ?? 9));
    res.json({ items: flagged, total: flagged.length });
  }
);

// Reports: course (JSON or CSV)
router.get(
  '/reports/course/:courseId',
  requireAuth,
  requireRoles('administrator', 'lecturer'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const inst = store.db.institutions.find((i) => i.id === instId)!;
      const course = store.db.courses.find(
        (c) => c.id === req.params.courseId && c.institution_id === instId
      );
      if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
      if (req.auth!.role === 'lecturer') {
        const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
        if (!lecturer || course.lecturer_id !== lecturer.id) {
          throw new ApiError(403, 'FORBIDDEN', 'Only the assigned lecturer or admin can export this report.');
        }
      }

      const fromDate = typeof req.query.from === 'string' ? req.query.from : undefined;
      const toDate = typeof req.query.to === 'string' ? req.query.to : undefined;
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';

      let sessions = store.db.attendance_sessions.filter((s) => s.course_id === course.id);
      if (fromDate) sessions = sessions.filter((s) => s.created_at.slice(0, 10) >= fromDate);
      if (toDate) sessions = sessions.filter((s) => s.created_at.slice(0, 10) <= toDate);
      const sessionIds = new Set(sessions.map((s) => s.id));

      const enrollments = store.db.enrollments.filter((e) => e.course_id === course.id);
      const rows = enrollments.map((e) => {
        const student = store.db.students.find((s) => s.id === e.student_id)!;
        const user = store.db.users.find((u) => u.id === student.user_id);
        const records = store.db.attendance_records.filter(
          (r) => sessionIds.has(r.attendance_session_id) && r.student_id === student.id
        );
        const summary = calculateAttendanceSummary({ records, sessions, institution: inst, course });
        return {
          student_id: student.id,
          student_number: student.student_number,
          student_name: user?.full_name ?? 'Unknown',
          email: user?.email ?? '',
          ...summary,
        };
      });

      if (format === 'csv') {
        const csv = buildCsv(
          [
            'Student Number',
            'Student Name',
            'Email',
            'Total Sessions',
            'Present',
            'Late',
            'Excused',
            'Absent',
            'Unmarked',
            'Attendance %',
            'Meets Threshold',
            'Risk Level',
          ],
          rows.map((r) => [
            r.student_number,
            r.student_name,
            r.email,
            r.total_sessions,
            r.present_count,
            r.late_count,
            r.excused_count,
            r.absent_count,
            r.unmarked_count,
            r.attendance_percentage,
            r.meets_threshold ? 'YES' : 'NO',
            r.risk_level,
          ])
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="smartattend-${course.code}-report.csv"`);
        res.send(csv);
        return;
      }

      res.json({
        generated_at: nowUtcIso(),
        course: { id: course.id, code: course.code, title: course.title, min_attendance_pct: course.min_attendance_pct },
        filters: { from: fromDate ?? null, to: toDate ?? null },
        session_count: sessions.length,
        rows,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Reports: department
router.get(
  '/reports/department/:departmentId',
  requireAuth,
  requireRoles('administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const inst = store.db.institutions.find((i) => i.id === instId)!;
      const dept = store.db.departments.find(
        (d) => d.id === req.params.departmentId && d.institution_id === instId
      );
      if (!dept) throw new ApiError(404, 'DEPARTMENT_NOT_FOUND', 'Department not found.');

      const courses = store.db.courses.filter((c) => c.department_id === dept.id);
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';

      const rows = courses.map((course) => {
        const sessions = store.db.attendance_sessions.filter((s) => s.course_id === course.id);
        const records = store.db.attendance_records.filter((r) => r.course_id === course.id);
        const enrolled = store.db.enrollments.filter((e) => e.course_id === course.id && e.status === 'active').length;
        const present = records.filter((r) => r.status === 'present').length;
        const late = records.filter((r) => r.status === 'late').length;
        const excused = records.filter((r) => r.status === 'excused').length;
        const absent = records.filter((r) => r.status === 'absent').length;
        const total = records.length;
        const rate =
          total === 0
            ? 100
            : Math.round(((present + excused + late * inst.late_weight) / total) * 10000) / 100;
        return {
          course_id: course.id,
          course_code: course.code,
          course_title: course.title,
          enrolled_students: enrolled,
          session_count: sessions.length,
          total_records: total,
          present_count: present,
          late_count: late,
          excused_count: excused,
          absent_count: absent,
          attendance_rate_pct: rate,
        };
      });

      if (format === 'csv') {
        const csv = buildCsv(
          ['Course Code', 'Course Title', 'Enrolled', 'Sessions', 'Records', 'Present', 'Late', 'Excused', 'Absent', 'Attendance %'],
          rows.map((r) => [
            r.course_code,
            r.course_title,
            r.enrolled_students,
            r.session_count,
            r.total_records,
            r.present_count,
            r.late_count,
            r.excused_count,
            r.absent_count,
            r.attendance_rate_pct,
          ])
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="smartattend-dept-${dept.code}-report.csv"`);
        res.send(csv);
        return;
      }

      res.json({ generated_at: nowUtcIso(), department: dept, rows });
    } catch (err) {
      next(err);
    }
  }
);

// Reports: full institution attendance log
router.get(
  '/reports/attendance',
  requireAuth,
  requireRoles('administrator', 'hr_manager'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';
    const records = store.db.attendance_records
      .filter((r) => r.institution_id === instId)
      .sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))
      .map((r) => {
        const course = store.db.courses.find((c) => c.id === r.course_id);
        const session = store.db.attendance_sessions.find((s) => s.id === r.attendance_session_id);
        const student = store.db.students.find((s) => s.id === r.student_id);
        const user = student ? store.db.users.find((u) => u.id === student.user_id) : null;
        return {
          record_id: r.id,
          course_code: course?.code ?? '',
          session_title: session?.title ?? '',
          student_number: student?.student_number ?? '',
          student_name: user?.full_name ?? '',
          status: r.status,
          method: r.method,
          checked_in_at: r.checked_in_at,
          location_verified: r.location_verified,
          correction_reason: r.correction_reason ?? '',
        };
      });

    if (format === 'csv') {
      const csv = buildCsv(
        ['Record ID', 'Course', 'Session', 'Student Number', 'Student Name', 'Status', 'Method', 'Checked In (UTC)', 'Location Verified', 'Correction Reason'],
        records.map((r) => [
          r.record_id,
          r.course_code,
          r.session_title,
          r.student_number,
          r.student_name,
          r.status,
          r.method,
          r.checked_in_at,
          r.location_verified ?? '',
          r.correction_reason,
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="smartattend-attendance-report.csv"');
      res.send(csv);
      return;
    }

    res.json({ generated_at: nowUtcIso(), total: records.length, items: records });
  }
);

// HR / Employee Management
router.get(
  '/employees',
  requireAuth,
  requireRoles('administrator', 'hr_manager'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const items = store.db.employees
      .filter((e) => e.institution_id === instId)
      .map((e) => {
        const user = store.db.users.find((u) => u.id === e.user_id);
        const dept = store.db.departments.find((d) => d.id === e.department_id);
        return {
          ...e,
          full_name: user?.full_name ?? 'Unknown',
          email: user?.email ?? '',
          department_name: dept?.name ?? null,
        };
      });
    res.json({ items, total: items.length });
  }
);

router.post(
  '/employees',
  requireAuth,
  requireRoles('administrator', 'hr_manager'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(employeeSchema, req.body);
      const instId = req.auth!.institutionId;
      const user = store.db.users.find((u) => u.id === body.user_id && u.institution_id === instId);
      if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
      const dept = store.db.departments.find((d) => d.id === body.department_id && d.institution_id === instId);
      if (!dept) throw new ApiError(404, 'DEPARTMENT_NOT_FOUND', 'Department not found.');
      if (store.db.employees.some((e) => e.user_id === user.id)) {
        throw new ApiError(409, 'EMPLOYEE_EXISTS', 'Employee profile already exists for this user.');
      }
      const emp = {
        id: newId(),
        institution_id: instId,
        user_id: user.id,
        department_id: dept.id,
        employee_number: body.employee_number,
        job_title: body.job_title,
        shift_name: body.shift_name,
        shift_start: body.shift_start,
        shift_end: body.shift_end,
        created_at: nowUtcIso(),
      };
      store.db.employees.push(emp);
      store.save();
      res.status(201).json(emp);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/employees/check-in',
  requireAuth,
  requireRoles('hr_manager', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(employeeCheckInSchema, req.body ?? {});
      const instId = req.auth!.institutionId;
      const emp = body.employee_id
        ? store.db.employees.find((e) => e.id === body.employee_id && e.institution_id === instId)
        : store.db.employees.find((e) => e.user_id === req.auth!.user.id && e.institution_id === instId);
      if (!emp) throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile not found.');

      const nowDate = new Date();
      const work_date = nowDate.toISOString().slice(0, 10);
      if (store.db.employee_attendance.some((a) => a.employee_id === emp.id && a.work_date === work_date)) {
        throw new ApiError(409, 'DUPLICATE_CHECKIN', 'Employee has already checked in for today.');
      }

      const [shiftHour, shiftMin] = emp.shift_start.split(':').map(Number);
      const shiftStartTotal = shiftHour * 60 + shiftMin;
      const nowTotal = nowDate.getUTCHours() * 60 + nowDate.getUTCMinutes();
      const minutesLate = Math.max(0, nowTotal - shiftStartTotal);

      const rec = {
        id: newId(),
        institution_id: instId,
        employee_id: emp.id,
        work_date,
        checked_in_at: nowDate.toISOString(),
        status: minutesLate > 10 ? ('late' as const) : ('present' as const),
        minutes_late: minutesLate,
        note: body.note ?? null,
      };
      store.db.employee_attendance.push(rec);
      store.save();
      res.status(201).json(rec);
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/employees/attendance',
  requireAuth,
  requireRoles('hr_manager', 'administrator'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const items = store.db.employee_attendance
      .filter((a) => a.institution_id === instId)
      .sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))
      .map((a) => {
        const emp = store.db.employees.find((e) => e.id === a.employee_id);
        const user = emp ? store.db.users.find((u) => u.id === emp.user_id) : null;
        return {
          ...a,
          employee_number: emp?.employee_number ?? null,
          full_name: user?.full_name ?? 'Unknown',
          shift_name: emp?.shift_name ?? null,
        };
      });
    res.json({ items, total: items.length });
  }
);

// Notifications
router.get('/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const userId = req.auth!.user.id;
  const items = store.db.notifications
    .filter((n) => n.institution_id === instId && n.user_id === userId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const unread_count = items.filter((n) => !n.read_at).length;
  res.json({ items, unread_count, total: items.length });
});

router.patch('/notifications/:id/read', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const notif = store.db.notifications.find(
      (n) =>
        n.id === req.params.id &&
        n.institution_id === req.auth!.institutionId &&
        n.user_id === req.auth!.user.id
    );
    if (!notif) throw new ApiError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
    if (!notif.read_at) {
      notif.read_at = nowUtcIso();
      store.save();
    }
    res.json(notif);
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
  const now = nowUtcIso();
  let updated = 0;
  for (const n of store.db.notifications) {
    if (
      n.institution_id === req.auth!.institutionId &&
      n.user_id === req.auth!.user.id &&
      !n.read_at
    ) {
      n.read_at = now;
      updated += 1;
    }
  }
  if (updated > 0) store.save();
  res.json({ marked_read: updated });
});

// Audit logs (Admin only)
router.get('/audit-logs', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const entityType = typeof req.query.entity_type === 'string' ? req.query.entity_type : undefined;
  const action = typeof req.query.action === 'string' ? req.query.action : undefined;
  const limitRaw = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 100;

  let items = store.db.audit_logs.filter((a) => a.institution_id === instId);
  if (entityType) items = items.filter((a) => a.entity_type === entityType);
  if (action) items = items.filter((a) => a.action.includes(action));

  const enriched = items.slice(0, limit).map((a) => {
    const actor = a.actor_user_id ? store.db.users.find((u) => u.id === a.actor_user_id) : null;
    return {
      ...a,
      actor_name: actor?.full_name ?? 'System',
      actor_email: actor?.email ?? null,
    };
  });
  res.json({ items: enriched, total: items.length });
});

// Admin helper to seed sample academic structure (no hardcoded passwords or fake login accounts!)
router.post('/admin/seed-sample', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const now = nowUtcIso();

  let fac = store.db.faculties.find((f) => f.institution_id === instId && f.code === 'FOC');
  if (!fac) {
    fac = {
      id: newId(),
      institution_id: instId,
      name: 'Faculty of Computing & Informatics',
      code: 'FOC',
      dean_user_id: req.auth!.user.id,
      created_at: now,
    };
    store.db.faculties.push(fac);
  }

  let dept = store.db.departments.find((d) => d.institution_id === instId && d.code === 'SWE');
  if (!dept) {
    dept = {
      id: newId(),
      institution_id: instId,
      faculty_id: fac.id,
      name: 'Software Engineering',
      code: 'SWE',
      head_user_id: null,
      created_at: now,
    };
    store.db.departments.push(dept);
  }

  const classroomsToSeed = [
    { building: 'Science Hall', room_code: 'SH-204', name: 'Lecture Theatre 204', capacity: 120, latitude: 9.032, longitude: 38.7469, geofence_radius_meters: 120 },
    { building: 'Innovation Lab', room_code: 'IL-102', name: 'Mobile Systems Lab', capacity: 45, latitude: 9.0325, longitude: 38.7475, geofence_radius_meters: 80 },
    { building: 'Main Block', room_code: 'MB-301', name: 'Seminar Room 301', capacity: 60, latitude: 9.0318, longitude: 38.7462, geofence_radius_meters: 100 },
  ];
  let createdRooms = 0;
  for (const r of classroomsToSeed) {
    if (!store.db.classrooms.some((c) => c.institution_id === instId && c.room_code === r.room_code)) {
      store.db.classrooms.push({
        id: newId(),
        institution_id: instId,
        ...r,
        created_at: now,
      });
      createdRooms += 1;
    }
  }

  const firstLec = store.db.lecturers.find((l) => l.institution_id === instId);
  const coursesToSeed = [
    { code: 'SE101', title: 'Introduction to Software Engineering', credits: 3, min_attendance_pct: 75 },
    { code: 'CS204', title: 'Database Systems & PostgreSQL', credits: 4, min_attendance_pct: 80 },
    { code: 'MA302', title: 'Android Application Development', credits: 3, min_attendance_pct: 75 },
  ];
  let createdCourses = 0;
  for (const c of coursesToSeed) {
    if (!store.db.courses.some((existing) => existing.institution_id === instId && existing.code === c.code)) {
      const course = {
        id: newId(),
        institution_id: instId,
        department_id: dept.id,
        lecturer_id: firstLec?.id ?? null,
        code: c.code,
        title: c.title,
        credits: c.credits,
        academic_year: '2026/2027',
        semester: 'Semester 1',
        min_attendance_pct: c.min_attendance_pct,
        created_at: now,
      };
      store.db.courses.push(course);
      createdCourses += 1;

      const room = store.db.classrooms.find((rm) => rm.institution_id === instId);
      if (room) {
        store.db.schedules.push({
          id: newId(),
          institution_id: instId,
          course_id: course.id,
          classroom_id: room.id,
          lecturer_id: firstLec?.id ?? null,
          day_of_week: (createdCourses % 5) + 1,
          start_time: '09:00',
          end_time: '10:30',
          effective_from: '2026-09-01',
          effective_until: '2027-01-31',
          created_at: now,
        });
      }
    }
  }

  store.appendAudit({
    institution_id: instId,
    actor_user_id: req.auth!.user.id,
    actor_role: req.auth!.role,
    action: 'admin.seed_sample',
    entity_type: 'institution',
    entity_id: instId,
    reason: 'Loaded sample academic structure (faculty, department, classrooms, courses, schedules)',
    after_json: { created_rooms: createdRooms, created_courses: createdCourses },
    ip_address: getClientIp(req),
  });
  store.save();

  res.status(201).json({
    seeded: true,
    faculty: fac.name,
    department: dept.name,
    created_rooms: createdRooms,
    created_courses: createdCourses,
  });
});

export default router;
