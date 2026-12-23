import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, newId, nowUtcIso, sanitizeUser } from '../security.ts';
import { getClientIp, parseBody, requireAuth, requireRoles, type AuthenticatedRequest } from '../middleware.ts';
import { ApiError, store } from '../store.ts';
import { ROLE_DEFINITIONS, type UserRecord } from '../types.ts';

const router = Router();

const institutionCreateSchema = z.object({
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().min(2).max(40),
  domain: z.string().trim().max(120).nullable().optional(),
  timezone: z.string().trim().min(2).max(64).default('UTC'),
  default_language: z.string().trim().min(2).max(16).default('en'),
  supported_languages: z.array(z.string().trim().min(2).max(16)).min(1).default(['en']),
  date_format: z.string().trim().min(4).max(32).default('YYYY-MM-DD'),
  academic_calendar: z.string().trim().min(2).max(80).default('semester'),
  attendance_threshold_pct: z.number().min(0).max(100).default(75),
  late_weight: z.number().min(0).max(1).default(0.5),
  qr_ttl_seconds: z.number().int().min(10).max(300).default(30),
  location_check_enabled: z.boolean().default(false),
});

const institutionUpdateSchema = institutionCreateSchema.partial();

const facultySchema = z.object({
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().min(1).max(40),
  dean_user_id: z.string().uuid().nullable().optional(),
});

const departmentSchema = z.object({
  faculty_id: z.string().uuid(),
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().min(1).max(40),
  head_user_id: z.string().uuid().nullable().optional(),
});

const classroomSchema = z.object({
  building: z.string().trim().min(1).max(120),
  room_code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  capacity: z.number().int().min(1).max(5000).default(40),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  geofence_radius_meters: z.number().int().min(10).max(5000).default(100),
});

const scheduleSchema = z.object({
  course_id: z.string().uuid(),
  classroom_id: z.string().uuid(),
  lecturer_id: z.string().uuid().nullable().optional(),
  day_of_week: z.number().int().min(0).max(6),
  start_time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  end_time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
  effective_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
});

const courseSchema = z.object({
  department_id: z.string().uuid(),
  lecturer_id: z.string().uuid().nullable().optional(),
  code: z.string().trim().min(2).max(40),
  title: z.string().trim().min(2).max(180),
  credits: z.number().int().min(1).max(20).default(3),
  academic_year: z.string().trim().min(4).max(20).default('2026/2027'),
  semester: z.string().trim().min(1).max(32).default('Semester 1'),
  min_attendance_pct: z.number().min(0).max(100).default(75),
});

const enrollmentSchema = z.object({
  course_id: z.string().uuid(),
  student_id: z.string().uuid(),
  status: z.enum(['active', 'dropped', 'completed']).default('active'),
});

const adminCreateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  role: z.enum(['student', 'lecturer', 'administrator', 'hr_manager']),
  department_id: z.string().uuid().optional(),
  student_number: z.string().trim().min(2).max(64).optional(),
  program: z.string().trim().min(2).max(120).optional(),
  year_level: z.number().int().min(1).max(8).optional(),
  staff_number: z.string().trim().min(2).max(64).optional(),
  title: z.string().trim().min(2).max(64).optional(),
  employee_number: z.string().trim().min(2).max(64).optional(),
  job_title: z.string().trim().min(2).max(120).optional(),
  shift_name: z.string().trim().min(2).max(80).optional(),
  shift_start: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  shift_end: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});

const adminUpdateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(160).optional(),
  status: z.enum(['active', 'suspended', 'archived']).optional(),
  language: z.string().trim().min(2).max(16).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
});

// Public roles reference
router.get('/roles', (_req, res) => {
  res.json({ items: ROLE_DEFINITIONS });
});

