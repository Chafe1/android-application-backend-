export type UserRole = 'student' | 'lecturer' | 'administrator' | 'hr_manager';

export type UserStatus = 'active' | 'suspended' | 'archived';
export type StudentStatus = 'active' | 'on_leave' | 'graduated' | 'withdrawn';
export type EnrollmentStatus = 'active' | 'dropped' | 'completed';
export type SessionMethod = 'qr' | 'manual' | 'nfc';
export type SessionStatus = 'draft' | 'open' | 'closed';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'excused';
export type AttendanceMethod = 'qr' | 'manual' | 'nfc' | 'offline_sync';
export type CorrectionStatus = 'pending' | 'approved' | 'rejected';
export type EmployeeAttendanceStatus = 'present' | 'late' | 'absent' | 'on_leave';

export interface RoleDefinition {
  code: UserRole;
  display_name: string;
  description: string;
  permissions: string[];
}

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    code: 'student',
    display_name: 'Student',
    description: 'View enrolled courses and schedules, check in via dynamic QR, view personal attendance history, receive notifications, and submit correction requests.',
    permissions: [
      'courses:read_own',
      'schedules:read_own',
      'attendance:check_in',
      'attendance:read_own',
      'corrections:create',
      'corrections:read_own',
      'notifications:read_own',
    ],
  },
  {
    code: 'lecturer',
    display_name: 'Lecturer / Teacher',
    description: 'Create, open, and close attendance sessions, display rotating QR tokens, mark or correct assigned class records with reason, review corrections, and export course reports.',
    permissions: [
      'courses:read_assigned',
      'schedules:read_assigned',
      'sessions:manage_assigned',
      'attendance:mark_assigned',
      'attendance:correct_assigned',
      'attendance:read_assigned',
      'corrections:review_assigned',
      'reports:course',
      'analytics:read_assigned',
      'notifications:read_own',
    ],
  },
  {
    code: 'administrator',
    display_name: 'Administrator',
    description: 'Manage institutions, faculties, departments, users, courses, enrollments, classrooms, schedules, policies, reports, and immutable audit logs.',
    permissions: [
      'institutions:manage',
      'academics:manage',
      'users:manage',
      'courses:manage',
      'enrollments:manage',
      'classrooms:manage',
      'schedules:manage',
      'sessions:manage_all',
      'attendance:read_all',
      'attendance:correct_all',
      'corrections:review_all',
      'employees:manage',
      'analytics:read_all',
      'reports:all',
      'audit_logs:read',
      'notifications:manage',
    ],
  },
  {
    code: 'hr_manager',
    display_name: 'HR / Manager',
    description: 'Manage employee profiles, shifts and schedules, monitor shift attendance, lateness and absences, and export HR attendance reports.',
    permissions: [
      'employees:manage',
      'employee_attendance:manage',
      'analytics:read_hr',
      'reports:hr',
      'notifications:read_own',
    ],
  },
];

export const PERMISSIONS_BY_ROLE: Record<UserRole, Set<string>> = ROLE_DEFINITIONS.reduce(
  (acc, def) => {
    acc[def.code] = new Set(def.permissions);
    return acc;
  },
  {} as Record<UserRole, Set<string>>
);

