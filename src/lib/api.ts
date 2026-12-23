export type UserRole = 'student' | 'lecturer' | 'administrator' | 'hr_manager';

export interface AuthUser {
  id: string;
  institution_id: string;
  email: string;
  full_name: string;
  role: UserRole;
  status: string;
  language: string;
  timezone: string;
}

export interface InstitutionInfo {
  id: string;
  name: string;
  code: string;
  domain: string | null;
  timezone: string;
  default_language: string;
  supported_languages: string[];
  attendance_threshold_pct: number;
  late_weight: number;
  qr_ttl_seconds: number;
  location_check_enabled: boolean;
}

export interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_at: string;
  user: AuthUser;
  institution: InstitutionInfo | null;
  profile: {
    student: { id: string; student_number: string; program: string; year_level: number } | null;
    lecturer: { id: string; staff_number: string; title: string } | null;
    employee: { id: string; employee_number: string; job_title: string; shift_name: string } | null;
  };
  permissions: string[];
}

export interface SetupStatus {
  admin_initialized: boolean;
  env_passcode_configured: boolean;
  institution_count: number;
  default_institution_code: string;
  has_sample_data: boolean;
  bootstrap_open: boolean;
}

export interface ApiCallResult<T = unknown> {
  ok: boolean;
  status: number;
  durationMs: number;
  data: T;
  rawText: string;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<ApiCallResult<T>> {
  const start = performance.now();
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(path.startsWith('/api') ? path : `/api/v1${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const durationMs = Math.round(performance.now() - start);
  const rawText = await res.text();
  let data: unknown = rawText;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = rawText;
  }

  return {
    ok: res.ok,
    status: res.status,
    durationMs,
    data: data as T,
    rawText,
  };
}

export async function downloadAuthenticatedCsv(
  path: string,
  token: string,
  fallbackFilename: string
): Promise<boolean> {
  const res = await fetch(path.startsWith('/api') ? path : `/api/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return false;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

export function extractErrorMessage(data: unknown, fallback = 'Request failed.'): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const err = (data as { error?: { message?: string } }).error;
    if (err?.message) return err.message;
  }
  return fallback;
}
