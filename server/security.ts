import crypto from 'node:crypto';
import type { AccessTokenPayload, AttendanceSession, PublicAttendanceSession, PublicUser, UserRecord } from './types.ts';

// Session token signing key: reads process.env.JWT_SECRET if set, otherwise generates a strong ephemeral CSPRNG key in memory.
const ACCESS_TOKEN_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
  ? process.env.JWT_SECRET.trim()
  : crypto.randomBytes(32).toString('hex');

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_DAYS = 14;

export function newId(): string {
  return crypto.randomUUID();
}

export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function newQrSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// Password hashing using Node built-in scrypt with per-user 16-byte random salt
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, originalHex] = parts;
  if (!salt || !originalHex) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Still run a dummy equal-length compare to reduce timing variance
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// Base64url helpers for compact signed tokens (no external JWT dependency issues)
function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signAccessToken(payload: Omit<AccessTokenPayload, 'iat' | 'exp'>): {
  access_token: string;
  expires_in: number;
  expires_at: string;
} {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
  const fullPayload: AccessTokenPayload = { ...payload, iat, exp };
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const sig = crypto
    .createHmac('sha256', ACCESS_TOKEN_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return {
    access_token: `${header}.${body}.${sig}`,
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    expires_at: new Date(exp * 1000).toISOString(),
  };
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  if (!header || !body || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', ACCESS_TOKEN_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');

  if (!safeCompareStrings(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as AccessTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed.sub || !parsed.inst || !parsed.role || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= nowSec) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function generateOpaqueRefreshToken(): { raw: string; hash: string; expires_at: string } {
  const raw = `sa_rt_${crypto.randomBytes(32).toString('base64url')}`;
  const hash = hashToken(raw);
  const expires_at = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return { raw, hash, expires_at };
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

// Dynamic rotating QR tokens — contain NO student or sensitive personal data.
// Format: sa1.<sessionId>.<slot>.<expEpoch>.<hmacBase64Url>
export interface GeneratedQrToken {
  qr_token: string;
  session_id: string;
  slot: number;
  issued_at: string;
  expires_at: string;
  rotation_seconds: number;
  seconds_remaining: number;
}

export function generateQrToken(session: AttendanceSession, nowMs: number = Date.now()): GeneratedQrToken {
  const rot = Math.max(10, Math.min(300, session.qr_rotation_seconds || 30));
  const nowSec = Math.floor(nowMs / 1000);
  const slot = Math.floor(nowSec / rot);
  const slotExpSec = (slot + 1) * rot;
  const sessionExpSec = session.expires_at ? Math.floor(new Date(session.expires_at).getTime() / 1000) : slotExpSec;
  const expSec = Math.min(slotExpSec, sessionExpSec);

  const payload = `sa1.${session.id}.${slot}.${expSec}`;
  const signature = crypto
    .createHmac('sha256', session.qr_secret)
    .update(payload)
    .digest('base64url')
    .slice(0, 24);

  return {
    qr_token: `${payload}.${signature}`,
    session_id: session.id,
    slot,
    issued_at: new Date(nowSec * 1000).toISOString(),
    expires_at: new Date(expSec * 1000).toISOString(),
    rotation_seconds: rot,
    seconds_remaining: Math.max(0, expSec - nowSec),
  };
}

export interface QrTokenVerificationResult {
  valid: boolean;
  reason?: string;
  session_id?: string;
  slot?: number;
  expires_at?: string;
}

export function parseQrTokenSessionId(qrToken: string): string | null {
  const parts = qrToken.trim().split('.');
  if (parts.length !== 5 || parts[0] !== 'sa1') return null;
  return parts[1] || null;
}

export function verifyQrTokenForSession(
  qrToken: string,
  session: AttendanceSession,
  nowMs: number = Date.now()
): QrTokenVerificationResult {
  const parts = qrToken.trim().split('.');
  if (parts.length !== 5 || parts[0] !== 'sa1') {
    return { valid: false, reason: 'Malformed QR token format.' };
  }
  const [, sid, slotStr, expStr, sig] = parts;
  if (sid !== session.id) {
    return { valid: false, reason: 'QR token does not match this attendance session.' };
  }
  const slot = Number(slotStr);
  const expSec = Number(expStr);
  if (!Number.isInteger(slot) || !Number.isInteger(expSec)) {
    return { valid: false, reason: 'Invalid QR token metadata.' };
  }

  const payload = `sa1.${sid}.${slot}.${expSec}`;
  const expectedSig = crypto
    .createHmac('sha256', session.qr_secret)
    .update(payload)
    .digest('base64url')
    .slice(0, 24);

  if (!safeCompareStrings(sig, expectedSig)) {
    return { valid: false, reason: 'Invalid QR token signature.' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (expSec < nowSec) {
    return { valid: false, reason: 'QR token has expired. Please scan the latest displayed code.' };
  }

  if (session.expires_at && new Date(session.expires_at).getTime() < nowMs) {
    return { valid: false, reason: 'Attendance session window has expired.' };
  }

  const rot = Math.max(10, Math.min(300, session.qr_rotation_seconds || 30));
  const currentSlot = Math.floor(nowSec / rot);
  if (Math.abs(currentSlot - slot) > 1) {
    return { valid: false, reason: 'QR token rotation slot is no longer active.' };
  }

  return {
    valid: true,
    session_id: sid,
    slot,
    expires_at: new Date(expSec * 1000).toISOString(),
  };
}

// Haversine distance (meters) for optional transparent geofence verification
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function sanitizeUser(user: UserRecord): PublicUser {
  const { password_hash: _pw, ...pub } = user;
  return pub;
}

export function sanitizeSession(session: AttendanceSession): PublicAttendanceSession {
  const { qr_secret: _secret, ...pub } = session;
  return pub;
}

// Neutralize CSV formula injection (Excel/Sheets safety)
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