// Institutions
router.get('/institutions/current', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const inst = store.db.institutions.find((i) => i.id === req.auth!.institutionId);
    if (!inst) throw new ApiError(404, 'INSTITUTION_NOT_FOUND', 'Institution not found.');
    res.json(inst);
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/institutions/current',
  requireAuth,
  requireRoles('administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(institutionUpdateSchema, req.body);
      const inst = store.db.institutions.find((i) => i.id === req.auth!.institutionId);
      if (!inst) throw new ApiError(404, 'INSTITUTION_NOT_FOUND', 'Institution not found.');
      const before = { ...inst };
      if (body.code) {
        const upper = body.code.toUpperCase();
        if (store.db.institutions.some((i) => i.id !== inst.id && i.code.toUpperCase() === upper)) {
          throw new ApiError(409, 'INSTITUTION_CODE_EXISTS', 'Institution code is already in use.');
        }
        inst.code = upper;
      }
      Object.assign(inst, {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.domain !== undefined ? { domain: body.domain } : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
        ...(body.default_language !== undefined ? { default_language: body.default_language } : {}),
        ...(body.supported_languages !== undefined ? { supported_languages: body.supported_languages } : {}),
        ...(body.date_format !== undefined ? { date_format: body.date_format } : {}),
        ...(body.academic_calendar !== undefined ? { academic_calendar: body.academic_calendar } : {}),
        ...(body.attendance_threshold_pct !== undefined ? { attendance_threshold_pct: body.attendance_threshold_pct } : {}),
        ...(body.late_weight !== undefined ? { late_weight: body.late_weight } : {}),
        ...(body.qr_ttl_seconds !== undefined ? { qr_ttl_seconds: body.qr_ttl_seconds } : {}),
        ...(body.location_check_enabled !== undefined ? { location_check_enabled: body.location_check_enabled } : {}),
        updated_at: nowUtcIso(),
      });

      store.appendAudit({
        institution_id: inst.id,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'institution.update',
        entity_type: 'institution',
        entity_id: inst.id,
        before_json: before,
        after_json: { ...inst },
        ip_address: getClientIp(req),
      });
      store.save();
      res.json(inst);
    } catch (err) {
      next(err);
    }
  }
);

router.get('/institutions', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res) => {
  // Tenant isolation: return only the authenticated admin's institution
  const items = store.db.institutions.filter((i) => i.id === req.auth!.institutionId);
  res.json({ items, total: items.length });
});

router.post('/institutions', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(institutionCreateSchema, req.body);
    const code = body.code.toUpperCase();
    if (store.db.institutions.some((i) => i.code.toUpperCase() === code)) {
      throw new ApiError(409, 'INSTITUTION_CODE_EXISTS', 'Institution code already exists.');
    }
    const now = nowUtcIso();
    const inst = {
      id: newId(),
      name: body.name,
      code,
      domain: body.domain ?? null,
      timezone: body.timezone,
      default_language: body.default_language,
      supported_languages: body.supported_languages,
      date_format: body.date_format,
      academic_calendar: body.academic_calendar,
      attendance_threshold_pct: body.attendance_threshold_pct,
      late_weight: body.late_weight,
      qr_ttl_seconds: body.qr_ttl_seconds,
      location_check_enabled: body.location_check_enabled,
      created_at: now,
      updated_at: now,
    };
    store.db.institutions.push(inst);
    store.appendAudit({
      institution_id: req.auth!.institutionId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'institution.create',
      entity_type: 'institution',
      entity_id: inst.id,
      after_json: { code: inst.code, name: inst.name },
      ip_address: getClientIp(req),
    });
    store.save();
    res.status(201).json(inst);
  } catch (err) {
    next(err);
  }
});

// Faculties
router.get('/faculties', requireAuth, (req: AuthenticatedRequest, res) => {
  const items = store.db.faculties.filter((f) => f.institution_id === req.auth!.institutionId);
  res.json({ items, total: items.length });
});

