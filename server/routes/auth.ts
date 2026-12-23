import { Router } from 'express';
import { z } from 'zod';
import {
  generateOpaqueRefreshToken,
  hashPassword,
  hashToken,
  newId,
  nowUtcIso,
  safeCompareStrings,
  sanitizeUser,
  signAccessToken,
  verifyPassword,
} from '../security.ts';
import {
  getClientIp,
  parseBody,
  rateLimitAuth,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware.ts';
import { ApiError, store } from '../store.ts';
import { PERMISSIONS_BY_ROLE, type Department, type Faculty, type UserRecord } from '../types.ts';

const router = Router();

const bootstrapAdminSchema = z.object({
  full_name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  institution_name: z.string().trim().min(2).max(160).optional(),
  institution_code: z.string().trim().min(2).max(40).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  passcode: z.string().max(128).optional(),
});

const registerSchema = z.object({
  full_name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  role: z.enum(['student', 'lecturer', 'hr_manager']),
  institution_code: z.string().trim().min(2).max(40).optional(),
  department_id: z.string().uuid().optional(),
  student_number: z.string().trim().min(2).max(64).optional(),
  program: z.string().trim().min(2).max(120).optional(),
  year_level: z.number().int().min(1).max(8).optional(),
  staff_number: z.string().trim().min(2).max(64).optional(),
  employee_number: z.string().trim().min(2).max(64).optional(),
  title: z.string().trim().min(2).max(64).optional(),
  job_title: z.string().trim().min(2).max(120).optional(),
  language: z.string().trim().min(2).max(16).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
  institution_code: z.string().trim().min(2).max(40).optional(),
});

const refreshSchema = z.object({
  refresh_token: z.string().min(10).max(256),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(128),
  new_password: z.string().min(8).max(128),
});

function issueSessionTokens(user: UserRecord) {
  const access = signAccessToken({
    sub: user.id,
    inst: user.institution_id,
    role: user.role,
    email: user.email,
  });
  const refresh = generateOpaqueRefreshToken();
  store.db.refresh_tokens.push({
    id: newId(),
    user_id: user.id,
    token_hash: refresh.hash,
    expires_at: refresh.expires_at,
    revoked_at: null,
    created_at: nowUtcIso(),
  });
  return {
    token_type: 'Bearer' as const,
    access_token: access.access_token,
    expires_in: access.expires_in,
    expires_at: access.expires_at,
    refresh_token: refresh.raw,
    refresh_expires_at: refresh.expires_at,
  };
}

function getOrCreateDefaultDepartment(institutionId: string): { faculty: Faculty; department: Department } {
  let faculty = store.db.faculties.find((f) => f.institution_id === institutionId);
  if (!faculty) {
    faculty = {
      id: newId(),
      institution_id: institutionId,
      name: 'General Studies Faculty',
      code: 'GSF',
      dean_user_id: null,
      created_at: nowUtcIso(),
    };
    store.db.faculties.push(faculty);
  }
  let department = store.db.departments.find((d) => d.institution_id === institutionId);
  if (!department) {
    department = {
      id: newId(),
      institution_id: institutionId,
      faculty_id: faculty.id,
      name: 'Computer Science',
      code: 'CS',
      head_user_id: null,
      created_at: nowUtcIso(),
    };
    store.db.departments.push(department);
  }
  return { faculty, department };
}

function buildAuthUserPayload(user: UserRecord) {
  const institution = store.db.institutions.find((i) => i.id === user.institution_id) ?? null;
  const student = store.db.students.find((s) => s.user_id === user.id) ?? null;
  const lecturer = store.db.lecturers.find((l) => l.user_id === user.id) ?? null;
  const employee = store.db.employees.find((e) => e.user_id === user.id) ?? null;
  return {
    user: sanitizeUser(user),
    institution,
    profile: { student, lecturer, employee },
    permissions: Array.from(PERMISSIONS_BY_ROLE[user.role] ?? []),
  };
}

router.get('/setup/status', (_req, res) => {
  const envPasscodeConfigured = Boolean(process.env.SMARTATTEND_ADMIN_PASSCODE?.trim());
  const defaultInst = store.db.institutions[0] ?? null;
  res.json({
    admin_initialized: store.hasAnyAdmin(),
    env_passcode_configured: envPasscodeConfigured,
    institution_count: store.db.institutions.length,
    default_institution_code: defaultInst?.code ?? 'SAU',
    has_sample_data: store.db.courses.length > 0,
    bootstrap_open: !store.hasAnyAdmin() || envPasscodeConfigured,
  });
});

// One-time administrator setup (or passcode-gated if SMARTATTEND_ADMIN_PASSCODE is configured)
router.post('/auth/bootstrap-admin', rateLimitAuth(20, 60_000), (req, res, next) => {
  try {
    const body = parseBody(bootstrapAdminSchema, req.body);
    const configuredPasscode = process.env.SMARTATTEND_ADMIN_PASSCODE?.trim() || '';
    const adminExists = store.hasAnyAdmin();

    if (configuredPasscode) {
      if (!body.passcode || !safeCompareStrings(body.passcode, configuredPasscode)) {
        throw new ApiError(403, 'INVALID_ADMIN_PASSCODE', 'Valid server admin passcode is required.');
      }
    } else if (adminExists) {
      throw new ApiError(
        403,
        'BOOTSTRAP_LOCKED',
        'Administrator account has already been initialized. Please sign in or ask an administrator to create your account.'
      );
    }

    const inst = store.ensureDefaultInstitution();
    const now = nowUtcIso();
    if (body.institution_name && !adminExists) {
      inst.name = body.institution_name;
    }
    if (body.institution_code && !adminExists) {
      inst.code = body.institution_code.toUpperCase();
    }
    if (body.timezone && !adminExists) {
      inst.timezone = body.timezone;
    }
    inst.updated_at = now;

    const normalizedEmail = body.email.toLowerCase();
    if (store.db.users.some((u) => u.institution_id === inst.id && u.email === normalizedEmail)) {
      throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists in this institution.');
    }

    const adminUser: UserRecord = {
      id: newId(),
      institution_id: inst.id,
      email: normalizedEmail,
      full_name: body.full_name,
      password_hash: hashPassword(body.password),
      role: 'administrator',
      status: 'active',
      language: inst.default_language,
      timezone: body.timezone || inst.timezone,
      created_at: now,
      updated_at: now,
    };
    store.db.users.push(adminUser);

    store.appendAudit({
      institution_id: inst.id,
      actor_user_id: adminUser.id,
      actor_role: 'administrator',
      action: 'admin.bootstrap',
      entity_type: 'user',
      entity_id: adminUser.id,
      reason: 'Initial administrator account setup',
      after_json: { email: adminUser.email, role: adminUser.role },
      ip_address: getClientIp(req),
    });

    const tokens = issueSessionTokens(adminUser);
    store.save();

    res.status(201).json({
      ...tokens,
      ...buildAuthUserPayload(adminUser),
    });
  } catch (err) {
    next(err);
  }
});

// Self-service registration for non-admin roles (student, lecturer, hr_manager)
router.post('/auth/register', rateLimitAuth(30, 60_000), (req, res, next) => {
  try {
    const body = parseBody(registerSchema, req.body);
    let inst = body.institution_code
      ? store.db.institutions.find((i) => i.code.toUpperCase() === body.institution_code!.toUpperCase())
      : store.db.institutions[0];

    if (!inst) {
      if (body.institution_code) {
        throw new ApiError(404, 'INSTITUTION_NOT_FOUND', `Institution code '${body.institution_code}' was not found.`);
      }
      inst = store.ensureDefaultInstitution();
    }

    const normalizedEmail = body.email.toLowerCase();
    if (store.db.users.some((u) => u.institution_id === inst!.id && u.email === normalizedEmail)) {
      throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists in this institution.');
    }

    const dept = body.department_id
      ? store.db.departments.find((d) => d.id === body.department_id && d.institution_id === inst!.id)
      : getOrCreateDefaultDepartment(inst.id).department;

    if (!dept) {
      throw new ApiError(404, 'DEPARTMENT_NOT_FOUND', 'Selected department does not exist in this institution.');
    }

    const now = nowUtcIso();
    const user: UserRecord = {
      id: newId(),
      institution_id: inst.id,
      email: normalizedEmail,
      full_name: body.full_name,
      password_hash: hashPassword(body.password),
      role: body.role,
      status: 'active',
      language: body.language || inst.default_language,
      timezone: body.timezone || inst.timezone,
      created_at: now,
      updated_at: now,
    };
    store.db.users.push(user);

    const shortId = user.id.slice(0, 8).toUpperCase();
    if (body.role === 'student') {
      const studentNumber = body.student_number || `STU-${shortId}`;
      if (store.db.students.some((s) => s.institution_id === inst!.id && s.student_number === studentNumber)) {
        throw new ApiError(409, 'STUDENT_NUMBER_EXISTS', 'Student number is already registered.');
      }
      store.db.students.push({
        id: newId(),
        institution_id: inst.id,
        user_id: user.id,
        department_id: dept.id,
        student_number: studentNumber,
        program: body.program || 'BSc Computer Science',
        year_level: body.year_level || 1,
        status: 'active',
        created_at: now,
      });
    } else if (body.role === 'lecturer') {
      const staffNumber = body.staff_number || `LEC-${shortId}`;
      if (store.db.lecturers.some((l) => l.institution_id === inst!.id && l.staff_number === staffNumber)) {
        throw new ApiError(409, 'STAFF_NUMBER_EXISTS', 'Staff number is already registered.');
      }
      store.db.lecturers.push({
        id: newId(),
        institution_id: inst.id,
        user_id: user.id,
        department_id: dept.id,
        staff_number: staffNumber,
        title: body.title || 'Lecturer',
        specialization: null,
        created_at: now,
      });
    } else if (body.role === 'hr_manager') {
      const employeeNumber = body.employee_number || `EMP-${shortId}`;
      if (store.db.employees.some((e) => e.institution_id === inst!.id && e.employee_number === employeeNumber)) {
        throw new ApiError(409, 'EMPLOYEE_NUMBER_EXISTS', 'Employee number is already registered.');
      }
      store.db.employees.push({
        id: newId(),
        institution_id: inst.id,
        user_id: user.id,
        department_id: dept.id,
        employee_number: employeeNumber,
        job_title: body.job_title || 'HR Manager',
        shift_name: 'Day Shift',
        shift_start: '08:30',
        shift_end: '17:00',
        created_at: now,
      });
    }

    store.appendAudit({
      institution_id: inst.id,
      actor_user_id: user.id,
      actor_role: user.role,
      action: 'user.register',
      entity_type: 'user',
      entity_id: user.id,
      after_json: { email: user.email, role: user.role },
      ip_address: getClientIp(req),
    });

    const tokens = issueSessionTokens(user);
    store.save();

    res.status(201).json({
      ...tokens,
      ...buildAuthUserPayload(user),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/login', rateLimitAuth(40, 60_000), (req, res, next) => {
  try {
    const body = parseBody(loginSchema, req.body);
    const normalizedEmail = body.email.toLowerCase();

    let candidateUsers = store.db.users.filter((u) => u.email === normalizedEmail);
    if (body.institution_code) {
      const inst = store.db.institutions.find(
        (i) => i.code.toUpperCase() === body.institution_code!.toUpperCase()
      );
      candidateUsers = inst ? candidateUsers.filter((u) => u.institution_id === inst.id) : [];
    }

    const user = candidateUsers[0];
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    if (user.status !== 'active') {
      throw new ApiError(403, 'ACCOUNT_INACTIVE', 'Your account is currently suspended or archived.');
    }

    const tokens = issueSessionTokens(user);
    store.appendAudit({
      institution_id: user.institution_id,
      actor_user_id: user.id,
      actor_role: user.role,
      action: 'auth.login',
      entity_type: 'user',
      entity_id: user.id,
      ip_address: getClientIp(req),
    });
    store.save();

    res.json({
      ...tokens,
      ...buildAuthUserPayload(user),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/refresh', rateLimitAuth(60, 60_000), (req, res, next) => {
  try {
    const body = parseBody(refreshSchema, req.body);
    const tokenHash = hashToken(body.refresh_token);
    const stored = store.db.refresh_tokens.find((rt) => rt.token_hash === tokenHash);

    if (!stored || stored.revoked_at || new Date(stored.expires_at).getTime() <= Date.now()) {
      throw new ApiError(401, 'REFRESH_TOKEN_INVALID', 'Refresh token is invalid, expired, or revoked.');
    }

    const user = store.db.users.find((u) => u.id === stored.user_id && u.status === 'active');
    if (!user) {
      throw new ApiError(401, 'ACCOUNT_INACTIVE', 'User account is no longer active.');
    }

    // Rotate refresh token
    stored.revoked_at = nowUtcIso();
    const tokens = issueSessionTokens(user);
    store.save();

    res.json({
      ...tokens,
      ...buildAuthUserPayload(user),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/logout', (req, res, next) => {
  try {
    const raw = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : '';
    if (raw) {
      const tokenHash = hashToken(raw);
      const stored = store.db.refresh_tokens.find((rt) => rt.token_hash === tokenHash);
      if (stored && !stored.revoked_at) {
        stored.revoked_at = nowUtcIso();
        store.save();
      }
    }
    res.json({ logged_out: true });
  } catch (err) {
    next(err);
  }
});

router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const user = store.db.users.find((u) => u.id === req.auth!.user.id);
    if (!user) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'Authenticated user not found.');
    }
    res.json(buildAuthUserPayload(user));
  } catch (err) {
    next(err);
  }
});

router.post('/auth/change-password', requireAuth, (req: AuthenticatedRequest, res, next) => {
  try {
    const body = parseBody(changePasswordSchema, req.body);
    const user = store.db.users.find((u) => u.id === req.auth!.user.id);
    if (!user) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
    }
    if (!verifyPassword(body.current_password, user.password_hash)) {
      throw new ApiError(400, 'WRONG_PASSWORD', 'Current password is incorrect.');
    }
    user.password_hash = hashPassword(body.new_password);
    user.updated_at = nowUtcIso();

    // Revoke all existing refresh tokens for this user
    for (const rt of store.db.refresh_tokens) {
      if (rt.user_id === user.id && !rt.revoked_at) {
        rt.revoked_at = user.updated_at;
      }
    }

    store.appendAudit({
      institution_id: user.institution_id,
      actor_user_id: user.id,
      actor_role: user.role,
      action: 'auth.password_changed',
      entity_type: 'user',
      entity_id: user.id,
      ip_address: getClientIp(req),
    });
    store.save();

    res.json({ updated: true, message: 'Password updated and previous refresh sessions revoked.' });
  } catch (err) {
    next(err);
  }
});

export default router;
