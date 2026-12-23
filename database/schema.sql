-- SmartAttend — Smart Attendance Management Platform
-- Production PostgreSQL DDL (Blueprint Section 6)
-- All timestamps are stored in UTC (TIMESTAMPTZ).
-- Tenant isolation enforced via institution_id foreign keys.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Institutions (multi-tenant root)
CREATE TABLE institutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(160) NOT NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  domain VARCHAR(120),
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  default_language VARCHAR(16) NOT NULL DEFAULT 'en',
  supported_languages TEXT[] NOT NULL DEFAULT ARRAY['en'],
  date_format VARCHAR(32) NOT NULL DEFAULT 'YYYY-MM-DD',
  academic_calendar VARCHAR(80) NOT NULL DEFAULT 'semester',
  attendance_threshold_pct NUMERIC(5,2) NOT NULL DEFAULT 75.00 CHECK (attendance_threshold_pct BETWEEN 0 AND 100),
  late_weight NUMERIC(4,2) NOT NULL DEFAULT 0.50 CHECK (late_weight BETWEEN 0 AND 1),
  qr_ttl_seconds INTEGER NOT NULL DEFAULT 30 CHECK (qr_ttl_seconds BETWEEN 10 AND 300),
  location_check_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Roles & Permissions
CREATE TABLE roles (
  code VARCHAR(32) PRIMARY KEY,
  display_name VARCHAR(80) NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE permissions (
  code VARCHAR(80) PRIMARY KEY,
  description TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_code VARCHAR(32) NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_code VARCHAR(80) NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_code, permission_code)
);

-- 3. Users & Refresh Tokens
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  email VARCHAR(254) NOT NULL,
  full_name VARCHAR(160) NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(32) NOT NULL REFERENCES roles(code),
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  language VARCHAR(16) NOT NULL DEFAULT 'en',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, email)
);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Faculties & Departments
CREATE TABLE faculties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  code VARCHAR(40) NOT NULL,
  dean_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, code)
);

CREATE TABLE departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  faculty_id UUID NOT NULL REFERENCES faculties(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  code VARCHAR(40) NOT NULL,
  head_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, code)
);

-- 5. Role-specific Profiles: Students, Lecturers, Employees
CREATE TABLE students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  student_number VARCHAR(64) NOT NULL,
  program VARCHAR(120) NOT NULL,
  year_level INTEGER NOT NULL DEFAULT 1 CHECK (year_level BETWEEN 1 AND 8),
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'graduated', 'withdrawn')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, student_number)
);

CREATE TABLE lecturers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  staff_number VARCHAR(64) NOT NULL,
  title VARCHAR(64) NOT NULL DEFAULT 'Lecturer',
  specialization VARCHAR(160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, staff_number)
);

CREATE TABLE employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  employee_number VARCHAR(64) NOT NULL,
  job_title VARCHAR(120) NOT NULL,
  shift_name VARCHAR(80) NOT NULL DEFAULT 'Day Shift',
  shift_start TIME NOT NULL DEFAULT '08:30',
  shift_end TIME NOT NULL DEFAULT '17:00',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, employee_number)
);

-- 6. Courses & Enrollments
CREATE TABLE courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  lecturer_id UUID REFERENCES lecturers(id) ON DELETE SET NULL,
  code VARCHAR(40) NOT NULL,
  title VARCHAR(180) NOT NULL,
  credits INTEGER NOT NULL DEFAULT 3 CHECK (credits BETWEEN 1 AND 20),
  academic_year VARCHAR(20) NOT NULL,
  semester VARCHAR(32) NOT NULL,
  min_attendance_pct NUMERIC(5,2) NOT NULL DEFAULT 75.00 CHECK (min_attendance_pct BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, code, academic_year, semester)
);

CREATE TABLE enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dropped', 'completed')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (course_id, student_id)
);

-- 7. Classrooms & Schedules
CREATE TABLE classrooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  building VARCHAR(120) NOT NULL,
  room_code VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 40 CHECK (capacity > 0),
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  geofence_radius_meters INTEGER NOT NULL DEFAULT 100 CHECK (geofence_radius_meters BETWEEN 10 AND 5000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (institution_id, building, room_code)
);

CREATE TABLE schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  classroom_id UUID NOT NULL REFERENCES classrooms(id) ON DELETE RESTRICT,
  lecturer_id UUID REFERENCES lecturers(id) ON DELETE SET NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  effective_from DATE NOT NULL,
  effective_until DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_time > start_time),
  CHECK (effective_until >= effective_from)
);

-- 8. Attendance Sessions
CREATE TABLE attendance_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES schedules(id) ON DELETE SET NULL,
  classroom_id UUID REFERENCES classrooms(id) ON DELETE SET NULL,
  lecturer_id UUID NOT NULL REFERENCES lecturers(id) ON DELETE RESTRICT,
  title VARCHAR(180) NOT NULL,
  method VARCHAR(24) NOT NULL DEFAULT 'qr' CHECK (method IN ('qr', 'manual', 'nfc')),
  status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  opened_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  qr_secret TEXT NOT NULL,
  qr_rotation_seconds INTEGER NOT NULL DEFAULT 30 CHECK (qr_rotation_seconds BETWEEN 10 AND 300),
  location_required BOOLEAN NOT NULL DEFAULT FALSE,
  center_lat DOUBLE PRECISION,
  center_lng DOUBLE PRECISION,
  geofence_radius_meters INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Attendance Records (strict unique constraint prevents duplicate check-ins)
CREATE TABLE attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  attendance_session_id UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status VARCHAR(24) NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  method VARCHAR(24) NOT NULL CHECK (method IN ('qr', 'manual', 'nfc', 'offline_sync')),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  client_idempotency_key VARCHAR(128),
  distance_meters NUMERIC(10,2),
  location_verified BOOLEAN,
  recorded_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  correction_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attendance_session_id, student_id),
  UNIQUE (institution_id, client_idempotency_key)
);

-- 10. Employee Shift Attendance (HR / Manager workflow)
CREATE TABLE employee_attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date DATE NOT NULL,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(24) NOT NULL CHECK (status IN ('present', 'late', 'absent', 'on_leave')),
  minutes_late INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  UNIQUE (employee_id, work_date)
);

-- 11. Correction Requests
CREATE TABLE correction_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  attendance_record_id UUID REFERENCES attendance_records(id) ON DELETE SET NULL,
  attendance_session_id UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  requested_status VARCHAR(24) NOT NULL CHECK (requested_status IN ('present', 'late', 'excused')),
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);

-- 12. Notifications
CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(48) NOT NULL,
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. Immutable Audit Logs
CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role VARCHAR(32) NOT NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  reason TEXT,
  before_json JSONB,
  after_json JSONB,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Performance indexes
CREATE INDEX idx_users_institution ON users(institution_id);
CREATE INDEX idx_enrollments_student ON enrollments(student_id);
CREATE INDEX idx_enrollments_course ON enrollments(course_id);
CREATE INDEX idx_sessions_course_status ON attendance_sessions(course_id, status);
CREATE INDEX idx_records_student_course ON attendance_records(student_id, course_id);
CREATE INDEX idx_records_session ON attendance_records(attendance_session_id);
CREATE INDEX idx_corrections_status ON correction_requests(institution_id, status);
CREATE INDEX idx_notifications_user_unread ON notifications(user_id, read_at);
CREATE INDEX idx_audit_logs_institution_time ON audit_logs(institution_id, created_at DESC);