router.post('/faculties', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(facultySchema, req.body);
    const instId = req.auth!.institutionId;
    const code = body.code.toUpperCase();
    if (store.db.faculties.some((f) => f.institution_id === instId && f.code === code)) {
      throw new ApiError(409, 'FACULTY_CODE_EXISTS', 'Faculty code already exists in this institution.');
    }
    const faculty = {
      id: newId(),
      institution_id: instId,
      name: body.name,
      code,
      dean_user_id: body.dean_user_id ?? null,
      created_at: nowUtcIso(),
    };
    store.db.faculties.push(faculty);
    store.appendAudit({
      institution_id: instId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'faculty.create',
      entity_type: 'faculty',
      entity_id: faculty.id,
      after_json: { name: faculty.name, code: faculty.code },
      ip_address: getClientIp(req),
    });
    store.save();
    res.status(201).json(faculty);
  } catch (err) {
    next(err);
  }
});

// Departments
router.get('/departments', requireAuth, (req: AuthenticatedRequest, res) => {
  const facultyId = typeof req.query.faculty_id === 'string' ? req.query.faculty_id : undefined;
  const items = store.db.departments.filter(
    (d) => d.institution_id === req.auth!.institutionId && (!facultyId || d.faculty_id === facultyId)
  );
  res.json({ items, total: items.length });
});

router.post('/departments', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(departmentSchema, req.body);
    const instId = req.auth!.institutionId;
    const faculty = store.db.faculties.find((f) => f.id === body.faculty_id && f.institution_id === instId);
    if (!faculty) throw new ApiError(404, 'FACULTY_NOT_FOUND', 'Faculty not found.');
    const code = body.code.toUpperCase();
    if (store.db.departments.some((d) => d.institution_id === instId && d.code === code)) {
      throw new ApiError(409, 'DEPARTMENT_CODE_EXISTS', 'Department code already exists.');
    }
    const department = {
      id: newId(),
      institution_id: instId,
      faculty_id: faculty.id,
      name: body.name,
      code,
      head_user_id: body.head_user_id ?? null,
      created_at: nowUtcIso(),
    };
    store.db.departments.push(department);
    store.appendAudit({
      institution_id: instId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'department.create',
      entity_type: 'department',
      entity_id: department.id,
      after_json: { name: department.name, code: department.code },
      ip_address: getClientIp(req),
    });
    store.save();
    res.status(201).json(department);
  } catch (err) {
    next(err);
  }
});

// Classrooms
router.get('/classrooms', requireAuth, (req: AuthenticatedRequest, res) => {
  const items = store.db.classrooms.filter((c) => c.institution_id === req.auth!.institutionId);
  res.json({ items, total: items.length });
});

router.post('/classrooms', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(classroomSchema, req.body);
    const instId = req.auth!.institutionId;
    const roomCode = body.room_code.toUpperCase();
    if (
      store.db.classrooms.some(
        (c) =>
          c.institution_id === instId &&
          c.building.toLowerCase() === body.building.toLowerCase() &&
          c.room_code === roomCode
      )
    ) {
      throw new ApiError(409, 'CLASSROOM_EXISTS', 'Classroom already exists in this building.');
    }
    const classroom = {
      id: newId(),
      institution_id: instId,
      building: body.building,
      room_code: roomCode,
      name: body.name,
      capacity: body.capacity,
      latitude: body.latitude ?? null,
      longitude: body.longitude ?? null,
      geofence_radius_meters: body.geofence_radius_meters,
      created_at: nowUtcIso(),
    };
    store.db.classrooms.push(classroom);
    store.save();
    res.status(201).json(classroom);
  } catch (err) {
    next(err);
  }
});

