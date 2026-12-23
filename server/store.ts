import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditLog,
  NotificationRecord,
  SmartAttendDatabase,
  UserRole,
} from './types.ts';
import { newId, nowUtcIso } from './security.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.resolve(DATA_DIR, 'smartattend.json');
const TEMP_FILE = path.resolve(DATA_DIR, 'smartattend.json.tmp');

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function createEmptyDatabase(): SmartAttendDatabase {
  return {
    schema_version: 1,
    institutions: [],
    users: [],
    refresh_tokens: [],
    faculties: [],
    departments: [],
    students: [],
    lecturers: [],
    employees: [],
    courses: [],
    enrollments: [],
    classrooms: [],
    schedules: [],
    attendance_sessions: [],
    attendance_records: [],
    employee_attendance: [],
    correction_requests: [],
    notifications: [],
    audit_logs: [],
  };
}

class SmartAttendStore {
  private data: SmartAttendDatabase;
  public readonly events = new EventEmitter();

  constructor() {
    this.events.setMaxListeners(100);
    this.data = this.load();
  }

  private load(): SmartAttendDatabase {
    try {
      if (!fs.existsSync(DATA_FILE)) {
        return createEmptyDatabase();
      }
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SmartAttendDatabase>;
      const base = createEmptyDatabase();
      return { ...base, ...parsed };
    } catch (error) {
      console.error('Failed to load SmartAttend data file; starting with clean state.', error);
      return createEmptyDatabase();
    }
  }

  public get db(): SmartAttendDatabase {
    return this.data;
  }

  public save(): void {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    const serialized = JSON.stringify(this.data, null, 2);
    fs.writeFileSync(TEMP_FILE, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(TEMP_FILE, DATA_FILE);
  }

  public hasAnyAdmin(): boolean {
    return this.data.users.some((u) => u.role === 'administrator' && u.status === 'active');
  }

  public ensureDefaultInstitution(): SmartAttendDatabase['institutions'][number] {
    if (this.data.institutions.length > 0) {
      return this.data.institutions[0];
    }
    const now = nowUtcIso();
    const inst = {
      id: newId(),
      name: 'SmartAttend Demo University',
      code: 'SAU',
      domain: 'smartattend.edu',
      timezone: 'UTC',
      default_language: 'en',
      supported_languages: ['en', 'am', 'fr', 'ar'],
      date_format: 'YYYY-MM-DD',
      academic_calendar: 'semester',
      attendance_threshold_pct: 75,
      late_weight: 0.5,
      qr_ttl_seconds: 30,
      location_check_enabled: false,
      created_at: now,
      updated_at: now,
    };
    this.data.institutions.push(inst);
    this.save();
    return inst;
  }

  public appendAudit(params: {
    institution_id: string;
    actor_user_id: string | null;
    actor_role: UserRole | 'system';
    action: string;
    entity_type: string;
    entity_id: string;
    reason?: string | null;
    before_json?: Record<string, unknown> | null;
    after_json?: Record<string, unknown> | null;
    ip_address?: string | null;
  }): AuditLog {
    const entry: AuditLog = {
      id: newId(),
      institution_id: params.institution_id,
      actor_user_id: params.actor_user_id,
      actor_role: params.actor_role,
      action: params.action,
      entity_type: params.entity_type,
      entity_id: params.entity_id,
      reason: params.reason ?? null,
      before_json: params.before_json ?? null,
      after_json: params.after_json ?? null,
      ip_address: params.ip_address ?? null,
      created_at: nowUtcIso(),
    };
    this.data.audit_logs.unshift(entry);
    // Keep up to 10,000 recent audit records in local JSON persistence
    if (this.data.audit_logs.length > 10000) {
      this.data.audit_logs.length = 10000;
    }
    return entry;
  }

  public pushNotification(params: {
    institution_id: string;
    user_id: string;
    type: string;
    title: string;
    message: string;
    metadata_json?: Record<string, unknown>;
  }): NotificationRecord {
    const notif: NotificationRecord = {
      id: newId(),
      institution_id: params.institution_id,
      user_id: params.user_id,
      type: params.type,
      title: params.title,
      message: params.message,
      metadata_json: params.metadata_json ?? {},
      read_at: null,
      created_at: nowUtcIso(),
    };
    this.data.notifications.unshift(notif);
    if (this.data.notifications.length > 10000) {
      this.data.notifications.length = 10000;
    }
    return notif;
  }

  public emitSessionEvent(sessionId: string, event: { type: string; payload: Record<string, unknown> }): void {
    this.events.emit(`session:${sessionId}`, {
      ...event,
      timestamp: nowUtcIso(),
    });
  }
}

export const store = new SmartAttendStore();
