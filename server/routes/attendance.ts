import { Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { calculateAttendanceSummary } from '../attendance-math.ts';
import { getClientIp, parseBody, requireAuth, requireRoles, type AuthenticatedRequest } from '../middleware.ts';
import {
  generateQrToken,
  haversineDistanceMeters,
  newId,
  newQrSecret,
  nowUtcIso,
  parseQrTokenSessionId,
  sanitizeSession,
  verifyQrTokenForSession,
} from '../security.ts';
import { ApiError, store } from '../store.ts';
import type { AttendanceRecord, AttendanceSession, Course } from '../types.ts';

const router = Router();

const createSessionSchema = z.object({
  course_id: z.string().uuid(),
  schedule_id: z.string().uuid().nullable().optional(),
  classroom_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(2).max(180),
  method: z.enum(['qr', 'manual', 'nfc']).default('qr'),
  qr_rotation_seconds: z.number().int().min(10).max(300).optional(),
  duration_minutes: z.number().int().min(5).max(480).default(90),
  location_required: z.boolean().optional(),
  center_lat: z.number().min(-90).max(90).nullable().optional(),
  center_lng: z.number().min(-180).max(180).nullable().optional(),
  geofence_radius_meters: z.number().int().min(10).max(5000).nullable().optional(),
  auto_open: z.boolean().default(false),
});

const openSessionSchema = z.object({
  duration_minutes: z.number().int().min(5).max(480).default(90),
  rotate_secret: z.boolean().default(true),
});

const closeSessionSchema = z.object({
  mark_unmarked_absent: z.boolean().default(false),
});

const qrCheckInSchema = z.object({
  qr_token: z.string().trim().min(10).max(512),
  client_idempotency_key: z.string().trim().min(4).max(128).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

const manualMarkSchema = z.object({
  student_id: z.string().uuid(),
  status: z.enum(['present', 'absent', 'late', 'excused']),
  reason: z.string().trim().max(500).optional(),
  client_idempotency_key: z.string().trim().min(4).max(128).optional(),
});

const updateRecordSchema = z.object({
  status: z.enum(['present', 'absent', 'late', 'excused']),
  reason: z.string().trim().min(3, 'A justification reason (at least 3 characters) is required for attendance corrections.').max(500),
});

const syncBatchSchema = z.object({
  items: z.array(
    z.object({
      client_idempotency_key: z.string().trim().min(4).max(128),
      type: z.enum(['qr_check_in', 'manual_mark']),
      qr_token: z.string().trim().optional(),
      session_id: z.string().uuid().optional(),
      student_id: z.string().uuid().optional(),
      status: z.enum(['present', 'absent', 'late', 'excused']).optional(),
      reason: z.string().trim().max(500).optional(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
    })
  ).min(1).max(100),
});

const createCorrectionSchema = z.object({
  attendance_session_id: z.string().uuid(),
  requested_status: z.enum(['present', 'late', 'excused']),
  reason: z.string().trim().min(5).max(500),
});

const reviewCorrectionSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  review_note: z.string().trim().min(3).max(500),
});

function assertCanManageCourse(req: AuthenticatedRequest, course: Course): string {
  if (req.auth!.role === 'administrator') {
    const existingLec = store.db.lecturers.find((l) => l.id === course.lecturer_id);
    if (existingLec) return existingLec.id;
    const anyLec = store.db.lecturers.find((l) => l.institution_id === req.auth!.institutionId);
    return anyLec?.id ?? req.auth!.user.id;
  }
  if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    if (!lecturer || course.lecturer_id !== lecturer.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Only the assigned lecturer or an administrator can manage this course.');
    }
    return lecturer.id;
  }
  throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to manage attendance sessions.');
}

function assertCanManageSession(req: AuthenticatedRequest, session: AttendanceSession): void {
  if (req.auth!.role === 'administrator') return;
  if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    const course = store.db.courses.find((c) => c.id === session.course_id);
    if (lecturer && (session.lecturer_id === lecturer.id || course?.lecturer_id === lecturer.id)) {
      return;
    }
    throw new ApiError(403, 'FORBIDDEN', 'Only the authorized lecturer or an administrator can manage this session.');
  }
  throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to manage this session.');
}

function enrichRecord(rec: AttendanceRecord) {
  const student = store.db.students.find((s) => s.id === rec.student_id);
  const studentUser = student ? store.db.users.find((u) => u.id === student.user_id) : null;
  const session = store.db.attendance_sessions.find((s) => s.id === rec.attendance_session_id);
  const course = store.db.courses.find((c) => c.id === rec.course_id);
  return {
    ...rec,
    student_number: student?.student_number ?? null,
    student_name: studentUser?.full_name ?? 'Unknown',
    session_title: session?.title ?? null,
    course_code: course?.code ?? null,
    course_title: course?.title ?? null,
  };
}