// Schedules
router.get('/schedules', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const courseIdFilter = typeof req.query.course_id === 'string' ? req.query.course_id : undefined;

  let items = store.db.schedules.filter((s) => s.institution_id === instId);
  if (courseIdFilter) items = items.filter((s) => s.course_id === courseIdFilter);

  if (req.auth!.role === 'student') {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    const enrolledCourseIds = new Set(
      student
        ? store.db.enrollments
            .filter((e) => e.student_id === student.id && e.status === 'active')
            .map((e) => e.course_id)
        : []
    );
    items = items.filter((s) => enrolledCourseIds.has(s.course_id));
  } else if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    items = items.filter((s) => {
      const course = store.db.courses.find((c) => c.id === s.course_id);
      return s.lecturer_id === lecturer?.id || course?.lecturer_id === lecturer?.id;
    });
  }

  const enriched = items.map((s) => {
    const course = store.db.courses.find((c) => c.id === s.course_id);
    const classroom = store.db.classrooms.find((r) => r.id === s.classroom_id);
    return {
      ...s,
      course_code: course?.code ?? null,
      course_title: course?.title ?? null,
      classroom_name: classroom ? `${classroom.building} ${classroom.room_code}` : null,
    };
  });

  res.json({ items: enriched, total: enriched.length });
});

router.post('/schedules', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(scheduleSchema, req.body);
    const instId = req.auth!.institutionId;
    if (body.end_time <= body.start_time) {
      throw new ApiError(400, 'INVALID_TIME_RANGE', 'Schedule end_time must be after start_time.');
    }
    if (body.effective_until < body.effective_from) {
      throw new ApiError(400, 'INVALID_DATE_RANGE', 'effective_until must be on or after effective_from.');
    }
    const course = store.db.courses.find((c) => c.id === body.course_id && c.institution_id === instId);
    if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
    const classroom = store.db.classrooms.find((r) => r.id === body.classroom_id && r.institution_id === instId);
    if (!classroom) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'Classroom not found.');

    const schedule = {
      id: newId(),
      institution_id: instId,
      course_id: course.id,
      classroom_id: classroom.id,
      lecturer_id: body.lecturer_id ?? course.lecturer_id ?? null,
      day_of_week: body.day_of_week,
      start_time: body.start_time,
      end_time: body.end_time,
      effective_from: body.effective_from,
      effective_until: body.effective_until,
      created_at: nowUtcIso(),
    };
    store.db.schedules.push(schedule);
    store.save();
    res.status(201).json(schedule);
  } catch (err) {
    next(err);
  }
});

// Users management (Admin only)
router.get('/users', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;
  const items = store.db.users
    .filter((u) => u.institution_id === instId && (!roleFilter || u.role === roleFilter))
    .map(sanitizeUser);
  res.json({ items, total: items.length });
});

router.post('/users', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(adminCreateUserSchema, req.body);
    const instId = req.auth!.institutionId;
    const email = body.email.toLowerCase();
    if (store.db.users.some((u) => u.institution_id === instId && u.email === email)) {
      throw new ApiError(409, 'EMAIL_EXISTS', 'User email already exists in this institution.');
    }
    const inst = store.db.institutions.find((i) => i.id === instId)!;
    const dept = body.department_id
      ? store.db.departments.find((d) => d.id === body.department_id && d.institution_id === instId)
      : store.db.departments.find((d) => d.institution_id === instId);
    if (body.role !== 'administrator' && !dept) {
      throw new ApiError(400, 'DEPARTMENT_REQUIRED', 'Create or specify a department before adding this user role.');
    }

    const now = nowUtcIso();
    const user: UserRecord = {
      id: newId(),
      institution_id: instId,
      email,
      full_name: body.full_name,
      password_hash: hashPassword(body.password),
      role: body.role,
      status: 'active',
      language: inst.default_language,
      timezone: inst.timezone,
      created_at: now,
      updated_at: now,
    };
    store.db.users.push(user);

    const shortId = user.id.slice(0, 8).toUpperCase();
    let profile: Record<string, unknown> | null = null;
    if (body.role === 'student' && dept) {
      const s = {
        id: newId(),
        institution_id: instId,
        user_id: user.id,
        department_id: dept.id,
        student_number: body.student_number || `STU-${shortId}`,
        program: body.program || 'BSc Computer Science',
        year_level: body.year_level || 1,
        status: 'active' as const,
        created_at: now,
      };
      store.db.students.push(s);
      profile = s;
    } else if (body.role === 'lecturer' && dept) {
      const l = {
        id: newId(),
        institution_id: instId,
        user_id: user.id,
        department_id: dept.id,
        staff_number: body.staff_number || `LEC-${shortId}`,
        title: body.title || 'Lecturer',
        specialization: null,
        created_at: now,
      };
      store.db.lecturers.push(l);
      profile = l;
    } else if (body.role === 'hr_manager' && dept) {
      const e = {
        id: newId(),
        institution_id: instId,
        user_id: user.id,
        department_id: dept.id,
        employee_number: body.employee_number || `EMP-${shortId}`,
        job_title: body.job_title || 'HR Manager',
        shift_name: body.shift_name || 'Day Shift',
        shift_start: body.shift_start || '08:30',
        shift_end: body.shift_end || '17:00',
        created_at: now,
      };
      store.db.employees.push(e);
      profile = e;
    }

    store.appendAudit({
      institution_id: instId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'user.create',
      entity_type: 'user',
      entity_id: user.id,
      after_json: { email: user.email, role: user.role },
      ip_address: getClientIp(req),
    });
    store.save();
    res.status(201).json({ user: sanitizeUser(user), profile });
  } catch (err) {
    next(err);
  }
});