export interface Institution {
  id: string;
  name: string;
  code: string;
  domain: string | null;
  timezone: string;
  default_language: string;
  supported_languages: string[];
  date_format: string;
  academic_calendar: string;
  attendance_threshold_pct: number;
  late_weight: number;
  qr_ttl_seconds: number;
  location_check_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserRecord {
  id: string;
  institution_id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: UserRole;
  status: UserStatus;
  language: string;
  timezone: string;
  created_at: string;
  updated_at: string;
}

export type PublicUser = Omit<UserRecord, 'password_hash'>;

export interface RefreshTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface Faculty {
  id: string;
  institution_id: string;
  name: string;
  code: string;
  dean_user_id: string | null;
  created_at: string;
}

export interface Department {
  id: string;
  institution_id: string;
  faculty_id: string;
  name: string;
  code: string;
  head_user_id: string | null;
  created_at: string;
}

export interface Student {
  id: string;
  institution_id: string;
  user_id: string;
  department_id: string;
  student_number: string;
  program: string;
  year_level: number;
  status: StudentStatus;
  created_at: string;
}

export interface Lecturer {
  id: string;
  institution_id: string;
  user_id: string;
  department_id: string;
  staff_number: string;
  title: string;
  specialization: string | null;
  created_at: string;
}

export interface Employee {
  id: string;
  institution_id: string;
  user_id: string;
  department_id: string;
  employee_number: string;
  job_title: string;
  shift_name: string;
  shift_start: string;
  shift_end: string;
  created_at: string;
}

export interface Course {
  id: string;
  institution_id: string;
  department_id: string;
  lecturer_id: string | null;
  code: string;
  title: string;
  credits: number;
  academic_year: string;
  semester: string;
  min_attendance_pct: number;
  created_at: string;
}

export interface Enrollment {
  id: string;
  institution_id: string;
  course_id: string;
  student_id: string;
  status: EnrollmentStatus;
  enrolled_at: string;
}

export interface Classroom {
  id: string;
  institution_id: string;
  building: string;
  room_code: string;
  name: string;
  capacity: number;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  created_at: string;
}

export interface Schedule {
  id: string;
  institution_id: string;
  course_id: string;
  classroom_id: string;
  lecturer_id: string | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  effective_from: string;
  effective_until: string;
  created_at: string;
}

export interface AttendanceSession {
  id: string;
  institution_id: string;
  course_id: string;
  schedule_id: string | null;
  classroom_id: string | null;
  lecturer_id: string;
  title: string;
  method: SessionMethod;
  status: SessionStatus;
  opened_at: string | null;
  closed_at: string | null;
  expires_at: string | null;
  qr_secret: string;
  qr_rotation_seconds: number;
  location_required: boolean;
  center_lat: number | null;
  center_lng: number | null;
  geofence_radius_meters: number | null;
  created_at: string;
}

export type PublicAttendanceSession = Omit<AttendanceSession, 'qr_secret'>;

export interface AttendanceRecord {
  id: string;
  institution_id: string;
  attendance_session_id: string;
  course_id: string;
  student_id: string;
  status: AttendanceStatus;
  method: AttendanceMethod;
  checked_in_at: string;
  client_idempotency_key: string | null;
  distance_meters: number | null;
  location_verified: boolean | null;
  recorded_by_user_id: string;
  correction_reason: string | null;
  updated_at: string;
}

export interface EmployeeAttendance {
  id: string;
  institution_id: string;
  employee_id: string;
  work_date: string;
  checked_in_at: string;
  status: EmployeeAttendanceStatus;
  minutes_late: number;
  note: string | null;
}

export interface CorrectionRequest {
  id: string;
  institution_id: string;
  attendance_record_id: string | null;
  attendance_session_id: string;
  student_id: string;
  requested_status: 'present' | 'late' | 'excused';
  reason: string;
  status: CorrectionStatus;
  reviewed_by_user_id: string | null;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface NotificationRecord {
  id: string;
  institution_id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  metadata_json: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

export interface AuditLog {
  id: string;
  institution_id: string;
  actor_user_id: string | null;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  reason: string | null;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
}

export interface SmartAttendDatabase {
  schema_version: number;
  institutions: Institution[];
  users: UserRecord[];
  refresh_tokens: RefreshTokenRecord[];
  faculties: Faculty[];
  departments: Department[];
  students: Student[];
  lecturers: Lecturer[];
  employees: Employee[];
  courses: Course[];
  enrollments: Enrollment[];
  classrooms: Classroom[];
  schedules: Schedule[];
  attendance_sessions: AttendanceSession[];
  attendance_records: AttendanceRecord[];
  employee_attendance: EmployeeAttendance[];
  correction_requests: CorrectionRequest[];
  notifications: NotificationRecord[];
  audit_logs: AuditLog[];
}

export interface AccessTokenPayload {
  sub: string;
  inst: string;
  role: UserRole;
  email: string;
  iat: number;
  exp: number;
}