function enrichSession(session: AttendanceSession) {
  const course = store.db.courses.find((c) => c.id === session.course_id);
  const classroom = session.classroom_id
    ? store.db.classrooms.find((r) => r.id === session.classroom_id)
    : null;
  const enrolledCount = store.db.enrollments.filter(
    (e) => e.course_id === session.course_id && e.status === 'active'
  ).length;
  const records = store.db.attendance_records.filter((r) => r.attendance_session_id === session.id);
  return {
    ...sanitizeSession(session),
    course_code: course?.code ?? null,
    course_title: course?.title ?? null,
    classroom_name: classroom ? `${classroom.building} ${classroom.room_code}` : null,
    enrolled_count: enrolledCount,
    recorded_count: records.length,
    present_count: records.filter((r) => r.status === 'present').length,
    late_count: records.filter((r) => r.status === 'late').length,
    absent_count: records.filter((r) => r.status === 'absent').length,
    excused_count: records.filter((r) => r.status === 'excused').length,
  };
}

// Sessions CRUD & lifecycle
router.get('/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const courseId = typeof req.query.course_id === 'string' ? req.query.course_id : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;

  let sessions = store.db.attendance_sessions.filter((s) => s.institution_id === instId);
  if (courseId) sessions = sessions.filter((s) => s.course_id === courseId);
  if (status) sessions = sessions.filter((s) => s.status === status);

  if (req.auth!.role === 'student') {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    const enrolledIds = new Set(
      student
        ? store.db.enrollments
            .filter((e) => e.student_id === student.id && e.status === 'active')
            .map((e) => e.course_id)
        : []
    );
    sessions = sessions.filter((s) => enrolledIds.has(s.course_id));
  } else if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    sessions = sessions.filter((s) => {
      const course = store.db.courses.find((c) => c.id === s.course_id);
      return s.lecturer_id === lecturer?.id || course?.lecturer_id === lecturer?.id;
    });
  }

  sessions.sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json({ items: sessions.map(enrichSession), total: sessions.length });
});

router.post(
  '/sessions',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(createSessionSchema, req.body);
      const instId = req.auth!.institutionId;
      const inst = store.db.institutions.find((i) => i.id === instId)!;
      const course = store.db.courses.find((c) => c.id === body.course_id && c.institution_id === instId);
      if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
      const lecturerId = assertCanManageCourse(req, course);

      const classroom = body.classroom_id
        ? store.db.classrooms.find((r) => r.id === body.classroom_id && r.institution_id === instId)
        : null;
      if (body.classroom_id && !classroom) {
        throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'Classroom not found.');
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const session: AttendanceSession = {
        id: newId(),
        institution_id: instId,
        course_id: course.id,
        schedule_id: body.schedule_id ?? null,
        classroom_id: classroom?.id ?? null,
        lecturer_id: lecturerId,
        title: body.title,
        method: body.method,
        status: body.auto_open ? 'open' : 'draft',
        opened_at: body.auto_open ? nowIso : null,
        closed_at: null,
        expires_at: body.auto_open ? new Date(nowMs + body.duration_minutes * 60_000).toISOString() : null,
        qr_secret: newQrSecret(),
        qr_rotation_seconds: body.qr_rotation_seconds ?? inst.qr_ttl_seconds,
        location_required: body.location_required ?? inst.location_check_enabled,
        center_lat: body.center_lat ?? classroom?.latitude ?? null,
        center_lng: body.center_lng ?? classroom?.longitude ?? null,
        geofence_radius_meters: body.geofence_radius_meters ?? classroom?.geofence_radius_meters ?? 100,
        created_at: nowIso,
      };
      store.db.attendance_sessions.push(session);

      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: body.auto_open ? 'session.create_and_open' : 'session.create',
        entity_type: 'attendance_session',
        entity_id: session.id,
        after_json: { course_id: course.id, title: session.title, status: session.status },
        ip_address: getClientIp(req),
      });

      if (body.auto_open) {
        const enrolled = store.db.enrollments.filter(
          (e) => e.course_id === course.id && e.status === 'active'
        );
        for (const enr of enrolled) {
          const st = store.db.students.find((s) => s.id === enr.student_id);
          if (st) {
            store.pushNotification({
              institution_id: instId,
              user_id: st.user_id,
              type: 'session_opened',
              title: `${course.code} check-in is open`,
              message: `Attendance session "${session.title}" is now open for check-in.`,
              metadata_json: { session_id: session.id, course_id: course.id },
            });
          }
        }
      }

      store.save();
      res.status(201).json(enrichSession(session));
    } catch (err) {
      next(err);
    }
  }
);

router.get('/sessions/:id', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const instId = req.auth!.institutionId;
    const session = store.db.attendance_sessions.find(
      (s) => s.id === req.params.id && s.institution_id === instId
    );
    if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
    if (req.auth!.role === 'student') {
      const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
      const enrolled = student && store.db.enrollments.some(
        (e) => e.course_id === session.course_id && e.student_id === student.id && e.status === 'active'
      );
      if (!enrolled) {
        throw new ApiError(403, 'FORBIDDEN', 'You are not enrolled in this course.');
      }
    } else if (req.auth!.role === 'lecturer') {
      assertCanManageSession(req, session);
    }
    res.json(enrichSession(session));
  } catch (err) {
    next(err);
  }
});