router.patch('/users/:id', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(adminUpdateUserSchema, req.body);
    const instId = req.auth!.institutionId;
    const user = store.db.users.find((u) => u.id === req.params.id && u.institution_id === instId);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
    const before = { full_name: user.full_name, status: user.status };
    if (body.full_name !== undefined) user.full_name = body.full_name;
    if (body.status !== undefined) user.status = body.status;
    if (body.language !== undefined) user.language = body.language;
    if (body.timezone !== undefined) user.timezone = body.timezone;
    user.updated_at = nowUtcIso();

    store.appendAudit({
      institution_id: instId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'user.update',
      entity_type: 'user',
      entity_id: user.id,
      before_json: before,
      after_json: { full_name: user.full_name, status: user.status },
      ip_address: getClientIp(req),
    });
    store.save();
    res.json(sanitizeUser(user));
  } catch (err) {
    next(err);
  }
});

// Students & Lecturers directory
router.get(
  '/students',
  requireAuth,
  requireRoles('administrator', 'lecturer'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    let students = store.db.students.filter((s) => s.institution_id === instId);
    if (req.auth!.role === 'lecturer') {
      const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
      const courseIds = new Set(
        store.db.courses.filter((c) => c.lecturer_id === lecturer?.id).map((c) => c.id)
      );
      const studentIds = new Set(
        store.db.enrollments
          .filter((e) => courseIds.has(e.course_id) && e.status === 'active')
          .map((e) => e.student_id)
      );
      students = students.filter((s) => studentIds.has(s.id));
    }
    const items = students.map((s) => {
      const user = store.db.users.find((u) => u.id === s.user_id);
      const dept = store.db.departments.find((d) => d.id === s.department_id);
      return {
        ...s,
        full_name: user?.full_name ?? 'Unknown',
        email: user?.email ?? '',
        department_name: dept?.name ?? null,
      };
    });
    res.json({ items, total: items.length });
  }
);

router.get(
  '/lecturers',
  requireAuth,
  requireRoles('administrator', 'lecturer', 'hr_manager'),
  (req: AuthenticatedRequest, res) => {
    const instId = req.auth!.institutionId;
    const items = store.db.lecturers
      .filter((l) => l.institution_id === instId)
      .map((l) => {
        const user = store.db.users.find((u) => u.id === l.user_id);
        const dept = store.db.departments.find((d) => d.id === l.department_id);
        return {
          ...l,
          full_name: user?.full_name ?? 'Unknown',
          email: user?.email ?? '',
          department_name: dept?.name ?? null,
        };
      });
    res.json({ items, total: items.length });
  }
);

