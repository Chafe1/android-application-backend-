export interface EndpointSpec {
  id: string;
  group: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  auth: 'Public' | 'Any Auth' | 'Student' | 'Lecturer / Admin' | 'Admin' | 'HR / Admin';
  sampleBody?: Record<string, unknown>;
  supportsIdempotency?: boolean;
}

export const API_ENDPOINTS: EndpointSpec[] = [
  // System & Specs
  { id: 'health', group: 'System & Specs', method: 'GET', path: '/api/v1/health', summary: 'API liveness check', auth: 'Public' },
  { id: 'setup-status', group: 'System & Specs', method: 'GET', path: '/api/v1/setup/status', summary: 'Check initial admin setup state', auth: 'Public' },
  { id: 'roles', group: 'System & Specs', method: 'GET', path: '/api/v1/roles', summary: 'List RBAC roles & permission matrix', auth: 'Public' },
  { id: 'openapi', group: 'System & Specs', method: 'GET', path: '/api/v1/openapi.json', summary: 'OpenAPI 3.1.0 specification', auth: 'Public' },
  { id: 'pg-schema', group: 'System & Specs', method: 'GET', path: '/api/v1/schema/postgres', summary: 'Production PostgreSQL DDL schema.sql', auth: 'Public' },

  // Auth
  {
    id: 'auth-me',
    group: 'Authentication',
    method: 'GET',
    path: '/api/v1/auth/me',
    summary: 'Current user, institution, profile, and permissions',
    auth: 'Any Auth',
  },
  {
    id: 'auth-register',
    group: 'Authentication',
    method: 'POST',
    path: '/api/v1/auth/register',
    summary: 'Register student, lecturer, or HR manager account',
    auth: 'Public',
    sampleBody: {
      full_name: 'Hanna Bekele',
      email: 'hanna.student@smartattend.edu',
      password: 'ChangeMe123!',
      role: 'student',
      program: 'BSc Software Engineering',
      year_level: 2,
    },
  },
  {
    id: 'auth-login',
    group: 'Authentication',
    method: 'POST',
    path: '/api/v1/auth/login',
    summary: 'Sign in and receive access + refresh tokens',
    auth: 'Public',
    sampleBody: { email: '', password: '' },
  },
  {
    id: 'auth-refresh',
    group: 'Authentication',
    method: 'POST',
    path: '/api/v1/auth/refresh',
    summary: 'Rotate refresh token for fresh access token',
    auth: 'Public',
    sampleBody: { refresh_token: '' },
  },
  {
    id: 'auth-change-pw',
    group: 'Authentication',
    method: 'POST',
    path: '/api/v1/auth/change-password',
    summary: 'Update password and revoke old refresh tokens',
    auth: 'Any Auth',
    sampleBody: { current_password: '', new_password: '' },
  },

  // Institutions & Academics
  { id: 'inst-current', group: 'Institutions & Academics', method: 'GET', path: '/api/v1/institutions/current', summary: 'Current institution profile & policies', auth: 'Any Auth' },
  {
    id: 'inst-update',
    group: 'Institutions & Academics',
    method: 'PATCH',
    path: '/api/v1/institutions/current',
    summary: 'Update attendance policy, QR TTL, timezone, languages',
    auth: 'Admin',
    sampleBody: {
      attendance_threshold_pct: 75,
      late_weight: 0.5,
      qr_ttl_seconds: 30,
      timezone: 'UTC',
      location_check_enabled: false,
    },
  },
  { id: 'faculties-list', group: 'Institutions & Academics', method: 'GET', path: '/api/v1/faculties', summary: 'List faculties', auth: 'Any Auth' },
  {
    id: 'faculties-create',
    group: 'Institutions & Academics',
    method: 'POST',
    path: '/api/v1/faculties',
    summary: 'Create faculty',
    auth: 'Admin',
    sampleBody: { name: 'Faculty of Engineering', code: 'FOE' },
  },
  { id: 'departments-list', group: 'Institutions & Academics', method: 'GET', path: '/api/v1/departments', summary: 'List departments', auth: 'Any Auth' },
  {
    id: 'departments-create',
    group: 'Institutions & Academics',
    method: 'POST',
    path: '/api/v1/departments',
    summary: 'Create department',
    auth: 'Admin',
    sampleBody: { faculty_id: '', name: 'Electrical Engineering', code: 'EE' },
  },
  { id: 'classrooms-list', group: 'Institutions & Academics', method: 'GET', path: '/api/v1/classrooms', summary: 'List classrooms & geofence coords', auth: 'Any Auth' },
  {
    id: 'classrooms-create',
    group: 'Institutions & Academics',
    method: 'POST',
    path: '/api/v1/classrooms',
    summary: 'Create classroom',
    auth: 'Admin',
    sampleBody: {
      building: 'Engineering Block',
      room_code: 'EB-105',
      name: 'Lecture Room 105',
      capacity: 80,
      latitude: 9.032,
      longitude: 38.7469,
      geofence_radius_meters: 100,
    },
  },
  { id: 'schedules-list', group: 'Institutions & Academics', method: 'GET', path: '/api/v1/schedules', summary: 'List role-scoped class schedules', auth: 'Any Auth' },

  // Users & Courses
  { id: 'users-list', group: 'Users & Courses', method: 'GET', path: '/api/v1/users', summary: 'List users in institution', auth: 'Admin' },
  { id: 'students-list', group: 'Users & Courses', method: 'GET', path: '/api/v1/students', summary: 'List students', auth: 'Lecturer / Admin' },
  { id: 'lecturers-list', group: 'Users & Courses', method: 'GET', path: '/api/v1/lecturers', summary: 'List lecturers', auth: 'Lecturer / Admin' },
  { id: 'courses-list', group: 'Users & Courses', method: 'GET', path: '/api/v1/courses', summary: 'List role-scoped courses', auth: 'Any Auth' },
  {
    id: 'courses-create',
    group: 'Users & Courses',
    method: 'POST',
    path: '/api/v1/courses',
    summary: 'Create course',
    auth: 'Admin',
    sampleBody: {
      department_id: '',
      code: 'CS310',
      title: 'Distributed Systems',
      credits: 4,
      academic_year: '2026/2027',
      semester: 'Semester 1',
      min_attendance_pct: 75,
    },
  },
  { id: 'enrollments-list', group: 'Users & Courses', method: 'GET', path: '/api/v1/enrollments', summary: 'List enrollments', auth: 'Any Auth' },
  {
    id: 'enrollments-create',
    group: 'Users & Courses',
    method: 'POST',
    path: '/api/v1/enrollments',
    summary: 'Enroll student in course (unique pair)',
    auth: 'Lecturer / Admin',
    sampleBody: { course_id: '', student_id: '', status: 'active' },
  },

  // Sessions & QR
  { id: 'sessions-list', group: 'Sessions & Dynamic QR', method: 'GET', path: '/api/v1/sessions', summary: 'List attendance sessions', auth: 'Any Auth' },
  {
    id: 'sessions-create',
    group: 'Sessions & Dynamic QR',
    method: 'POST',
    path: '/api/v1/sessions',
    summary: 'Create (and optionally open) attendance session',
    auth: 'Lecturer / Admin',
    sampleBody: {
      course_id: '',
      title: 'Week 4 Lecture',
      method: 'qr',
      qr_rotation_seconds: 30,
      duration_minutes: 90,
      auto_open: true,
    },
  },
  { id: 'sessions-qr', group: 'Sessions & Dynamic QR', method: 'GET', path: '/api/v1/sessions/{sessionId}/qr', summary: 'Fetch active rotating QR token & PNG/SVG', auth: 'Lecturer / Admin' },
  { id: 'sessions-records', group: 'Sessions & Dynamic QR', method: 'GET', path: '/api/v1/sessions/{sessionId}/records', summary: 'Live attendance records for session', auth: 'Lecturer / Admin' },
  {
    id: 'sessions-manual',
    group: 'Sessions & Dynamic QR',
    method: 'POST',
    path: '/api/v1/sessions/{sessionId}/manual',
    summary: 'Manual mark / override (reason required on override)',
    auth: 'Lecturer / Admin',
    sampleBody: { student_id: '', status: 'present', reason: 'Verified present at roll call' },
  },
  {
    id: 'sessions-close',
    group: 'Sessions & Dynamic QR',
    method: 'POST',
    path: '/api/v1/sessions/{sessionId}/close',
    summary: 'Close session (optionally auto-mark absent)',
    auth: 'Lecturer / Admin',
    sampleBody: { mark_unmarked_absent: false },
  },

  // Attendance & Corrections
  {
    id: 'attendance-checkin',
    group: 'Attendance & Sync',
    method: 'POST',
    path: '/api/v1/attendance/check-in',
    summary: 'Submit dynamic QR token for check-in (idempotent)',
    auth: 'Student',
    supportsIdempotency: true,
    sampleBody: { qr_token: '', client_idempotency_key: 'req-example-001' },
  },
  {
    id: 'attendance-sync',
    group: 'Attendance & Sync',
    method: 'POST',
    path: '/api/v1/attendance/sync',
    summary: 'Offline queue batch synchronization',
    auth: 'Any Auth',
    sampleBody: {
      items: [
        {
          client_idempotency_key: 'offline-001',
          type: 'qr_check_in',
          qr_token: '',
        },
      ],
    },
  },
  { id: 'attendance-me', group: 'Attendance & Sync', method: 'GET', path: '/api/v1/attendance/me', summary: 'Student personal attendance history & %', auth: 'Student' },
  { id: 'corrections-list', group: 'Attendance & Sync', method: 'GET', path: '/api/v1/correction-requests', summary: 'List correction requests', auth: 'Any Auth' },
  {
    id: 'corrections-create',
    group: 'Attendance & Sync',
    method: 'POST',
    path: '/api/v1/correction-requests',
    summary: 'Submit student correction request',
    auth: 'Student',
    sampleBody: { attendance_session_id: '', requested_status: 'excused', reason: 'Medical appointment note submitted' },
  },

  // Analytics, Reports, HR, Notifications, Audit
  { id: 'analytics-overview', group: 'Analytics & Reports', method: 'GET', path: '/api/v1/analytics/overview', summary: 'Attendance KPIs, trends, method breakdown', auth: 'Lecturer / Admin' },
  { id: 'analytics-risk', group: 'Analytics & Reports', method: 'GET', path: '/api/v1/analytics/risk', summary: 'Risk indicators for supportive human review', auth: 'Lecturer / Admin' },
  { id: 'reports-attendance', group: 'Analytics & Reports', method: 'GET', path: '/api/v1/reports/attendance?format=json', summary: 'Full institution attendance report (JSON/CSV)', auth: 'HR / Admin' },
  { id: 'employees-list', group: 'HR & Employees', method: 'GET', path: '/api/v1/employees', summary: 'List employees & shift schedules', auth: 'HR / Admin' },
  { id: 'employees-attendance', group: 'HR & Employees', method: 'GET', path: '/api/v1/employees/attendance', summary: 'Shift check-in & lateness records', auth: 'HR / Admin' },
  { id: 'notifications-list', group: 'Notifications & Audit', method: 'GET', path: '/api/v1/notifications', summary: 'User notifications inbox', auth: 'Any Auth' },
  { id: 'notifications-read-all', group: 'Notifications & Audit', method: 'POST', path: '/api/v1/notifications/read-all', summary: 'Mark all notifications read', auth: 'Any Auth' },
  { id: 'audit-logs', group: 'Notifications & Audit', method: 'GET', path: '/api/v1/audit-logs?limit=50', summary: 'Immutable audit trail', auth: 'Admin' },
];