router.post(
  '/sessions/:id/open',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(openSessionSchema, req.body ?? {});
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      const nowMs = Date.now();
      const beforeStatus = session.status;
      session.status = 'open';
      session.opened_at = new Date(nowMs).toISOString();
      session.closed_at = null;
      session.expires_at = new Date(nowMs + body.duration_minutes * 60_000).toISOString();
      if (body.rotate_secret) {
        session.qr_secret = newQrSecret();
      }

      const course = store.db.courses.find((c) => c.id === session.course_id);
      const enrolled = store.db.enrollments.filter(
        (e) => e.course_id === session.course_id && e.status === 'active'
      );
      for (const enr of enrolled) {
        const st = store.db.students.find((s) => s.id === enr.student_id);
        if (st) {
          store.pushNotification({
            institution_id: instId,
            user_id: st.user_id,
            type: 'session_opened',
            title: `${course?.code ?? 'Course'} check-in is open`,
            message: `Attendance session "${session.title}" is now open for check-in.`,
            metadata_json: { session_id: session.id, course_id: session.course_id },
          });
        }
      }

      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'session.open',
        entity_type: 'attendance_session',
        entity_id: session.id,
        before_json: { status: beforeStatus },
        after_json: { status: 'open', expires_at: session.expires_at },
        ip_address: getClientIp(req),
      });
      store.save();
      store.emitSessionEvent(session.id, { type: 'session_opened', payload: { status: 'open' } });
      res.json(enrichSession(session));
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/sessions/:id/close',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(closeSessionSchema, req.body ?? {});
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      const now = nowUtcIso();
      session.status = 'closed';
      session.closed_at = now;

      let absentMarkedCount = 0;
      if (body.mark_unmarked_absent) {
        const enrolled = store.db.enrollments.filter(
          (e) => e.course_id === session.course_id && e.status === 'active'
        );
        for (const enr of enrolled) {
          const exists = store.db.attendance_records.some(
            (r) => r.attendance_session_id === session.id && r.student_id === enr.student_id
          );
          if (!exists) {
            store.db.attendance_records.push({
              id: newId(),
              institution_id: instId,
              attendance_session_id: session.id,
              course_id: session.course_id,
              student_id: enr.student_id,
              status: 'absent',
              method: 'manual',
              checked_in_at: now,
              client_idempotency_key: null,
              distance_meters: null,
              location_verified: null,
              recorded_by_user_id: req.auth!.user.id,
              correction_reason: 'Automatically marked absent when session closed',
              updated_at: now,
            });
            absentMarkedCount += 1;
          }
        }
      }

      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'session.close',
        entity_type: 'attendance_session',
        entity_id: session.id,
        after_json: { status: 'closed', auto_absent_marked: absentMarkedCount },
        ip_address: getClientIp(req),
      });
      store.save();
      store.emitSessionEvent(session.id, { type: 'session_closed', payload: { status: 'closed', absentMarkedCount } });
      res.json({ ...enrichSession(session), auto_absent_marked: absentMarkedCount });
    } catch (err) {
      next(err);
    }
  }
);

// Dynamic rotating QR token endpoint (authorized lecturer or admin only)
router.get(
  '/sessions/:id/qr',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      if (session.status !== 'open') {
        throw new ApiError(409, 'SESSION_NOT_OPEN', 'Session must be open to issue dynamic QR tokens.');
      }
      if (session.expires_at && new Date(session.expires_at).getTime() <= Date.now()) {
        throw new ApiError(410, 'SESSION_EXPIRED', 'Attendance session window has expired.');
      }

      const tokenData = generateQrToken(session);
      const qr_svg = await QRCode.toString(tokenData.qr_token, {
        type: 'svg',
        margin: 1,
        width: 240,
        color: { dark: '#0F2942', light: '#FFFFFF' },
      });
      const qr_data_url = await QRCode.toDataURL(tokenData.qr_token, {
        margin: 2,
        width: 280,
        color: { dark: '#0F2942', light: '#FFFFFF' },
      });

      res.json({
        ...tokenData,
        qr_svg,
        qr_data_url,
        contains_student_data: false,
      });
    } catch (err) {
      next(err);
    }
  }
);

// View attendance records for a session (lecturer/admin only)
router.get(
  '/sessions/:id/records',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      const records = store.db.attendance_records
        .filter((r) => r.attendance_session_id === session.id)
        .sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))
        .map(enrichRecord);

      res.json({
        session: enrichSession(session),
        items: records,
        total: records.length,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Server-Sent Events live stream (Bearer header authenticated — no token in query string)
router.get(
  '/sessions/:id/live',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      res.write(`data: ${JSON.stringify({ type: 'connected', session_id: session.id, timestamp: nowUtcIso() })}\n\n`);

      const onEvent = (evt: unknown) => {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      };
      const eventName = `session:${session.id}`;
      store.events.on(eventName, onEvent);

      const keepAlive = setInterval(() => {
        res.write(': keepalive\n\n');
      }, 20_000);

      req.on('close', () => {
        clearInterval(keepAlive);
        store.events.off(eventName, onEvent);
      });
    } catch (err) {
      next(err);
    }
  }
);