// Courses
router.get('/courses', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  let courses = store.db.courses.filter((c) => c.institution_id === instId);

  if (req.auth!.role === 'student') {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    const enrolledIds = new Set(
      student
        ? store.db.enrollments
            .filter((e) => e.student_id === student.id && e.status === 'active')
            .map((e) => e.course_id)
        : []
    );
    courses = courses.filter((c) => enrolledIds.has(c.id));
  } else if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    courses = courses.filter((c) => c.lecturer_id === lecturer?.id);
  }

  const items = courses.map((c) => {
    const dept = store.db.departments.find((d) => d.id === c.department_id);
    const lecturer = store.db.lecturers.find((l) => l.id === c.lecturer_id);
    const lecUser = lecturer ? store.db.users.find((u) => u.id === lecturer.user_id) : null;
    const enrollment_count = store.db.enrollments.filter(
      (e) => e.course_id === c.id && e.status === 'active'
    ).length;
    return {
      ...c,
      department_name: dept?.name ?? null,
      lecturer_name: lecUser?.full_name ?? null,
      enrollment_count,
    };
  });

  res.json({ items, total: items.length });
});

router.post('/courses', requireAuth, requireRoles('administrator'), (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(courseSchema, req.body);
    const instId = req.auth!.institutionId;
    const dept = store.db.departments.find((d) => d.id === body.department_id && d.institution_id === instId);
    if (!dept) throw new ApiError(404, 'DEPARTMENT_NOT_FOUND', 'Department not found.');
    if (body.lecturer_id) {
      const lec = store.db.lecturers.find((l) => l.id === body.lecturer_id && l.institution_id === instId);
      if (!lec) throw new ApiError(404, 'LECTURER_NOT_FOUND', 'Lecturer not found.');
    }
    const code = body.code.toUpperCase();
    if (
      store.db.courses.some(
        (c) =>
          c.institution_id === instId &&
          c.code === code &&
          c.academic_year === body.academic_year &&
          c.semester === body.semester
      )
    ) {
      throw new ApiError(409, 'COURSE_EXISTS', 'Course code already exists for this semester.');
    }

    const course = {
      id: newId(),
      institution_id: instId,
      department_id: dept.id,
      lecturer_id: body.lecturer_id ?? null,
      code,
      title: body.title,
      credits: body.credits,
      academic_year: body.academic_year,
      semester: body.semester,
      min_attendance_pct: body.min_attendance_pct,
      created_at: nowUtcIso(),
    };
    store.db.courses.push(course);
    store.appendAudit({
      institution_id: instId,
      actor_user_id: req.auth!.user.id,
      actor_role: req.auth!.role,
      action: 'course.create',
      entity_type: 'course',
      entity_id: course.id,
      after_json: { code: course.code, title: course.title },
      ip_address: getClientIp(req),
    });
    store.save();
    res.status(201).json(course);
  } catch (err) {
    next(err);
  }
});

router.get('/courses/:id/roster', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const instId = req.auth!.institutionId;
    const course = store.db.courses.find((c) => c.id === req.params.id && c.institution_id === instId);
    if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');

    if (req.auth!.role === 'student') {
      throw new ApiError(403, 'FORBIDDEN', 'Students cannot view the full course roster.');
    }
    if (req.auth!.role === 'lecturer') {
      const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
      if (!lecturer || course.lecturer_id !== lecturer.id) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only view rosters for your assigned courses.');
      }
    }

    const enrollments = store.db.enrollments.filter((e) => e.course_id === course.id);
    const items = enrollments.map((e) => {
      const student = store.db.students.find((s) => s.id === e.student_id);
      const user = student ? store.db.users.find((u) => u.id === student.user_id) : null;
      return {
        enrollment_id: e.id,
        enrollment_status: e.status,
        enrolled_at: e.enrolled_at,
        student_id: e.student_id,
        student_number: student?.student_number ?? null,
        full_name: user?.full_name ?? 'Unknown',
        email: user?.email ?? '',
        program: student?.program ?? null,
        year_level: student?.year_level ?? null,
      };
    });
    res.json({ course, items, total: items.length });
  } catch (err) {
    next(err);
  }
});

