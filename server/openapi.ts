export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'SmartAttend REST API',
    version: '1.0.0',
    description:
      'Production-structured backend API for the SmartAttend Smart Attendance Management Platform. Features multi-institution tenant isolation, role-based access control (Student, Lecturer, Administrator, HR/Manager), HMAC-signed rotating QR attendance tokens, offline idempotent sync, justified auditable corrections, risk analytics, JSON/CSV reporting, and optional geofence verification.',
  },
  servers: [{ url: '/api/v1', description: 'SmartAttend v1 API Base URL' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Short-lived HMAC-SHA256 access token issued by /auth/login, /auth/register, or /auth/refresh.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              details: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
      AttendanceStatus: {
        type: 'string',
        enum: ['present', 'absent', 'late', 'excused'],
      },
      UserRole: {
        type: 'string',
        enum: ['student', 'lecturer', 'administrator', 'hr_manager'],
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'API liveness check',
        responses: { '200': { description: 'Service is healthy' } },
      },
    },
    '/setup/status': {
      get: {
        tags: ['Auth'],
        summary: 'Check first-run administrator initialization status',
        responses: { '200': { description: 'Setup state' } },
      },
    },
    '/auth/bootstrap-admin': {
      post: {
        tags: ['Auth'],
        summary: 'One-time first administrator setup (or passcode-gated if configured)',
        responses: {
          '201': { description: 'Administrator account created and tokens issued' },
          '403': { description: 'Bootstrap locked or invalid admin passcode' },
        },
      },
    },
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a Student, Lecturer, or HR/Manager account',
        responses: { '201': { description: 'Account created and tokens issued' } },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Sign in with email and password',
        responses: { '200': { description: 'Access and refresh tokens issued' }, '401': { description: 'Invalid credentials' } },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token and issue a fresh token pair',
        responses: { '200': { description: 'Fresh token pair issued' } },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke refresh token',
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        summary: 'Get authenticated user profile, institution, and permissions',
        responses: { '200': { description: 'Current user context' } },
      },
    },
    '/auth/change-password': {
      post: {
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        summary: 'Change password and revoke existing refresh tokens',
        responses: { '200': { description: 'Password updated' } },
      },
    },
    '/roles': {
      get: {
        tags: ['Academics'],
        summary: 'List all platform roles and permission matrices',
        responses: { '200': { description: 'Roles list' } },
      },
    },
    '/institutions/current': {
      get: {
        tags: ['Institutions'],
        security: [{ bearerAuth: [] }],
        summary: 'Get current tenant institution settings',
        responses: { '200': { description: 'Institution profile' } },
      },
      patch: {
        tags: ['Institutions'],
        security: [{ bearerAuth: [] }],
        summary: 'Update institution policy (threshold, late weight, QR TTL, timezone, languages)',
        responses: { '200': { description: 'Updated institution' } },
      },
    },
    '/faculties': {
      get: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'List faculties', responses: { '200': { description: 'Faculties list' } } },
      post: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'Create faculty (Admin)', responses: { '201': { description: 'Faculty created' } } },
    },
    '/departments': {
      get: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'List departments', responses: { '200': { description: 'Departments list' } } },
      post: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'Create department (Admin)', responses: { '201': { description: 'Department created' } } },
    },
    '/classrooms': {
      get: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'List classrooms and geofence coordinates', responses: { '200': { description: 'Classrooms list' } } },
      post: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'Create classroom (Admin)', responses: { '201': { description: 'Classroom created' } } },
    },
    '/schedules': {
      get: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'List role-scoped class schedules', responses: { '200': { description: 'Schedules list' } } },
      post: { tags: ['Academics'], security: [{ bearerAuth: [] }], summary: 'Create schedule (Admin)', responses: { '201': { description: 'Schedule created' } } },
    },
    '/users': {
      get: { tags: ['Users'], security: [{ bearerAuth: [] }], summary: 'List users in institution (Admin)', responses: { '200': { description: 'Users list' } } },
      post: { tags: ['Users'], security: [{ bearerAuth: [] }], summary: 'Create user account with role profile (Admin)', responses: { '201': { description: 'User created' } } },
    },
    '/users/{id}': {
      patch: { tags: ['Users'], security: [{ bearerAuth: [] }], summary: 'Update user status/preferences (Admin)', responses: { '200': { description: 'User updated' } } },
    },
    '/students': {
      get: { tags: ['Users'], security: [{ bearerAuth: [] }], summary: 'List students (Admin or assigned Lecturer)', responses: { '200': { description: 'Students list' } } },
    },
    '/lecturers': {
      get: { tags: ['Users'], security: [{ bearerAuth: [] }], summary: 'List lecturers', responses: { '200': { description: 'Lecturers list' } } },
    },
    '/courses': {
      get: { tags: ['Courses'], security: [{ bearerAuth: [] }], summary: 'List role-scoped courses', responses: { '200': { description: 'Courses list' } } },
      post: { tags: ['Courses'], security: [{ bearerAuth: [] }], summary: 'Create course (Admin)', responses: { '201': { description: 'Course created' } } },
    },
    '/courses/{id}/roster': {
      get: { tags: ['Courses'], security: [{ bearerAuth: [] }], summary: 'View course roster (Assigned Lecturer or Admin)', responses: { '200': { description: 'Roster list' } } },
    },
    '/enrollments': {
      get: { tags: ['Courses'], security: [{ bearerAuth: [] }], summary: 'List enrollments', responses: { '200': { description: 'Enrollments list' } } },
      post: { tags: ['Courses'], security: [{ bearerAuth: [] }], summary: 'Enroll student in course (unique pair)', responses: { '201': { description: 'Enrollment created' }, '409': { description: 'Already enrolled' } } },
    },
    '/sessions': {
      get: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'List role-scoped attendance sessions', responses: { '200': { description: 'Sessions list' } } },
      post: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Create attendance session', responses: { '201': { description: 'Session created' } } },
    },
    '/sessions/{id}/open': {
      post: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Open session and rotate QR secret', responses: { '200': { description: 'Session opened' } } },
    },
    '/sessions/{id}/close': {
      post: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Close session (optionally auto-mark absent)', responses: { '200': { description: 'Session closed' } } },
    },
    '/sessions/{id}/qr': {
      get: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Fetch current time-limited rotating QR token & SVG', responses: { '200': { description: 'Dynamic QR token (contains no sensitive student data)' } } },
    },
    '/sessions/{id}/records': {
      get: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'View live attendance records for session', responses: { '200': { description: 'Session records' } } },
    },
    '/sessions/{id}/live': {
      get: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Server-Sent Events live attendance feed', responses: { '200': { description: 'text/event-stream' } } },
    },
    '/sessions/{id}/manual': {
      post: { tags: ['Sessions & QR'], security: [{ bearerAuth: [] }], summary: 'Manually mark or override student attendance (reason required on override)', responses: { '201': { description: 'Recorded' } } },
    },
    '/attendance/check-in': {
      post: {
        tags: ['Attendance'],
        security: [{ bearerAuth: [] }],
        summary: 'Submit dynamic QR token for student check-in (supports Idempotency-Key header)',
        responses: {
          '201': { description: 'Check-in confirmed' },
          '200': { description: 'Idempotent replay of already-recorded check-in' },
          '400': { description: 'Invalid/expired QR token or missing location' },
          '403': { description: 'Student not enrolled or outside geofence' },
          '409': { description: 'Duplicate attendance for session' },
          '410': { description: 'Session closed or expired' },
        },
      },
    },
    '/attendance/sync': {
      post: { tags: ['Attendance'], security: [{ bearerAuth: [] }], summary: 'Batch sync queued offline check-ins safely with idempotency keys', responses: { '200': { description: 'Per-item sync outcomes' } } },
    },
    '/attendance/records/{id}': {
      patch: { tags: ['Attendance'], security: [{ bearerAuth: [] }], summary: 'Justified attendance correction with immutable audit entry', responses: { '200': { description: 'Record corrected' } } },
    },
    '/attendance/me': {
      get: { tags: ['Attendance'], security: [{ bearerAuth: [] }], summary: 'Authenticated student attendance summary and history', responses: { '200': { description: 'Student attendance payload' } } },
    },
    '/attendance/students/{studentId}': {
      get: { tags: ['Attendance'], security: [{ bearerAuth: [] }], summary: 'View specific student attendance (strict RBAC ownership enforcement)', responses: { '200': { description: 'Student attendance payload' }, '403': { description: 'Unauthorized access to another student' } } },
    },
    '/correction-requests': {
      get: { tags: ['Corrections'], security: [{ bearerAuth: [] }], summary: 'List correction requests', responses: { '200': { description: 'Corrections list' } } },
      post: { tags: ['Corrections'], security: [{ bearerAuth: [] }], summary: 'Submit correction request (Student)', responses: { '201': { description: 'Submitted' } } },
    },
    '/correction-requests/{id}': {
      patch: { tags: ['Corrections'], security: [{ bearerAuth: [] }], summary: 'Approve or reject correction request (Lecturer/Admin)', responses: { '200': { description: 'Reviewed' } } },
    },
    '/analytics/overview': {
      get: { tags: ['Analytics'], security: [{ bearerAuth: [] }], summary: 'Attendance KPIs, daily trends, and method breakdown', responses: { '200': { description: 'Analytics overview' } } },
    },
    '/analytics/risk': {
      get: { tags: ['Analytics'], security: [{ bearerAuth: [] }], summary: 'Flag students below threshold for supportive human review', responses: { '200': { description: 'Risk indicators' } } },
    },
    '/reports/course/{courseId}': {
      get: { tags: ['Reports'], security: [{ bearerAuth: [] }], summary: 'Export course report as JSON or CSV (?format=csv&from=&to=)', responses: { '200': { description: 'Course report' } } },
    },
    '/reports/department/{departmentId}': {
      get: { tags: ['Reports'], security: [{ bearerAuth: [] }], summary: 'Export department summary report as JSON or CSV', responses: { '200': { description: 'Department report' } } },
    },
    '/reports/attendance': {
      get: { tags: ['Reports'], security: [{ bearerAuth: [] }], summary: 'Export institution attendance log as JSON or CSV', responses: { '200': { description: 'Attendance log report' } } },
    },
    '/employees': {
      get: { tags: ['HR & Employees'], security: [{ bearerAuth: [] }], summary: 'List employees and shifts', responses: { '200': { description: 'Employees list' } } },
      post: { tags: ['HR & Employees'], security: [{ bearerAuth: [] }], summary: 'Create employee profile', responses: { '201': { description: 'Employee created' } } },
    },
    '/employees/check-in': {
      post: { tags: ['HR & Employees'], security: [{ bearerAuth: [] }], summary: 'Record employee shift check-in and compute lateness', responses: { '201': { description: 'Checked in' } } },
    },
    '/employees/attendance': {
      get: { tags: ['HR & Employees'], security: [{ bearerAuth: [] }], summary: 'List employee shift attendance history', responses: { '200': { description: 'Shift logs' } } },
    },
    '/notifications': {
      get: { tags: ['Notifications'], security: [{ bearerAuth: [] }], summary: 'List authenticated user notifications', responses: { '200': { description: 'Notifications list' } } },
    },
    '/notifications/{id}/read': {
      patch: { tags: ['Notifications'], security: [{ bearerAuth: [] }], summary: 'Mark notification read', responses: { '200': { description: 'Updated' } } },
    },
    '/notifications/read-all': {
      post: { tags: ['Notifications'], security: [{ bearerAuth: [] }], summary: 'Mark all notifications read', responses: { '200': { description: 'Updated count' } } },
    },
    '/audit-logs': {
      get: { tags: ['Audit'], security: [{ bearerAuth: [] }], summary: 'List immutable audit logs (Admin)', responses: { '200': { description: 'Audit logs list' } } },
    },
    '/schema/postgres': {
      get: { tags: ['System'], summary: 'Download production PostgreSQL DDL schema.sql', responses: { '200': { description: 'SQL file' } } },
    },
    '/openapi.json': {
      get: { tags: ['System'], summary: 'Retrieve OpenAPI 3.1.0 specification', responses: { '200': { description: 'OpenAPI JSON' } } },
    },
  },
};