// Manual mark / justified override for a session
router.post(
  '/sessions/:id/manual',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(manualMarkSchema, req.body);
      const instId = req.auth!.institutionId;
      const session = store.db.attendance_sessions.find(
        (s) => s.id === req.params.id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      assertCanManageSession(req, session);

      const student = store.db.students.find((s) => s.id === body.student_id && s.institution_id === instId);
      if (!student) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');

      const enrolled = store.db.enrollments.some(
        (e) => e.course_id === session.course_id && e.student_id === student.id && e.status === 'active'
      );
      if (!enrolled) {
        throw new ApiError(403, 'NOT_ENROLLED', 'Student is not enrolled in this course.');
      }

      const existing = store.db.attendance_records.find(
        (r) => r.attendance_session_id === session.id && r.student_id === student.id
      );

      const now = nowUtcIso();
      if (existing) {
        if (!body.reason || body.reason.trim().length < 3) {
          throw new ApiError(
            400,
            'REASON_REQUIRED',
            'A justification reason is required when modifying an existing attendance record.'
          );
        }
        const before = { status: existing.status, correction_reason: existing.correction_reason };
        existing.status = body.status;
        existing.correction_reason = body.reason.trim();
        existing.recorded_by_user_id = req.auth!.user.id;
        existing.updated_at = now;

        store.appendAudit({
          institution_id: instId,
          actor_user_id: req.auth!.user.id,
          actor_role: req.auth!.role,
          action: 'attendance.manual_override',
          entity_type: 'attendance_record',
          entity_id: existing.id,
          reason: body.reason.trim(),
          before_json: before,
          after_json: { status: existing.status, correction_reason: existing.correction_reason },
          ip_address: getClientIp(req),
        });
        store.pushNotification({
          institution_id: instId,
          user_id: student.user_id,
          type: 'attendance_updated',
          title: 'Attendance record updated',
          message: `Your attendance for "${session.title}" was updated to ${existing.status}. Reason: ${existing.correction_reason}`,
          metadata_json: { session_id: session.id, record_id: existing.id, status: existing.status },
        });
        store.save();
        store.emitSessionEvent(session.id, { type: 'record_updated', payload: enrichRecord(existing) });
        res.json({ record: enrichRecord(existing), updated: true });
        return;
      }

      const record: AttendanceRecord = {
        id: newId(),
        institution_id: instId,
        attendance_session_id: session.id,
        course_id: session.course_id,
        student_id: student.id,
        status: body.status,
        method: 'manual',
        checked_in_at: now,
        client_idempotency_key: body.client_idempotency_key ?? null,
        distance_meters: null,
        location_verified: null,
        recorded_by_user_id: req.auth!.user.id,
        correction_reason: body.reason?.trim() ?? null,
        updated_at: now,
      };
      store.db.attendance_records.push(record);
      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'attendance.manual_mark',
        entity_type: 'attendance_record',
        entity_id: record.id,
        reason: record.correction_reason,
        after_json: { session_id: session.id, student_id: student.id, status: record.status },
        ip_address: getClientIp(req),
      });
      store.pushNotification({
        institution_id: instId,
        user_id: student.user_id,
        type: 'attendance_recorded',
        title: `Marked ${record.status}`,
        message: `Your attendance for "${session.title}" was manually recorded as ${record.status}.`,
        metadata_json: { session_id: session.id, record_id: record.id, status: record.status },
      });
      store.save();
      store.emitSessionEvent(session.id, { type: 'record_created', payload: enrichRecord(record) });
      res.status(201).json({ record: enrichRecord(record), updated: false });
    } catch (err) {
      next(err);
    }
  }
);