// Enrollments
router.get('/enrollments', requireAuth, (req: AuthenticatedRequest, res) => {
  const instId = req.auth!.institutionId;
  const courseId = typeof req.query.course_id === 'string' ? req.query.course_id : undefined;
  let items = store.db.enrollments.filter((e) => e.institution_id === instId);
  if (courseId) items = items.filter((e) => e.course_id === courseId);

  if (req.auth!.role === 'student') {
    const student = store.db.students.find((s) => s.user_id === req.auth!.user.id);
    items = student ? items.filter((e) => e.student_id === student.id) : [];
  } else if (req.auth!.role === 'lecturer') {
    const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
    const assignedIds = new Set(
      store.db.courses.filter((c) => c.lecturer_id === lecturer?.id).map((c) => c.id)
    );
    items = items.filter((e) => assignedIds.has(e.course_id));
  }

  res.json({ items, total: items.length });
});

router.post(
  '/enrollments',
  requireAuth,
  requireRoles('administrator', 'lecturer'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const body = parseBody(enrollmentSchema, req.body);
      const instId = req.auth!.institutionId;
      const course = store.db.courses.find((c) => c.id === body.course_id && c.institution_id === instId);
      if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
      if (req.auth!.role === 'lecturer') {
        const lecturer = store.db.lecturers.find((l) => l.user_id === req.auth!.user.id);
        if (!lecturer || course.lecturer_id !== lecturer.id) {
          throw new ApiError(403, 'FORBIDDEN', 'Only assigned lecturers or administrators can enroll students.');
        }
      }
      const student = store.db.students.find((s) => s.id === body.student_id && s.institution_id === instId);
      if (!student) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
      if (
        store.db.enrollments.some(
          (e) => e.course_id === course.id && e.student_id === student.id
        )
      ) {
        throw new ApiError(409, 'ALREADY_ENROLLED', 'Student is already enrolled in this course.');
      }

      const enrollment = {
        id: newId(),
        institution_id: instId,
        course_id: course.id,
        student_id: student.id,
        status: body.status,
        enrolled_at: nowUtcIso(),
      };
      store.db.enrollments.push(enrollment);
      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'enrollment.create',
        entity_type: 'enrollment',
        entity_id: enrollment.id,
        after_json: { course_id: course.id, student_id: student.id },
        ip_address: getClientIp(req),
      });
      store.pushNotification({
        institution_id: instId,
        user_id: student.user_id,
        type: 'enrollment_added',
        title: `Enrolled in ${course.code}`,
        message: `You have been enrolled in ${course.code} — ${course.title}.`,
        metadata_json: { course_id: course.id },
      });
      store.save();
      res.status(201).json(enrollment);
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/enrollments/:id',
  requireAuth,
  requireRoles('administrator'),
  (req: AuthenticatedRequest, res, next) => {
    try {
      const instId = req.auth!.institutionId;
      const idx = store.db.enrollments.findIndex((e) => e.id === req.params.id && e.institution_id === instId);
      if (idx === -1) throw new ApiError(404, 'ENROLLMENT_NOT_FOUND', 'Enrollment not found.');
      const [removed] = store.db.enrollments.splice(idx, 1);
      store.appendAudit({
        institution_id: instId,
        actor_user_id: req.auth!.user.id,
        actor_role: req.auth!.role,
        action: 'enrollment.delete',
        entity_type: 'enrollment',
        entity_id: removed.id,
        before_json: { ...removed },
        ip_address: getClientIp(req),
      });
      store.save();
      res.json({ deleted: true, id: removed.id });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
