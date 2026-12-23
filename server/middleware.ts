import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { PERMISSIONS_BY_ROLE, type PublicUser, type UserRole } from './types.ts';
import { sanitizeUser, verifyAccessToken } from './security.ts';
import { ApiError, store } from './store.ts';

export interface AuthenticatedRequest extends Request {
  auth?: {
    user: PublicUser;
    institutionId: string;
    role: UserRole;
  };
}

function getAllowedOrigins(): Set<string> {
  const set = new Set<string>();
  const appUrl = process.env.APP_URL;
  if (appUrl) {
    try {
      set.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }
  const extra = process.env.SMARTATTEND_ALLOWED_ORIGINS || '';
  for (const part of extra.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      set.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed origin entries
    }
  }
  return set;
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  next();
}

export function strictCors(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  const allowed = getAllowedOrigins();
  const host = req.headers['x-forwarded-host'] || req.headers.host;

  let isAllowed = false;
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.host;
      if (allowed.has(origin) || (typeof host === 'string' && originHost === host)) {
        isAllowed = true;
      } else if (
        process.env.NODE_ENV !== 'production' &&
        (originUrl.hostname === 'localhost' || originUrl.hostname === '127.0.0.1')
      ) {
        isAllowed = true;
      }
    } catch {
      isAllowed = false;
    }
  }

  if (isAllowed && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Idempotency-Key, X-Requested-With'
    );
    res.setHeader('Access-Control-Max-Age', '600');
  }

  if (req.method === 'OPTIONS') {
    res.status(isAllowed || !origin ? 204 : 403).end();
    return;
  }
  next();
}

export function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next(new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization Bearer token.'));
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifyAccessToken(token);
  if (!payload) {
    next(new ApiError(401, 'TOKEN_INVALID', 'Access token is invalid or expired.'));
    return;
  }
  const user = store.db.users.find((u) => u.id === payload.sub && u.institution_id === payload.inst);
  if (!user || user.status !== 'active') {
    next(new ApiError(401, 'ACCOUNT_INACTIVE', 'Account not found or no longer active.'));
    return;
  }
  req.auth = {
    user: sanitizeUser(user),
    institutionId: user.institution_id,
    role: user.role,
  };
  next();
}

export function requireRoles(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'));
      return;
    }
    if (!roles.includes(req.auth.role)) {
      next(
        new ApiError(
          403,
          'FORBIDDEN',
          `Role '${req.auth.role}' is not authorized to perform this action.`
        )
      );
      return;
    }
    next();
  };
}

export function hasPermission(role: UserRole, permission: string): boolean {
  return PERMISSIONS_BY_ROLE[role]?.has(permission) ?? false;
}

export function requirePermission(permission: string) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'));
      return;
    }
    if (!hasPermission(req.auth.role, permission)) {
      next(new ApiError(403, 'FORBIDDEN', `Missing required permission '${permission}'.`));
      return;
    }
    next();
  };
}

export function parseBody<T extends ZodTypeAny>(schema: T, body: unknown): T['_output'] {
  return schema.parse(body);
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ApiError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload.',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
    return;
  }

  if (err instanceof SyntaxError && 'body' in (err as unknown as Record<string, unknown>)) {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
      },
    });
    return;
  }

  console.error('Unhandled backend error:', err);
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });
}

// Simple per-IP in-memory rate limiter for auth endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimitAuth(maxRequests = 40, windowMs = 60_000) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const key = `${getClientIp(req)}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'));
      return;
    }
    next();
  };
}