// Helper used by both /attendance/check-in and /attendance/sync
function processQrCheckIn(params: {
  req: AuthenticatedRequest;
  qr_token: string;
  idempotency_key: string | null;
  latitude?: number;
  longitude?: number;
  method: 'qr' | 'offline_sync';
}): { statusCode: number; body: Record<string, unknown> } {
  const { req, qr_token, idempotency_key, latitude, longitude, method } = params;
  const instId = req.auth!.institutionId;

  // Idempotency replay check first — guarantees network retries never create duplicates
  if (idempotency_key) {
    const replay = store.db.attendance_records.find(
      (r) => r.institution_id === instId && r.client_idempotency_key === idempotency_key
    );
    if (replay) {
      return {
        statusCode: 200,
        body: {
          idempotent_replay: true,
          message: 'Attendance check-in was already recorded for this request key.',
          record: enrichRecord(replay),
        },
      };
    }
  }

  // Only student accounts can check in using their own authenticated identity
  const student = store.db.students.find(
    (s) => s.user_id === req.auth!.user.id && s.institution_id === instId
  );
  if (!student) {
    throw new ApiError(403, 'STUDENT_PROFILE_REQUIRED', 'Only authenticated students can submit QR check-ins.');
  }

  const sessionId = parseQrTokenSessionId(qr_token);
  if (!sessionId) {
    throw new ApiError(400, 'INVALID_QR_TOKEN', 'Malformed QR token.');
  }

  const session = store.db.attendance_sessions.find(
    (s) => s.id === sessionId && s.institution_id === instId
  );
  if (!session) {
    throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session referenced by QR code was not found.');
  }

  if (session.status !== 'open') {
    throw new ApiError(410, 'SESSION_CLOSED', 'This attendance session is closed and no longer accepts check-ins.');
  }

  if (session.expires_at && new Date(session.expires_at).getTime() <= Date.now()) {
    throw new ApiError(410, 'SESSION_EXPIRED', 'This attendance session has expired.');
  }

  const qrCheck = verifyQrTokenForSession(qr_token, session);
  if (!qrCheck.valid) {
    throw new ApiError(400, 'INVALID_QR_TOKEN', qrCheck.reason || 'QR token validation failed.');
  }

  // Enrollment verification (Blueprint Testing Checklist item #1)
  const enrolled = store.db.enrollments.some(
    (e) =>
      e.institution_id === instId &&
      e.course_id === session.course_id &&
      e.student_id === student.id &&
      e.status === 'active'
  );
  if (!enrolled) {
    throw new ApiError(403, 'NOT_ENROLLED', 'You are not enrolled in this course and cannot check in.');
  }

  // Unique constraint enforcement (attendance_session_id, student_id)
  const duplicate = store.db.attendance_records.find(
    (r) => r.attendance_session_id === session.id && r.student_id === student.id
  );
  if (duplicate) {
    throw new ApiError(
      409,
      'DUPLICATE_ATTENDANCE',
      'Attendance has already been recorded for this session.'
    );
  }

  // Optional transparent location verification
  let distance_meters: number | null = null;
  let location_verified: boolean | null = null;
  if (session.location_required && session.center_lat !== null && session.center_lng !== null) {
    if (latitude === undefined || longitude === undefined) {
      throw new ApiError(
        400,
        'LOCATION_REQUIRED',
        'Location verification is enabled for this session. Please provide device coordinates.'
      );
    }
    distance_meters = haversineDistanceMeters(session.center_lat, session.center_lng, latitude, longitude);
    const radius = session.geofence_radius_meters ?? 100;
    location_verified = distance_meters <= radius;
    if (!location_verified) {
      throw new ApiError(
        403,
        'OUTSIDE_GEOFENCE',
        `Device location (${distance_meters}m) is outside the approved classroom radius (${radius}m).`
      );
    }
  } else if (latitude !== undefined && longitude !== undefined && session.center_lat !== null && session.center_lng !== null) {
    distance_meters = haversineDistanceMeters(session.center_lat, session.center_lng, latitude, longitude);
    location_verified = distance_meters <= (session.geofence_radius_meters ?? 100);
  }

  // Server decides timestamp and status (late if > 15 min after opened_at)
  const now = nowUtcIso();
  let status: 'present' | 'late' = 'present';
  if (session.opened_at) {
    const minutesSinceOpen = (Date.now() - new Date(session.opened_at).getTime()) / 60_000;
    if (minutesSinceOpen > 15) {
      status = 'late';
    }
  }

  const record: AttendanceRecord = {
    id: newId(),
    institution_id: instId,
    attendance_session_id: session.id,
    course_id: session.course_id,
    student_id: student.id,
    status,
    method,
    checked_in_at: now,
    client_idempotency_key: idempotency_key,
    distance_meters,
    location_verified,
    recorded_by_user_id: req.auth!.user.id,
    correction_reason: null,
    updated_at: now,
  };
  store.db.attendance_records.push(record);

  const course = store.db.courses.find((c) => c.id === session.course_id);
  store.pushNotification({
    institution_id: instId,
    user_id: req.auth!.user.id,
    type: 'checkin_confirmed',
    title: `Checked in: ${course?.code ?? 'Course'}`,
    message: `Your attendance for "${session.title}" was confirmed as ${status.toUpperCase()} at ${now}.`,
    metadata_json: { session_id: session.id, record_id: record.id, status },
  });

  store.appendAudit({
    institution_id: instId,
    actor_user_id: req.auth!.user.id,
    actor_role: req.auth!.role,
    action: 'attendance.qr_checkin',
    entity_type: 'attendance_record',
    entity_id: record.id,
    after_json: { session_id: session.id, student_id: student.id, status, method },
    ip_address: getClientIp(req),
  });

  store.save();
  store.emitSessionEvent(session.id, { type: 'record_created', payload: enrichRecord(record) });

  return {
    statusCode: 201,
    body: {
      idempotent_replay: false,
      message: `Check-in confirmed as ${status}.`,
      record: enrichRecord(record),
    },
  };
}

// Student QR check-in endpoint
router.post('/attendance/check-in', requireAuth, requireRoles('student'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(qrCheckInSchema, req.body);
    const headerKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '';
    const idempotency_key = body.client_idempotency_key || headerKey || null;

    const result = processQrCheckIn({
      req,
      qr_token: body.qr_token,
      idempotency_key,
      latitude: body.latitude,
      longitude: body.longitude,
      method: 'qr',
    });
    res.status(result.statusCode).json(result.body);
  } catch (err) {
    next(err);
  }
});

