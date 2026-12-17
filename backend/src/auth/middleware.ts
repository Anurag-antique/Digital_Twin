import { Request, Response, NextFunction } from 'express';
import { verifySessionToken } from './crypto.ts';
import type { DemoSessionManager, EnvironmentContext } from '../db/demoSessionManager.ts';

export interface AuthContext {
  userId: number;
  orgId: number;
  orgName: string;
  orgType: 'hospital' | 'blood_bank';
  email: string;
  fullName: string;
  env: 'official' | 'demo';
  demoSessionId?: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      envCtx?: EnvironmentContext;
      isDemo?: boolean;
    }
  }
}

export const OFFICIAL_COOKIE_NAME = 'hsc_dt_session';
export const DEMO_COOKIE_NAME = 'hsc_dt_demo_session';
export const SESSION_COOKIE_NAME = OFFICIAL_COOKIE_NAME;

export function parseCookies(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

export function extractTokenFromRequest(
  req: Request,
  preferredEnv?: 'official' | 'demo'
): { token: string | null; viaCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return { token: authHeader.slice(7).trim(), viaCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  const envHint = preferredEnv || (req.headers['x-hsc-env'] === 'demo' ? 'demo' : 'official');
  const cookieName = envHint === 'demo' ? DEMO_COOKIE_NAME : OFFICIAL_COOKIE_NAME;
  if (cookies[cookieName]) {
    return { token: cookies[cookieName], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

export function createAuthMiddleware(
  officialCtx: EnvironmentContext,
  demoManager: DemoSessionManager,
  options?: { requiredEnv?: 'official' | 'demo' }
) {
  return function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const { token, viaCookie } = extractTokenFromRequest(req, options?.requiredEnv);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    // CSRF guard for cookie-authenticated state-changing requests
    if (viaCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin;
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const allowedCorsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const originMatchesHost =
        typeof origin === 'string' &&
        ((typeof host === 'string' &&
          (origin.endsWith(`://${host}`) || origin === `http://${host}` || origin === `https://${host}`)) ||
          allowedCorsOrigins.includes(origin));
      if (requestedWith !== 'HSC-DigitalTwin' && !originMatchesHost) {
        res.status(403).json({ error: 'CSRF validation failed for session request.' });
        return;
      }
    }

    const payload = verifySessionToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return;
    }

    if (options?.requiredEnv && payload.env !== options.requiredEnv) {
      res.status(403).json({ error: 'Session environment mismatch.' });
      return;
    }

    let targetCtx: EnvironmentContext;
    if (payload.env === 'demo') {
      if (!payload.demoSessionId) {
        res.status(401).json({ error: 'Invalid demo session token.' });
        return;
      }
      const demoSession = demoManager.getSession(payload.demoSessionId);
      if (!demoSession) {
        res.status(401).json({ error: 'Demo session has expired or been reset.' });
        return;
      }
      targetCtx = demoSession;
    } else {
      targetCtx = officialCtx;
    }

    // Always derive authoritative organization identity and verification state from the target DB
    const row = targetCtx.db
      .prepare(`
        SELECT u.id as user_id, u.email, u.full_name, u.is_active,
               o.id as org_id, o.name as org_name, o.org_type, o.verification_status, o.is_synthetic
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
        WHERE u.id = ? AND o.id = ?
      `)
      .get(payload.userId, payload.orgId) as
      | {
          user_id: number;
          email: string;
          full_name: string;
          is_active: number;
          org_id: number;
          org_name: string;
          org_type: 'hospital' | 'blood_bank';
          verification_status: string;
          is_synthetic: number;
        }
      | undefined;

    if (!row || row.is_active !== 1) {
      res.status(401).json({ error: 'User account is inactive or missing.' });
      return;
    }

    if (payload.env === 'official' && row.is_synthetic === 1) {
      res.status(403).json({ error: 'Synthetic demonstration accounts cannot access the official environment.' });
      return;
    }

    if (row.verification_status !== 'verified') {
      res.status(403).json({
        error: 'Organization verification pending. Access is restricted until activated.',
        verification_status: row.verification_status,
      });
      return;
    }

    req.envCtx = targetCtx;
    req.isDemo = payload.env === 'demo';
    req.auth = {
      userId: row.user_id,
      orgId: row.org_id,
      orgName: row.org_name,
      orgType: row.org_type,
      email: row.email,
      fullName: row.full_name,
      env: payload.env,
      demoSessionId: payload.demoSessionId,
    };
    next();
  };
}

export function setSessionCookie(
  res: Response,
  req: Request,
  token: string,
  cookieName = OFFICIAL_COOKIE_NAME
): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  if (isHttps) {
    res.append(
      'Set-Cookie',
      `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=86400`
    );
  } else {
    res.append(
      'Set-Cookie',
      `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
    );
  }
}

export function clearSessionCookie(
  res: Response,
  req: Request,
  cookieName = OFFICIAL_COOKIE_NAME
): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  if (isHttps) {
    res.append(
      'Set-Cookie',
      `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
    );
  } else {
    res.append(
      'Set-Cookie',
      `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    );
  }
}