// Offline queue sync batch endpoint
router.post('/attendance/sync', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(syncBatchSchema, req.body);
    const results: Array<Record<string, unknown>> = [];

    for (const item of body.items) {
      try {
        if (item.type === 'qr_check_in') {
          if (!item.qr_token) {
            throw new ApiError(400, 'MISSING_QR_TOKEN', 'qr_token is required for qr_check_in sync items.');
          }
          const out = processQrCheckIn({
            req,
            qr_token: item.qr_token,
            idempotency_key: item.client_idempotency_key,
            latitude: item.latitude,
            longitude: item.longitude,
            method: 'offline_sync',
          });
          results.push({
            client_idempotency_key: item.client_idempotency_key,
            outcome: out.body.idempotent_replay ? 'duplicate_safe' : 'accepted',
            ...out.body,
          });
        } else {
          if (req.auth!.role !== 'lecturer' && req.auth!.role !== 'administrator') {
            throw new ApiError(403, 'FORBIDDEN', 'Only lecturers or admins can sync manual attendance marks.');
          }
          if (!item.session_id || !item.student_id || !item.status) {
            throw new ApiError(400, 'INVALID_SYNC_ITEM', 'session_id, student_id, and status are required.');
          }
          const replay = store.db.attendance_records.find(
            (r) =>
              r.institution_id === req.auth!.institutionId &&
              r.client_idempotency_key === item.client_idempotency_key
          );
          if (replay) {
            results.push({
              client_idempotency_key: item.client_idempotency_key,
              outcome: 'duplicate_safe',
              record: enrichRecord(replay),
            });
            continue;
          }
          const session = store.db.attendance_sessions.find(
            (s) => s.id === item.session_id && s.institution_id === req.auth!.institutionId
          );
          if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Session not found.');
          assertCanManageSession(req, session);

          const existing = store.db.attendance_records.find(
            (r) => r.attendance_session_id === session.id && r.student_id === item.student_id
          );
          if (existing) {
            results.push({
              client_idempotency_key: item.client_idempotency_key,
              outcome: 'duplicate_safe',
              record: enrichRecord(existing),
            });
            continue;
          }
          const now = nowUtcIso();
          const record: AttendanceRecord = {
            id: newId(),
            institution_id: req.auth!.institutionId,
            attendance_session_id: session.id,
            course_id: session.course_id,
            student_id: item.student_id,
            status: item.status,
            method: 'offline_sync',
            checked_in_at: now,
            client_idempotency_key: item.client_idempotency_key,
            distance_meters: null,
            location_verified: null,
            recorded_by_user_id: req.auth!.user.id,
            correction_reason: item.reason ?? 'Synced from offline queue',
            updated_at: now,
          };
          store.db.attendance_records.push(record);
          store.save();
          results.push({
            client_idempotency_key: item.client_idempotency_key,
            outcome: 'accepted',
            record: enrichRecord(record),
          });
        }
      } catch (itemErr) {
        const errObj = itemErr instanceof ApiError
          ? { code: itemErr.code, message: itemErr.message }
          : { code: 'SYNC_ITEM_ERROR', message: 'Could not sync item.' };
        results.push({
          client_idempotency_key: item.client_idempotency_key,
          outcome: 'rejected',
          error: errObj,
        });
      }
    }

    res.json({
      processed: results.length,
      accepted: results.filter((r) => r.outcome === 'accepted').length,
      duplicate_safe: results.filter((r) => r.outcome === 'duplicate_safe').length,
      rejected: results.filter((r) => r.outcome === 'rejected').length,
      results,
    });
  } catch (err) {
    next(err);
  }
});

// Auditable attendance correction
router.patch(
  '/attendance/records/:id',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(updateRecordSchema, req.body);
      const instId = req.auth!.institutionId;
      const record = store.db.attendance_records.find(
        (r) => r.id === req.params.id && r.institution_id === instId
      );
      if (!record) throw new ApiError(404, 'RECORD_NOT_FOUND', 'Attendance record not found.');
      const session = store.db.attendance_sessions.find((s) => s.id === record.attendance_session_id);
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Associated session not found.');
      assertCanManageSession(req, session);

      const before = { status: record.status, correction_reason: record.correction_reason };
      record.status = body.status;
      record.correction_reason = body.reason;
      record.recorded_by_user_id = req.auth!.user.id;
      record.updated_at = nowUtcIso();

      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'attendance.correction',
        entity_type: 'attendance_record',
        entity_id: record.id,
        reason: body.reason,
        before_json: before,
        after_json: { status: record.status, correction_reason: record.correction_reason },
        ip_address: getClientIp(req),
      });

      const student = store.db.students.find((s) => s.id === record.student_id);
      if (student) {
        store.pushNotification({
          institution_id: instId,
          user_id: student.user_id,
          type: 'attendance_corrected',
          title: 'Attendance corrected',
          message: `Your record for "${session.title}" was corrected to ${record.status}. Reason: ${record.correction_reason}`,
          metadata_json: { record_id: record.id, session_id: session.id },
        });
      }
      store.save();
      store.emitSessionEvent(session.id, { type: 'record_updated', payload: enrichRecord(record) });
      res.json({ record: enrichRecord(record) });
    } catch (err) {
      next(err);
    }
  }
);

function buildStudentAttendancePayload(studentId: string, institutionId: string) {
  const inst = store.db.institutions.find((i) => i.id === institutionId)!;
  const student = store.db.students.find((s) => s.id === studentId && s.institution_id === institutionId);
  if (!student) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
  const user = store.db.users.find((u) => u.id === student.user_id);

  const enrolledCourseIds = store.db.enrollments
    .filter((e) => e.student_id === student.id && e.status === 'active')
    .map((e) => e.course_id);

  const courseSummaries = enrolledCourseIds.map((courseId) => {
    const course = store.db.courses.find((c) => c.id === courseId)!;
    const sessions = store.db.attendance_sessions.filter((s) => s.course_id === courseId);
    const records = store.db.attendance_records.filter(
      (r) => r.course_id === courseId && r.student_id === student.id
    );
    return {
      course_id: course.id,
      course_code: course.code,
      course_title: course.title,
      ...calculateAttendanceSummary({ records, sessions, institution: inst, course }),
    };
  });

  const allRecords = store.db.attendance_records
    .filter((r) => r.student_id === student.id && r.institution_id === institutionId)
    .sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))
    .map(enrichRecord);

  const allSessions = store.db.attendance_sessions.filter((s) => enrolledCourseIds.includes(s.course_id));
  const overall = calculateAttendanceSummary({
    records: store.db.attendance_records.filter((r) => r.student_id === student.id),
    sessions: allSessions,
    institution: inst,
  });

  return {
    student: {
      id: student.id,
      student_number: student.student_number,
      full_name: user?.full_name ?? 'Unknown',
      program: student.program,
      year_level: student.year_level,
    },
    overall,
    by_course: courseSummaries,
    records: allRecords,
  };
}

// Student's own attendance history & summary
router.get('/attendance/me', requireAuth, requireRoles('student'), (req: AuthenticatedRequest, res, next) => {
  try {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    if (!student) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student profile not found.');
    res.json(buildStudentAttendancePayload(student.id, req.auth!.institutionId));
  } catch (err) {
    next(err);
  }
});

// Strict ownership check — student CANNOT view another student's private records (Testing Checklist #4)
router.get('/attendance/students/:studentId', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const instId = req.auth!.institutionId;
    const targetStudentId = req.params.studentId;

    if (req.auth!.role === 'student') {
      const ownStudent = store.db.students.find((s) => s.user_id === req.auth!.user.id);
      if (!ownStudent || ownStudent.id !== targetStudentId) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only access your own private attendance records.');
      }
    } else if (req.auth!.role === 'lecturer') {
      const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
      const assignedCourseIds = new Set(
        store.db.courses.filter((c) => c.lecturer_id === lecturer?.id).map((c) => c.id)
      );
      const sharesCourse = store.db.enrollments.some(
        (e) => e.student_id === targetStudentId && assignedCourseIds.has(e.course_id)
      );
      if (!sharesCourse) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only view attendance for students enrolled in your assigned courses.');
      }
    } else if (req.auth!.role !== 'administrator') {
      throw new ApiError(403, 'FORBIDDEN', 'You are not authorized to view student attendance records.');
    }

    res.json(buildStudentAttendancePayload(targetStudentId, instId));
  } catch (err) {
    next(err);
  }
});

// Correction Requests workflow
router.get('/correction-requests', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  let items = store.db.correction_requests.filter((c) => c.institution_id === instId);

  if (req.auth!.role === 'student') {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    items = student ? items.filter((c) => c.student_id === student.id) : [];
  } else if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    items = items.filter((c) => {
      const session = store.db.attendance_sessions.find((s) => s.id === c.attendance_session_id);
      const course = session ? store.db.courses.find((cr) => cr.id === session.course_id) : null;
      return session?.lecturer_id === lecturer?.id || course?.lecturer_id === lecturer?.id;
    });
  } else if (req.auth!.role !== 'administrator') {
    items = [];
  }

  const enriched = items
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((c) => {
      const student = store.db.students.find((s) => s.id === c.student_id);
      const stUser = student ? store.db.users.find((u) => u.id === student.user_id) : null;
      const session = store.db.attendance_sessions.find((s) => s.id === c.attendance_session_id);
      const course = session ? store.db.courses.find((cr) => cr.id === session.course_id) : null;
      return {
        ...c,
        student_name: stUser?.full_name ?? 'Unknown',
        student_number: student?.student_number ?? null,
        session_title: session?.title ?? null,
        course_code: course?.code ?? null,
      };
    });

  res.json({ items: enriched, total: enriched.length });
});

router.post(
  '/correction-requests',
  requireAuth,
  requireRoles('student'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(createCorrectionSchema, req.body);
      const instId = req.auth!.institutionId;
      const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
      if (!student) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student profile not found.');

      const session = store.db.attendance_sessions.find(
        (s) => s.id === body.attendance_session_id && s.institution_id === instId
      );
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');

      const enrolled = store.db.enrollments.some(
        (e) => e.course_id === session.course_id && e.student_id === student.id && e.status === 'active'
      );
      if (!enrolled) {
        throw new ApiError(403, 'NOT_ENROLLED', 'You are not enrolled in this course.');
      }

      const existingRecord = store.db.attendance_records.find(
        (r) => r.attendance_session_id === session.id && r.student_id === student.id
      );

      const correction = {
        id: newId(),
        institution_id: instId,
        attendance_record_id: existingRecord?.id ?? null,
        attendance_session_id: session.id,
        student_id: student.id,
        requested_status: body.requested_status,
        reason: body.reason,
        status: 'pending' as const,
        reviewed_by_user_id: null,
        review_note: null,
        created_at: nowUtcIso(),
        reviewed_at: null,
      };
      store.db.correction_requests.push(correction);
      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'correction_request.create',
        entity_type: 'correction_request',
        entity_id: correction.id,
        reason: body.reason,
        after_json: { session_id: session.id, requested_status: body.requested_status },
        ip_address: getClientIp(req),
      });
      store.save();
      res.status(201).json(correction);
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/correction-requests/:id',
  requireAuth,
  requireRoles('lecturer', 'administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(reviewCorrectionSchema, req.body);
      const instId = req.auth!.institutionId;
      const correction = store.db.correction_requests.find(
        (c) => c.id === req.params.id && c.institution_id === instId
      );
      if (!correction) throw new ApiError(404, 'CORRECTION_NOT_FOUND', 'Correction request not found.');
      if (correction.status !== 'pending') {
        throw new ApiError(409, 'ALREADY_REVIEWED', 'This correction request has already been reviewed.');
      }

      const session = store.db.attendance_sessions.find((s) => s.id === correction.attendance_session_id);
      if (!session) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Associated session not found.');
      assertCanManageSession(req, session);

      const now = nowUtcIso();
      correction.status = body.status;
      correction.review_note = body.review_note;
      correction.reviewed_by_user_id = req.auth!.user.id;
      correction.reviewed_at = now;

      let updatedRecord: AttendanceRecord | null = null;
      if (body.status === 'approved') {
        const existing = store.db.attendance_records.find(
          (r) => r.attendance_session_id === session.id && r.student_id === correction.student_id
        );
        if (existing) {
          const before = { status: existing.status, correction_reason: existing.correction_reason };
          existing.status = correction.requested_status;
          existing.correction_reason = `Approved correction: ${body.review_note}`;
          existing.recorded_by_user_id = req.auth!.user.id;
          existing.updated_at = now;
          updatedRecord = existing;
          store.appendAudit({
            institution_id: instId,
            actor_user_id: req.auth!.user.id,
            actor_role: req.auth!.role,
            action: 'attendance.correction_approved',
            entity_type: 'attendance_record',
            entity_id: existing.id,
            reason: body.review_note,
            before_json: before,
            after_json: { status: existing.status },
            ip_address: getClientIp(req),
          });
        } else {
          const rec: AttendanceRecord = {
            id: newId(),
            institution_id: instId,
            attendance_session_id: session.id,
            course_id: session.course_id,
            student_id: correction.student_id,
            status: correction.requested_status,
            method: 'manual',
            checked_in_at: now,
            client_idempotency_key: null,
            distance_meters: null,
            location_verified: null,
            recorded_by_user_id: req.auth!.user.id,
            correction_reason: `Approved correction: ${body.review_note}`,
            updated_at: now,
          };
          store.db.attendance_records.push(rec);
          correction.attendance_record_id = rec.id;
          updatedRecord = rec;
          store.appendAudit({
            institution_id: instId,
            actor_user_id: req.auth!.user.id,
            actor_role: req.auth!.role,
            action: 'attendance.correction_approved_created',
            entity_type: 'attendance_record',
            entity_id: rec.id,
            reason: body.review_note,
            after_json: { status: rec.status },
            ip_address: getClientIp(req),
          });
        }
      } else {
        store.appendAudit({
          institution_id: instId,
          actor_user_id: req.auth!.user.id,
          actor_role: req.auth!.role,
          action: 'correction_request.rejected',
          entity_type: 'correction_request',
          entity_id: correction.id,
          reason: body.review_note,
          ip_address: getClientIp(req),
        });
      }

      const student = store.db.students.find((s) => s.id === correction.student_id);
      if (student) {
        store.pushNotification({
          institution_id: instId,
          user_id: student.user_id,
          type: 'correction_reviewed',
          title: `Correction request ${body.status}`,
          message: `Your correction request for "${session.title}" was ${body.status}. Note: ${body.review_note}`,
          metadata_json: { correction_id: correction.id, status: body.status },
        });
      }
      store.save();
      res.json({ correction, updated_record: updatedRecord ? enrichRecord(updatedRecord) : null });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
