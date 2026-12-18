import crypto from 'crypto';
import express, { Request, Response } from 'express';
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../auth/crypto.ts';
import {
  clearSessionCookie,
  createAuthMiddleware,
  DEMO_COOKIE_NAME,
  extractTokenFromRequest,
  OFFICIAL_COOKIE_NAME,
  setSessionCookie,
} from '../auth/middleware.ts';
import { getConfiguredMaintenanceKey, getVerificationMode } from '../auth/verification.ts';
import { evaluateInventoryAlerts, recordAuditLog } from '../engines/notificationEngine.ts';
import {
  getOrganizationSurplusListings,
  PendingConfirmationError,
  upsertOrUpdateSurplusListing,
  withdrawSurplusListing,
} from '../engines/surplusService.ts';
import { DEMO_HOSPITAL_ACCOUNTS } from '../db/seed.ts';
import { GeocodingRateLimitError, GeocodingService } from '../services/geocoding.ts';
import { validateIndiaCoordinates } from '../services/indiaBoundary.ts';
import {
  isPinConsistentWithState,
  isValidIndianStateOrUT,
  normalizeIndianPhone,
  validateIndianPinCode,
} from '../../../shared/india.ts';
import type { DemoSessionManager, EnvironmentContext } from '../db/demoSessionManager.ts';

// Simple in-memory rate limiters
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const demoSessionAttempts = new Map<string, { count: number; resetAt: number }>();
const geocodeAttempts = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(map: Map<string, { count: number; resetAt: number }>, key: string, max: number): boolean {
  const now = Date.now();
  const rec = map.get(key);
  if (!rec || rec.resetAt < now) {
    map.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (rec.count >= max) return false;
  rec.count += 1;
  return true;
}

function checkLoginRateLimit(key: string): boolean {
  return checkRateLimit(loginAttempts, key, 25);
}

function checkDemoRateLimit(key: string): boolean {
  return checkRateLimit(demoSessionAttempts, key, 30);
}

function checkGeocodeRateLimit(key: string): boolean {
  return checkRateLimit(geocodeAttempts, key, 15);
}

function parseCoordinate(value: unknown, min: number, max: number): number | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

export function createApiRouter(
  officialCtx: EnvironmentContext,
  demoManager: DemoSessionManager,
  services?: {
    geocodingService?: GeocodingService;
  }
) {
  const router = express.Router();
  const geocodingService = services?.geocodingService || new GeocodingService();
  const requireAuth = createAuthMiddleware(officialCtx, demoManager);
  const requireOfficialAuth = createAuthMiddleware(officialCtx, demoManager, { requiredEnv: 'official' });
  const requireDemoAuth = createAuthMiddleware(officialCtx, demoManager, { requiredEnv: 'demo' });

  // Healthcheck
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', runtime: 'express-sqlite', timestamp: new Date().toISOString() });
  });

  // Safe public auth configuration (never exposes secrets or keys)
  router.get('/public/auth-config', (_req: Request, res: Response) => {
    res.json({ verificationMode: getVerificationMode() });
  });

  // Public demo organizations list (no credentials or passwords exposed)
  router.get('/demo/organizations', (_req: Request, res: Response) => {
    res.json({
      organizations: DEMO_HOSPITAL_ACCOUNTS,
      note: 'Pre-verified synthetic organizations for isolated, temporary demonstration sessions.',
    });
  });

  // Backward-compatible alias
  router.get('/public/demo-accounts', (_req: Request, res: Response) => {
    res.json({
      accounts: DEMO_HOSPITAL_ACCOUNTS,
      organizations: DEMO_HOSPITAL_ACCOUNTS,
      note: 'Pre-verified synthetic organizations for isolated, temporary demonstration sessions.',
    });
  });

  // Initialize a fresh, isolated in-memory demo session
  router.post('/demo/session', (req: Request, res: Response) => {
    const ipKey = req.ip || 'local';
    if (!checkDemoRateLimit(ipKey)) {
      res.status(429).json({ error: 'Too many demo session requests. Please wait a minute.' });
      return;
    }

    const requestedEmail = String(req.body?.orgEmail || 'ops@metrogeneral.org')
      .trim()
      .toLowerCase();

    const isApproved = DEMO_HOSPITAL_ACCOUNTS.some((acc) => acc.email.toLowerCase() === requestedEmail);
    if (!isApproved) {
      res.status(400).json({ error: 'Selected organization is not an approved synthetic demonstration facility.' });
      return;
    }

    let session;
    try {
      session = demoManager.createSession();
    } catch (err) {
      res.status(503).json({ error: (err as Error).message || 'Unable to initialize demonstration session.' });
      return;
    }

    const row = session.db
      .prepare(`
        SELECT u.id as user_id, u.email, u.full_name, u.role_title, u.is_active,
               o.id as org_id, o.name as org_name, o.org_type, o.verification_status,
               o.city, o.state, o.sharing_level
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
        WHERE u.email = ? AND o.is_synthetic = 1 AND o.verification_status = 'verified'
      `)
      .get(requestedEmail) as
      | {
          user_id: number;
          email: string;
          full_name: string;
          role_title: string;
          is_active: number;
          org_id: number;
          org_name: string;
          org_type: 'hospital' | 'blood_bank';
          verification_status: string;
          city: string;
          state: string;
          sharing_level: string;
        }
      | undefined;

    if (!row || row.is_active !== 1) {
      demoManager.destroySession(session.sessionId);
      res.status(404).json({ error: 'Synthetic demonstration organization not found.' });
      return;
    }

    const token = signSessionToken({
      userId: row.user_id,
      orgId: row.org_id,
      email: row.email,
      env: 'demo',
      demoSessionId: session.sessionId,
    });

    setSessionCookie(res, req, token, DEMO_COOKIE_NAME);
    recordAuditLog(session.db, row.org_id, row.user_id, 'demo_session_started', 'organization', row.org_id, {
      demoSessionId: session.sessionId,
      email: row.email,
    });

    res.status(201).json({
      token,
      sessionId: session.sessionId,
      env: 'demo',
      user: {
        id: row.user_id,
        email: row.email,
        fullName: row.full_name,
        roleTitle: row.role_title,
      },
      organization: {
        id: row.org_id,
        name: row.org_name,
        orgType: row.org_type,
        city: row.city,
        state: row.state,
        verificationStatus: row.verification_status,
        sharingLevel: row.sharing_level,
      },
    });
  });

  // Switch synthetic organization within the SAME temporary demo session
  router.post('/demo/switch', requireDemoAuth, (req: Request, res: Response) => {
    const demoSession = req.envCtx!;
    const targetEmail = String(req.body?.orgEmail || '')
      .trim()
      .toLowerCase();

    const isApproved = DEMO_HOSPITAL_ACCOUNTS.some((acc) => acc.email.toLowerCase() === targetEmail);
    if (!isApproved) {
      res.status(400).json({ error: 'Selected organization is not an approved synthetic demonstration facility.' });
      return;
    }

    const row = demoSession.db
      .prepare(`
        SELECT u.id as user_id, u.email, u.full_name, u.role_title, u.is_active,
               o.id as org_id, o.name as org_name, o.org_type, o.verification_status,
               o.city, o.state, o.sharing_level
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
        WHERE u.email = ? AND o.is_synthetic = 1 AND o.verification_status = 'verified'
      `)
      .get(targetEmail) as
      | {
          user_id: number;
          email: string;
          full_name: string;
          role_title: string;
          is_active: number;
          org_id: number;
          org_name: string;
          org_type: 'hospital' | 'blood_bank';
          verification_status: string;
          city: string;
          state: string;
          sharing_level: string;
        }
      | undefined;

    if (!row || row.is_active !== 1) {
      res.status(404).json({ error: 'Target synthetic organization not found in demo session.' });
      return;
    }

    const token = signSessionToken({
      userId: row.user_id,
      orgId: row.org_id,
      email: row.email,
      env: 'demo',
      demoSessionId: req.auth!.demoSessionId!,
    });

    setSessionCookie(res, req, token, DEMO_COOKIE_NAME);
    recordAuditLog(demoSession.db, row.org_id, row.user_id, 'demo_org_switched', 'organization', row.org_id, {
      fromOrgId: req.auth!.orgId,
      toOrgId: row.org_id,
    });

    res.json({
      token,
      sessionId: req.auth!.demoSessionId,
      env: 'demo',
      user: {
        id: row.user_id,
        email: row.email,
        fullName: row.full_name,
        roleTitle: row.role_title,
      },
      organization: {
        id: row.org_id,
        name: row.org_name,
        orgType: row.org_type,
        city: row.city,
        state: row.state,
        verificationStatus: row.verification_status,
        sharingLevel: row.sharing_level,
      },
    });
  });

  // Reset Demo: destroys the old session (invalidating old tokens & WS) and initializes a fresh one
  router.post('/demo/reset', requireDemoAuth, (req: Request, res: Response) => {
    const oldSessionId = req.auth!.demoSessionId!;
    const targetEmail = String(req.body?.orgEmail || req.auth!.email || 'ops@metrogeneral.org')
      .trim()
      .toLowerCase();

    const isApproved = DEMO_HOSPITAL_ACCOUNTS.some((acc) => acc.email.toLowerCase() === targetEmail);
    const effectiveEmail = isApproved ? targetEmail : 'ops@metrogeneral.org';

    demoManager.destroySession(oldSessionId);
    const newSession = demoManager.createSession();

    const row = newSession.db
      .prepare(`
        SELECT u.id as user_id, u.email, u.full_name, u.role_title, u.is_active,
               o.id as org_id, o.name as org_name, o.org_type, o.verification_status,
               o.city, o.state, o.sharing_level
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
        WHERE u.email = ? AND o.is_synthetic = 1 AND o.verification_status = 'verified'
      `)
      .get(effectiveEmail) as {
      user_id: number;
      email: string;
      full_name: string;
      role_title: string;
      is_active: number;
      org_id: number;
      org_name: string;
      org_type: 'hospital' | 'blood_bank';
      verification_status: string;
      city: string;
      state: string;
      sharing_level: string;
    };

    const token = signSessionToken({
      userId: row.user_id,
      orgId: row.org_id,
      email: row.email,
      env: 'demo',
      demoSessionId: newSession.sessionId,
    });

    setSessionCookie(res, req, token, DEMO_COOKIE_NAME);
    recordAuditLog(newSession.db, row.org_id, row.user_id, 'demo_session_reset', 'organization', row.org_id, {
      previousSessionId: oldSessionId,
      newSessionId: newSession.sessionId,
    });

    res.json({
      token,
      sessionId: newSession.sessionId,
      env: 'demo',
      user: {
        id: row.user_id,
        email: row.email,
        fullName: row.full_name,
        roleTitle: row.role_title,
      },
      organization: {
        id: row.org_id,
        name: row.org_name,
        orgType: row.org_type,
        city: row.city,
        state: row.state,
        verificationStatus: row.verification_status,
        sharingLevel: row.sharing_level,
      },
    });
  });

  // Exit Demo: explicitly destroys the demo session and clears demo cookie
  router.post('/demo/exit', (req: Request, res: Response) => {
    const { token } = extractTokenFromRequest(req, 'demo');
    if (token) {
      const payload = verifySessionToken(token);
      if (payload?.env === 'demo' && payload.demoSessionId) {
        demoManager.destroySession(payload.demoSessionId);
      }
    }
    clearSessionCookie(res, req, DEMO_COOKIE_NAME);
    res.json({ ok: true });
  });

  // Configurable, rate-limited India address geocoding
  router.post('/public/geocode', async (req: Request, res: Response) => {
    const ipKey = req.ip || 'local';
    if (!checkGeocodeRateLimit(ipKey)) {
      res.status(429).json({ error: 'Too many geocoding requests. Please wait a minute or place the pin manually.' });
      return;
    }

    const { orgName, streetAddress, city, state, pinCode } = req.body || {};
    if (!streetAddress || !city || !state || !pinCode) {
      res.status(400).json({ error: 'Street address, city/town/village, state/UT, and PIN code are required.' });
      return;
    }
    if (!isValidIndianStateOrUT(String(state))) {
      res.status(400).json({ error: 'Please select a valid Indian State or Union Territory.' });
      return;
    }
    if (!validateIndianPinCode(String(pinCode))) {
      res.status(400).json({ error: 'Please enter a valid 6-digit Indian PIN code.' });
      return;
    }

    try {
      const result = await geocodingService.searchIndiaAddress({
        orgName: orgName ? String(orgName) : undefined,
        streetAddress: String(streetAddress),
        city: String(city),
        state: String(state),
        pinCode: String(pinCode),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof GeocodingRateLimitError) {
        res.status(429).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: (err as Error).message || 'Geocoding service is currently unavailable.' });
    }
  });

  // Public registration (official database only; verification depends on MAINTENANCE_ACTIVATION_KEY)
  router.post('/auth/register', (req: Request, res: Response) => {
    try {
      const verificationMode = getVerificationMode();
      if (verificationMode === 'unavailable') {
        res.status(503).json({
          error: 'Organization registration is unavailable because administrative verification is not configured on this server.',
        });
        return;
      }

      const targetVerificationStatus = verificationMode === 'automatic' ? 'verified' : 'unverified';

      const {
        orgName,
        orgType,
        registrationIdentifier,
        city,
        state,
        address,
        pinCode,
        latitude,
        longitude,
        locationMethod,
        locationConfirmed,
        locationAccuracyM,
        geocodedState,
        geocodedPinCode,
        representativeName,
        contactPerson,
        contactPhone,
        email,
        password,
        fullName,
      } = req.body || {};

      const resolvedRepName = String(representativeName || fullName || contactPerson || '').trim();

      if (
        !orgName ||
        !['hospital', 'blood_bank'].includes(orgType) ||
        !registrationIdentifier ||
        !city ||
        !state ||
        !address ||
        !pinCode ||
        !resolvedRepName ||
        !contactPhone
      ) {
        res.status(400).json({ error: 'All organization, address, and representative fields are required.' });
        return;
      }

      const cleanState = String(state).trim();
      if (!isValidIndianStateOrUT(cleanState)) {
        res.status(400).json({ error: 'Please select a valid Indian State or Union Territory.' });
        return;
      }

      const cleanPinCode = String(pinCode).trim();
      if (!validateIndianPinCode(cleanPinCode)) {
        res.status(400).json({ error: 'Valid 6-digit Indian PIN code is required.' });
        return;
      }

      const normalizedPhone = normalizeIndianPhone(String(contactPhone));
      if (!normalizedPhone) {
        res.status(400).json({ error: 'Valid Indian mobile or landline phone number (+91) is required.' });
        return;
      }

      const lat = parseCoordinate(latitude, -90, 90);
      const lng = parseCoordinate(longitude, -180, 180);
      if (lat === null || lng === null) {
        res.status(400).json({ error: 'Valid geographical coordinates are required.' });
        return;
      }

      const boundary = validateIndiaCoordinates(lat, lng);
      if (!boundary.valid) {
        res.status(400).json({
          error: boundary.reason || 'Selected facility coordinates must be within India.',
        });
        return;
      }

      if (locationConfirmed !== true) {
        res.status(400).json({
          error: 'You must confirm that the marked location represents the actual healthcare facility.',
        });
        return;
      }

      const validLocationMethods = ['geocoded', 'manual_pin', 'browser_geolocation'];
      const cleanLocationMethod = validLocationMethods.includes(String(locationMethod))
        ? String(locationMethod)
        : 'manual_pin';

      const parsedAccuracy =
        locationAccuracyM !== undefined && locationAccuracyM !== null && Number.isFinite(Number(locationAccuracyM))
          ? Math.max(0, Number(locationAccuracyM))
          : null;

      if (!email || !password) {
        res.status(400).json({ error: 'Official email and password are required.' });
        return;
      }
      const cleanEmail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Valid email address is required.' });
        return;
      }
      if (String(password).length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters.' });
        return;
      }
      const passwordHash = hashPassword(String(password));

      // Compute independent administrative review flags (applicant confirmation never grants verification)
      const reviewReasons: string[] = [];
      if (boundary.ambiguousBoundary) {
        reviewReasons.push('Coordinates fall near an Indian border or coastal boundary buffer.');
      }
      if (!isPinConsistentWithState(cleanPinCode, cleanState)) {
        reviewReasons.push(`PIN code ${cleanPinCode} prefix does not typically match ${cleanState}.`);
      }
      if (geocodedState && String(geocodedState).trim().toLowerCase() !== cleanState.toLowerCase()) {
        reviewReasons.push(`Geocoded state (${geocodedState}) differs from selected state (${cleanState}).`);
      }
      if (geocodedPinCode && String(geocodedPinCode).trim() !== cleanPinCode) {
        reviewReasons.push(`Geocoded PIN (${geocodedPinCode}) differs from entered PIN (${cleanPinCode}).`);
      }
      if (parsedAccuracy !== null && parsedAccuracy > 1000) {
        reviewReasons.push(`Browser geolocation accuracy was low (${Math.round(parsedAccuracy)}m).`);
      }

      const locationReviewFlag = reviewReasons.length > 0 ? 1 : 0;
      const locationVerificationStatus = locationReviewFlag ? 'flagged' : 'unverified';
      const locationReviewNote = reviewReasons.length > 0 ? reviewReasons.join(' ') : null;

      const officialDb = officialCtx.db;

      const createTx = officialDb.transaction(() => {
        const dupEmail = officialDb.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail);
        if (dupEmail) throw new Error('An account with this email already exists.');

        const dupReg = officialDb
          .prepare(`SELECT id FROM organizations WHERE registration_identifier = ?`)
          .get(String(registrationIdentifier).trim());
        if (dupReg) throw new Error('Registration identifier is already registered.');

        const orgRes = officialDb
          .prepare(`
            INSERT INTO organizations (
              name, org_type, registration_identifier, city, state, address, pin_code, country,
              latitude, longitude, location_method, location_confirmed, location_verification_status,
              location_accuracy_m, location_review_flag, location_review_note,
              contact_person, contact_phone, contact_email, verification_status, is_synthetic
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'India', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 0)
          `)
          .run(
            String(orgName).trim(),
            orgType,
            String(registrationIdentifier).trim(),
            String(city).trim(),
            cleanState,
            String(address).trim(),
            cleanPinCode,
            lat,
            lng,
            cleanLocationMethod,
            locationVerificationStatus,
            parsedAccuracy,
            locationReviewFlag,
            locationReviewNote,
            resolvedRepName,
            normalizedPhone,
            cleanEmail,
            targetVerificationStatus
          );
        const orgId = Number(orgRes.lastInsertRowid);

        officialDb.prepare(`
          INSERT INTO users (organization_id, email, password_hash, full_name, role_title)
          VALUES (?, ?, ?, ?, 'Authorized Representative')
        `).run(orgId, cleanEmail, passwordHash, resolvedRepName);

        officialDb.prepare(`
          INSERT INTO forecasting_consents (organization_id, consented, notes)
          VALUES (?, 0, 'Consent not yet configured.')
        `).run(orgId);

        recordAuditLog(officialDb, orgId, null, 'organization_registered', 'organization', orgId, {
          verification_status: targetVerificationStatus,
          location_method: cleanLocationMethod,
          location_verification_status: locationVerificationStatus,
          location_review_flag: locationReviewFlag,
        });

        if (verificationMode === 'automatic') {
          recordAuditLog(officialDb, orgId, null, 'AUTO_VERIFIED_DEMO', 'organization', orgId, {
            verification_status: 'verified',
          });
        }

        return orgId;
      });

      const orgId = createTx();
      res.status(201).json({
        organizationId: orgId,
        verificationStatus: targetVerificationStatus,
        verificationMode,
        locationVerificationStatus,
        locationReviewFlag: Boolean(locationReviewFlag),
        message:
          verificationMode === 'automatic'
            ? 'Organization registered and automatically verified. You can sign in immediately.'
            : 'Organization registration submitted successfully. Your facility is currently pending administrative verification and will be enabled for sign-in once reviewed.',
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Restricted backend maintenance activation (official database only; blocked for demo sessions)
  router.post('/maintenance/activate-organization', (req: Request, res: Response) => {
    const { token } = extractTokenFromRequest(req);
    if (token) {
      const payload = verifySessionToken(token);
      if (payload?.env === 'demo') {
        res.status(403).json({ error: 'Demonstration sessions cannot access maintenance activation endpoints.' });
        return;
      }
    }
    if (req.headers['x-hsc-env'] === 'demo') {
      res.status(403).json({ error: 'Demonstration sessions cannot access maintenance activation endpoints.' });
      return;
    }

    const configuredKey = getConfiguredMaintenanceKey();
    if (!configuredKey) {
      if (process.env.NODE_ENV === 'production') {
        res.status(503).json({ error: 'Maintenance activation key is not configured on the server.' });
      } else {
        res.status(404).json({ error: 'Maintenance activation endpoint is disabled.' });
      }
      return;
    }
    const providedKey = String(req.headers['x-maintenance-key'] || '');
    const a = Buffer.from(configuredKey);
    const b = Buffer.from(providedKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid maintenance key.' });
      return;
    }

    const officialDb = officialCtx.db;
    const { organizationId, status } = req.body || {};
    const targetStatus = status === 'suspended' ? 'suspended' : 'verified';
    const info = officialDb
      .prepare(`UPDATE organizations SET verification_status = ? WHERE id = ? AND is_synthetic = 0`)
      .run(targetStatus, Number(organizationId));

    if (info.changes === 0) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    recordAuditLog(officialDb, Number(organizationId), null, 'maintenance_activation', 'organization', Number(organizationId), {
      verification_status: targetStatus,
    });
    res.json({ organizationId: Number(organizationId), verificationStatus: targetStatus });
  });

  // Official Login (blocks synthetic demo accounts)
  router.post('/auth/login', (req: Request, res: Response) => {
    const ipKey = req.ip || 'local';
    if (!checkLoginRateLimit(ipKey)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      return;
    }

    const { email, password } = req.body || {};
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const officialDb = officialCtx.db;
    const row = officialDb
      .prepare(`
        SELECT u.id as user_id, u.email, u.password_hash, u.full_name, u.role_title, u.is_active,
               o.id as org_id, o.name as org_name, o.org_type, o.verification_status,
               o.city, o.state, o.sharing_level, o.is_synthetic
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
        WHERE u.email = ?
      `)
      .get(cleanEmail) as
      | {
          user_id: number;
          email: string;
          password_hash: string;
          full_name: string;
          role_title: string;
          is_active: number;
          org_id: number;
          org_name: string;
          org_type: 'hospital' | 'blood_bank';
          verification_status: string;
          city: string;
          state: string;
          sharing_level: string;
          is_synthetic: number;
        }
      | undefined;

    if (!row) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.is_synthetic === 1) {
      res.status(403).json({
        error: 'Synthetic demonstration accounts cannot sign in to the official portal. Please use the Demonstration Environment.',
      });
      return;
    }

    if (!row.password_hash || row.password_hash.startsWith('!')) {
      res.status(403).json({
        error: 'Password authentication is not enabled for this account.',
      });
      return;
    }

    if (!verifyPassword(String(password), row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.is_active !== 1) {
      res.status(403).json({ error: 'User account is disabled.' });
      return;
    }

    if (row.verification_status !== 'verified') {
      res.status(403).json({
        error: `Organization "${row.org_name}" is currently ${row.verification_status}. Access requires administrative verification.`,
        verificationStatus: row.verification_status,
      });
      return;
    }

    officialDb.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(row.user_id);

    const token = signSessionToken({
      userId: row.user_id,
      orgId: row.org_id,
      email: row.email,
      env: 'official',
    });

    setSessionCookie(res, req, token, OFFICIAL_COOKIE_NAME);
    recordAuditLog(officialDb, row.org_id, row.user_id, 'user_login', 'user', row.user_id, { email: row.email });

    res.json({
      token,
      env: 'official',
      user: {
        id: row.user_id,
        email: row.email,
        fullName: row.full_name,
        roleTitle: row.role_title,
      },
      organization: {
        id: row.org_id,
        name: row.org_name,
        orgType: row.org_type,
        city: row.city,
        state: row.state,
        verificationStatus: row.verification_status,
        sharingLevel: row.sharing_level,
      },
    });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    clearSessionCookie(res, req, OFFICIAL_COOKIE_NAME);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireOfficialAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const { db } = req.envCtx!;
    const org = db
      .prepare(`
        SELECT id, name, org_type, registration_identifier, city, state, address,
               latitude, longitude, contact_person, contact_phone, contact_email,
               verification_status, sharing_level, share_surplus_publicly, share_requests_publicly,
               notification_prefs_json, last_inventory_sync_at
        FROM organizations WHERE id = ?
      `)
      .get(auth.orgId) as Record<string, unknown>;

    const user = db
      .prepare(`SELECT id, email, full_name, role_title, last_login_at FROM users WHERE id = ?`)
      .get(auth.userId) as Record<string, unknown>;

    res.json({ user, organization: org, env: 'official' });
  });

  router.get('/demo/me', requireDemoAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const { db } = req.envCtx!;
    const org = db
      .prepare(`
        SELECT id, name, org_type, registration_identifier, city, state, address,
               latitude, longitude, contact_person, contact_phone, contact_email,
               verification_status, sharing_level, share_surplus_publicly, share_requests_publicly,
               notification_prefs_json, last_inventory_sync_at
        FROM organizations WHERE id = ?
      `)
      .get(auth.orgId) as Record<string, unknown>;

    const user = db
      .prepare(`SELECT id, email, full_name, role_title, last_login_at FROM users WHERE id = ?`)
      .get(auth.userId) as Record<string, unknown>;

    res.json({ user, organization: org, env: 'demo', sessionId: auth.demoSessionId });
  });

  // Protected Resource Catalog
  router.get('/catalog', requireAuth, (req: Request, res: Response) => {
    const { db } = req.envCtx!;
    const items = db.prepare(`SELECT * FROM resource_catalog ORDER BY is_blood_product DESC, name ASC`).all();
    res.json({ resources: items });
  });

  // Global Authorized Search
  router.get('/search', requireAuth, (req: Request, res: Response) => {
    const { db } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const q = String(req.query.q || '').trim();
    if (!q) {
      res.json({ batches: [], requests: [], networkSurplus: [] });
      return;
    }
    const like = `%${q}%`;
    const syntheticFilter = req.isDemo ? '' : 'AND o.is_synthetic = 0';

    const batches = db
      .prepare(`
        SELECT b.id, b.batch_number, b.available_quantity, r.name as resource_name, r.unit
        FROM inventory_batches b
        JOIN resource_catalog r ON r.id = b.resource_id
        WHERE b.organization_id = ? AND (b.batch_number LIKE ? OR r.name LIKE ?)
        LIMIT 8
      `)
      .all(orgId, like, like);

    const requests = db
      .prepare(`
        SELECT rq.id, rq.urgency, rq.status, rq.required_quantity, r.name as resource_name
        FROM resource_requests rq
        JOIN resource_catalog r ON r.id = rq.resource_id
        WHERE rq.organization_id = ? AND (r.name LIKE ? OR rq.status LIKE ?)
        LIMIT 8
      `)
      .all(orgId, like, like);

    const networkSurplus = db
      .prepare(`
        SELECT s.id, s.declared_quantity, r.name as resource_name, r.unit, o.name as org_name
        FROM surplus_declarations s
        JOIN resource_catalog r ON r.id = s.resource_id
        JOIN organizations o ON o.id = s.organization_id
        WHERE s.is_active = 1 AND s.organization_id != ? AND o.verification_status = 'verified'
          ${syntheticFilter}
          AND o.sharing_level != 'private' AND o.share_surplus_publicly = 1
          AND (r.name LIKE ? OR o.name LIKE ?)
        LIMIT 8
      `)
      .all(orgId, like, like);

    res.json({ batches, requests, networkSurplus });
  });

  // Hospital Dashboard (All stats derived from DB)
  router.get('/dashboard', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    evaluateInventoryAlerts(db, orgId);

    const org = db
      .prepare(`SELECT id, name, org_type, last_inventory_sync_at FROM organizations WHERE id = ?`)
      .get(orgId) as { id: number; name: string; org_type: string; last_inventory_sync_at: string };

    const invStats = db
      .prepare(`
        SELECT COUNT(*) as total_batches,
               COALESCE(SUM(available_quantity), 0) as available_units,
               COALESCE(SUM(reserved_quantity), 0) as reserved_units,
               COALESCE(SUM(transferable_quantity), 0) as transferable_units,
               SUM(CASE WHEN date(expiry_date) <= date('now', '+7 days') AND available_quantity > 0 THEN 1 ELSE 0 END) as near_expiry_count,
               SUM(CASE WHEN is_outdated = 1 THEN 1 ELSE 0 END) as outdated_count
        FROM inventory_batches
        WHERE organization_id = ?
      `)
      .get(orgId) as Record<string, number>;

    // Confirmed shortages: resources where total available < total safety stock OR open unfulfilled request exists
    const confirmedShortages = db
      .prepare(`
        SELECT r.id as resource_id, r.name as resource_name, r.unit,
               COALESCE(SUM(b.available_quantity), 0) as available_qty,
               COALESCE(SUM(b.safety_stock), 0) as safety_stock
        FROM inventory_batches b
        JOIN resource_catalog r ON r.id = b.resource_id
        WHERE b.organization_id = ? AND date(b.expiry_date) >= date('now')
        GROUP BY r.id
        HAVING available_qty < safety_stock
      `)
      .all(orgId) as Array<Record<string, unknown>>;

    const consent = forecastingEngine.getConsentState(orgId);
    let predictedShortages: Array<Record<string, unknown>> = [];
    if (consent.consented === 1) {
      // Refresh if empty
      const existingForecastCount = (
        db.prepare(`SELECT COUNT(*) as cnt FROM forecast_results WHERE organization_id = ?`).get(orgId) as { cnt: number }
      ).cnt;
      if (existingForecastCount === 0) {
        forecastingEngine.generateForecastsForOrganization(orgId);
      }
      predictedShortages = db
        .prepare(`
          SELECT fr.*, r.name as resource_name, r.unit
          FROM forecast_results fr
          JOIN resource_catalog r ON r.id = fr.resource_id
          WHERE fr.organization_id = ? AND fr.horizon_hours = 72 AND fr.stockout_risk IN ('high', 'critical')
        `)
        .all(orgId) as Array<Record<string, unknown>>;
    }

    const reqStats = db
      .prepare(`
        SELECT COUNT(*) as pending_requests
        FROM resource_requests
        WHERE organization_id = ? AND status IN ('Pending', 'Matching', 'Matched', 'Awaiting Approval', 'Partially Fulfilled')
      `)
      .get(orgId) as { pending_requests: number };

    const transferStats = db
      .prepare(`
        SELECT COUNT(*) as active_transfers
        FROM transfers
        WHERE (supplying_org_id = ? OR receiving_org_id = ?)
          AND status IN ('Requested', 'Awaiting Approvals', 'Approved', 'Reserved', 'Dispatched', 'In Transit', 'Delivered', 'Condition Review Required')
      `)
      .get(orgId, orgId) as { active_transfers: number };

    const pendingApprovals = db
      .prepare(`
        SELECT COUNT(*) as cnt
        FROM transfer_approvals ta
        JOIN transfers t ON t.id = ta.transfer_id
        WHERE ta.organization_id = ? AND ta.decision = 'pending' AND t.status = 'Awaiting Approvals'
      `)
      .get(orgId) as { cnt: number };

    const recentHistory = db
      .prepare(`
        SELECT ih.*, b.batch_number, r.name as resource_name, r.unit
        FROM inventory_history ih
        JOIN inventory_batches b ON b.id = ih.batch_id
        JOIN resource_catalog r ON r.id = b.resource_id
        WHERE ih.organization_id = ?
        ORDER BY ih.id DESC
        LIMIT 10
      `)
      .all(orgId);

    // Consumption trend strictly from this hospital's authorized historical data
    const consumptionTrend = db
      .prepare(`
        SELECT hc.usage_date, ROUND(SUM(hc.quantity_used), 1) as total_used, MAX(hc.is_synthetic) as is_synthetic
        FROM historical_consumption hc
        WHERE hc.organization_id = ?
        GROUP BY hc.usage_date
        ORDER BY hc.usage_date DESC
        LIMIT 14
      `)
      .all(orgId)
      .reverse();

    const priorityAlerts = db
      .prepare(`
        SELECT * FROM notifications
        WHERE organization_id = ? AND is_read = 0
        ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, id DESC
        LIMIT 6
      `)
      .all(orgId);

    res.json({
      organization: org,
      forecastingConsented: consent.consented === 1,
      stats: {
        totalBatches: invStats.total_batches || 0,
        availableUnits: invStats.available_units || 0,
        reservedUnits: invStats.reserved_units || 0,
        transferableUnits: invStats.transferable_units || 0,
        confirmedShortagesCount: confirmedShortages.length,
        predictedShortagesCount: consent.consented === 1 ? predictedShortages.length : null,
        nearExpiryCount: invStats.near_expiry_count || 0,
        outdatedCount: invStats.outdated_count || 0,
        pendingRequestsCount: reqStats.pending_requests || 0,
        activeTransfersCount: transferStats.active_transfers || 0,
        pendingApprovalsCount: pendingApprovals.cnt || 0,
      },
      confirmedShortages,
      predictedShortages,
      recentHistory,
      consumptionTrend,
      priorityAlerts,
    });
  });

  // Inventory CRUD
  router.get('/inventory', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const batches = db
      .prepare(`
        SELECT b.*, r.name as resource_name, r.category, r.unit, r.is_blood_product,
               r.blood_group, r.component, r.storage_type,
               COALESCE(sd.declared_quantity, 0) as declared_surplus_qty,
               COALESCE(sd.is_active, 0) as surplus_active
        FROM inventory_batches b
        JOIN resource_catalog r ON r.id = b.resource_id
        LEFT JOIN surplus_declarations sd ON sd.batch_id = b.id
        WHERE b.organization_id = ?
        ORDER BY date(b.expiry_date) ASC, b.id DESC
      `)
      .all(orgId);

    res.json({ batches });
  });

  router.post('/inventory', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const {
        resourceId,
        batchNumber,
        totalQuantity,
        safetyStock,
        manufacturingDate,
        expiryDate,
        unitCost,
      } = req.body || {};

      const totalQty = Number(totalQuantity);
      const safety = Number(safetyStock ?? 0);
      if (!resourceId || !batchNumber || !manufacturingDate || !expiryDate) {
        res.status(400).json({ error: 'Resource, batch number, manufacturing date, and expiry date are required.' });
        return;
      }
      if (!Number.isInteger(totalQty) || totalQty < 0 || !Number.isInteger(safety) || safety < 0) {
        res.status(400).json({ error: 'Quantities must be non-negative whole numbers.' });
        return;
      }
      if (new Date(expiryDate) <= new Date(manufacturingDate)) {
        res.status(400).json({ error: 'Expiry date must be after manufacturing date.' });
        return;
      }

      const resMeta = db
        .prepare(`SELECT id, storage_type, default_unit_cost FROM resource_catalog WHERE id = ?`)
        .get(Number(resourceId)) as { id: number; storage_type: string; default_unit_cost: number } | undefined;
      if (!resMeta) {
        res.status(404).json({ error: 'Resource catalog item not found.' });
        return;
      }

      const cost = unitCost !== undefined ? Math.max(0, Number(unitCost)) : resMeta.default_unit_cost;

      const tx = db.transaction(() => {
        const dup = db
          .prepare(`SELECT id FROM inventory_batches WHERE organization_id = ? AND resource_id = ? AND batch_number = ?`)
          .get(orgId, resMeta.id, String(batchNumber).trim());
        if (dup) throw new Error('Duplicate batch number for this resource in your organization.');

        const info = db
          .prepare(`
            INSERT INTO inventory_batches (
              organization_id, resource_id, batch_number, total_quantity, reserved_quantity,
              available_quantity, safety_stock, transferable_quantity, manufacturing_date,
              expiry_date, storage_requirement, unit_cost, is_outdated, last_updated_at
            ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, 0, datetime('now'))
          `)
          .run(
            orgId,
            resMeta.id,
            String(batchNumber).trim(),
            totalQty,
            totalQty,
            safety,
            String(manufacturingDate).slice(0, 10),
            String(expiryDate).slice(0, 10),
            resMeta.storage_type,
            cost
          );
        const batchId = Number(info.lastInsertRowid);

        db.prepare(`
          INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
          VALUES (?, ?, 'batch_created', ?, 0, 0, 'Manual batch entry (transferable surplus remains 0 until explicitly declared)', ?)
        `).run(batchId, orgId, totalQty, userId);

        db.prepare(`UPDATE organizations SET last_inventory_sync_at = datetime('now') WHERE id = ?`).run(orgId);
        recordAuditLog(db, orgId, userId, 'inventory_batch_created', 'inventory_batch', batchId, {
          batchNumber: String(batchNumber).trim(),
          totalQty,
        });
        return batchId;
      });

      const batchId = tx();
      twinEngine.emitEvent({
        eventKey: `inv:create:${batchId}`,
        eventType: 'inventory:updated',
        sourceEngine: 'inventory_service',
        entityType: 'inventory_batch',
        entityId: batchId,
        payload: { organizationId: orgId, batchId },
        dataSource: 'reported',
      });

      res.status(201).json({ batchId });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/inventory/:id', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const batchId = Number(req.params.id);
      const { totalQuantity, safetyStock, expiryDate, note } = req.body || {};

      const tx = db.transaction(() => {
        const existing = db
          .prepare(`SELECT * FROM inventory_batches WHERE id = ? AND organization_id = ?`)
          .get(batchId, orgId) as
          | {
              id: number;
              total_quantity: number;
              reserved_quantity: number;
              available_quantity: number;
              safety_stock: number;
              transferable_quantity: number;
              expiry_date: string;
            }
          | undefined;
        if (!existing) throw new Error('Inventory batch not found or unauthorized.');

        const newTotal = totalQuantity !== undefined ? Number(totalQuantity) : existing.total_quantity;
        const newSafety = safetyStock !== undefined ? Number(safetyStock) : existing.safety_stock;
        const newExpiry = expiryDate ? String(expiryDate).slice(0, 10) : existing.expiry_date;

        if (!Number.isInteger(newTotal) || newTotal < existing.reserved_quantity) {
          throw new Error(`Total quantity cannot be negative or less than currently reserved quantity (${existing.reserved_quantity}).`);
        }
        if (!Number.isInteger(newSafety) || newSafety < 0) {
          throw new Error('Safety stock must be a non-negative integer.');
        }

        const newAvailable = newTotal - existing.reserved_quantity;
        const maxSafeTransferable = Math.max(0, newAvailable - newSafety);
        const clampedTransferable = Math.min(existing.transferable_quantity, maxSafeTransferable);

        db.prepare(`
          UPDATE inventory_batches
          SET total_quantity = ?, available_quantity = ?, safety_stock = ?,
              transferable_quantity = ?, expiry_date = ?, is_outdated = 0, last_updated_at = datetime('now')
          WHERE id = ? AND organization_id = ?
        `).run(newTotal, newAvailable, newSafety, clampedTransferable, newExpiry, batchId, orgId);

        if (clampedTransferable !== existing.transferable_quantity) {
          db.prepare(`
            UPDATE surplus_declarations SET declared_quantity = MIN(declared_quantity, ?), updated_at = datetime('now')
            WHERE batch_id = ? AND organization_id = ?
          `).run(clampedTransferable, batchId, orgId);
        }

        db.prepare(`
          INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
          VALUES (?, ?, 'batch_updated', ?, 0, ?, ?, ?)
        `).run(
          batchId,
          orgId,
          newTotal - existing.total_quantity,
          clampedTransferable - existing.transferable_quantity,
          note || 'Updated batch quantities and verified freshness',
          userId
        );

        db.prepare(`UPDATE organizations SET last_inventory_sync_at = datetime('now') WHERE id = ?`).run(orgId);
      });

      tx();
      twinEngine.emitEvent({
        eventKey: `inv:update:${batchId}:${Date.now()}`,
        eventType: 'inventory:updated',
        sourceEngine: 'inventory_service',
        entityType: 'inventory_batch',
        entityId: batchId,
        payload: { organizationId: orgId, batchId },
        dataSource: 'reported',
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.delete('/inventory/:id', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const batchId = Number(req.params.id);
      const batch = db
        .prepare(`SELECT id, reserved_quantity FROM inventory_batches WHERE id = ? AND organization_id = ?`)
        .get(batchId, orgId) as { id: number; reserved_quantity: number } | undefined;

      if (!batch) {
        res.status(404).json({ error: 'Batch not found or unauthorized.' });
        return;
      }
      if (batch.reserved_quantity > 0) {
        res.status(400).json({ error: 'Cannot delete batch with active stock reservations.' });
        return;
      }
      const openTransfer = db
        .prepare(`SELECT id FROM transfers WHERE batch_id = ? AND status NOT IN ('Accepted', 'Rejected', 'Cancelled')`)
        .get(batchId);
      if (openTransfer) {
        res.status(400).json({ error: 'Cannot delete batch linked to an active transfer.' });
        return;
      }

      db.prepare(`DELETE FROM inventory_batches WHERE id = ? AND organization_id = ?`).run(batchId, orgId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Explicit Surplus Declaration (Never auto-declares all excess stock)
  router.post('/inventory/:id/surplus', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine } = req.envCtx!;
    try {
      const { declaredQuantity, minRemainingShelfLifeDays, note, confirmAffectingPending } = req.body || {};
      const result = upsertOrUpdateSurplusListing(db, twinEngine, {
        orgId: req.auth!.orgId,
        userId: req.auth!.userId,
        batchId: Number(req.params.id),
        declaredQuantity: Number(declaredQuantity),
        minRemainingShelfLifeDays: minRemainingShelfLifeDays ? Number(minRemainingShelfLifeDays) : undefined,
        note,
        confirmAffectingPending: Boolean(confirmAffectingPending),
        actionMode: 'declare',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof PendingConfirmationError) {
        res.status(409).json({
          error: err.message,
          requiresConfirmation: true,
          affectedPendingCount: err.affectedPendingCount,
          affectedPendingQty: err.affectedPendingQty,
        });
        return;
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Organization's Own Surplus Listings Management
  router.get('/inventory/surplus-listings', requireAuth, (req: Request, res: Response) => {
    const { db } = req.envCtx!;
    const listings = getOrganizationSurplusListings(db, req.auth!.orgId);
    res.json({ listings });
  });

  router.put('/inventory/surplus-listings/:id', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine } = req.envCtx!;
    try {
      const { declaredQuantity, minRemainingShelfLifeDays, note, confirmAffectingPending } = req.body || {};
      const result = upsertOrUpdateSurplusListing(db, twinEngine, {
        orgId: req.auth!.orgId,
        userId: req.auth!.userId,
        listingId: Number(req.params.id),
        declaredQuantity: Number(declaredQuantity),
        minRemainingShelfLifeDays: minRemainingShelfLifeDays ? Number(minRemainingShelfLifeDays) : undefined,
        note,
        confirmAffectingPending: Boolean(confirmAffectingPending),
        actionMode: 'edit',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof PendingConfirmationError) {
        res.status(409).json({
          error: err.message,
          requiresConfirmation: true,
          affectedPendingCount: err.affectedPendingCount,
          affectedPendingQty: err.affectedPendingQty,
        });
        return;
      }
      const msg = (err as Error).message;
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/inventory/surplus-listings/:id/withdraw', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine } = req.envCtx!;
    try {
      const { confirmAffectingPending } = req.body || {};
      const result = withdrawSurplusListing(db, twinEngine, {
        orgId: req.auth!.orgId,
        userId: req.auth!.userId,
        listingId: Number(req.params.id),
        confirmAffectingPending: Boolean(confirmAffectingPending),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof PendingConfirmationError) {
        res.status(409).json({
          error: err.message,
          requiresConfirmation: true,
          affectedPendingCount: err.affectedPendingCount,
          affectedPendingQty: err.affectedPendingQty,
        });
        return;
      }
      const msg = (err as Error).message;
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/inventory/surplus-listings/:id/relist', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine } = req.envCtx!;
    try {
      const { declaredQuantity, minRemainingShelfLifeDays, note } = req.body || {};
      const result = upsertOrUpdateSurplusListing(db, twinEngine, {
        orgId: req.auth!.orgId,
        userId: req.auth!.userId,
        listingId: Number(req.params.id),
        declaredQuantity: Number(declaredQuantity),
        minRemainingShelfLifeDays: minRemainingShelfLifeDays ? Number(minRemainingShelfLifeDays) : undefined,
        note,
        confirmAffectingPending: false,
        actionMode: 'relist',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // Bulk Inventory Upload (CSV/Excel parsed rows)
  router.post('/inventory/bulk-upload', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length === 0) {
        res.status(400).json({ error: 'No inventory rows provided.' });
        return;
      }

      const catalog = db.prepare(`SELECT id, name, storage_type, default_unit_cost FROM resource_catalog`).all() as Array<{
        id: number;
        name: string;
        storage_type: string;
        default_unit_cost: number;
      }>;

      const errors: Array<{ row: number; error: string }> = [];
      let insertedCount = 0;

      const tx = db.transaction(() => {
        rows.forEach((raw: Record<string, unknown>, idx: number) => {
          const rowNum = idx + 1;
          const resName = String(raw.resource_name || raw.resourceName || '').trim();
          const batchNum = String(raw.batch_number || raw.batchNumber || '').trim();
          const totalQty = Number(raw.total_quantity ?? raw.totalQuantity);
          const safety = Number(raw.safety_stock ?? raw.safetyStock ?? 0);
          const mfg = String(raw.manufacturing_date || raw.manufacturingDate || '').trim();
          const exp = String(raw.expiry_date || raw.expiryDate || '').trim();

          const resMatch = catalog.find((c) => c.name.toLowerCase() === resName.toLowerCase());
          if (!resMatch) {
            errors.push({ row: rowNum, error: `Unknown resource "${resName}".` });
            return;
          }
          if (!batchNum) {
            errors.push({ row: rowNum, error: 'Missing batch_number.' });
            return;
          }
          if (!Number.isInteger(totalQty) || totalQty < 0 || !Number.isInteger(safety) || safety < 0) {
            errors.push({ row: rowNum, error: 'Invalid quantity or safety_stock.' });
            return;
          }
          if (!mfg || !exp || new Date(exp) <= new Date(mfg)) {
            errors.push({ row: rowNum, error: 'Invalid manufacturing_date or expiry_date.' });
            return;
          }
          const dup = db
            .prepare(`SELECT id FROM inventory_batches WHERE organization_id = ? AND resource_id = ? AND batch_number = ?`)
            .get(orgId, resMatch.id, batchNum);
          if (dup) {
            errors.push({ row: rowNum, error: `Duplicate batch ${batchNum}.` });
            return;
          }

          const info = db
            .prepare(`
              INSERT INTO inventory_batches (
                organization_id, resource_id, batch_number, total_quantity, reserved_quantity,
                available_quantity, safety_stock, transferable_quantity, manufacturing_date,
                expiry_date, storage_requirement, unit_cost, is_outdated, last_updated_at
              ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, 0, datetime('now'))
            `)
            .run(orgId, resMatch.id, batchNum, totalQty, totalQty, safety, mfg.slice(0, 10), exp.slice(0, 10), resMatch.storage_type, resMatch.default_unit_cost);

          db.prepare(`
            INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
            VALUES (?, ?, 'bulk_upload', ?, 0, 0, 'CSV/Excel bulk import', ?)
          `).run(Number(info.lastInsertRowid), orgId, totalQty, userId);

          insertedCount += 1;
        });

        db.prepare(`UPDATE organizations SET last_inventory_sync_at = datetime('now') WHERE id = ?`).run(orgId);
      });

      tx();
      twinEngine.emitEvent({
        eventKey: `inv:bulk:${orgId}:${Date.now()}`,
        eventType: 'inventory:bulk_uploaded',
        sourceEngine: 'inventory_service',
        entityType: 'organization',
        entityId: orgId,
        payload: { organizationId: orgId, insertedCount },
        dataSource: 'reported',
      });
      res.json({ insertedCount, errors });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/inventory/:id/history', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const batchId = Number(req.params.id);
    const history = db
      .prepare(`
        SELECT ih.*, u.full_name as actor_name
        FROM inventory_history ih
        LEFT JOIN users u ON u.id = ih.actor_user_id
        WHERE ih.batch_id = ? AND ih.organization_id = ?
        ORDER BY ih.id DESC
      `)
      .all(batchId, orgId);
    res.json({ history });
  });

  // Resource Requests
  router.get('/requests', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const requests = db
      .prepare(`
        SELECT rq.*, r.name as resource_name, r.unit, r.category, r.is_blood_product, r.storage_type
        FROM resource_requests rq
        JOIN resource_catalog r ON r.id = rq.resource_id
        WHERE rq.organization_id = ?
        ORDER BY rq.id DESC
      `)
      .all(orgId);
    res.json({ requests });
  });

  router.post('/requests', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const {
        resourceId,
        requiredQuantity,
        urgency,
        requiredDeadline,
        minRemainingShelfLifeDays,
        additionalInstructions,
        expectedDailyConsumption,
        shareWithNetwork,
      } = req.body || {};

      const qty = Number(requiredQuantity);
      if (!resourceId || !Number.isInteger(qty) || qty <= 0) {
        res.status(400).json({ error: 'Valid resource and positive integer quantity are required.' });
        return;
      }
      if (!['low', 'medium', 'high', 'critical'].includes(urgency)) {
        res.status(400).json({ error: 'Invalid urgency level.' });
        return;
      }
      const resMeta = db.prepare(`SELECT id, storage_type, name FROM resource_catalog WHERE id = ?`).get(Number(resourceId)) as
        | { id: number; storage_type: string; name: string }
        | undefined;
      if (!resMeta) {
        res.status(404).json({ error: 'Resource not found.' });
        return;
      }

      const deadline = requiredDeadline || new Date(Date.now() + 48 * 3600000).toISOString();
      const info = db
        .prepare(`
          INSERT INTO resource_requests (
            organization_id, resource_id, required_quantity, fulfilled_quantity, urgency,
            required_deadline, min_remaining_shelf_life_days, storage_requirement,
            additional_instructions, expected_daily_consumption, status, share_with_network
          ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'Pending', ?)
        `)
        .run(
          orgId,
          resMeta.id,
          qty,
          urgency,
          deadline,
          Math.max(1, Number(minRemainingShelfLifeDays || 7)),
          resMeta.storage_type,
          String(additionalInstructions || ''),
          Math.max(0.5, Number(expectedDailyConsumption || 5)),
          shareWithNetwork === false ? 0 : 1
        );

      const requestId = Number(info.lastInsertRowid);
      recordAuditLog(db, orgId, userId, 'request_created', 'resource_request', requestId, {
        resourceName: resMeta.name,
        qty,
        urgency,
      });

      twinEngine.emitEvent({
        eventKey: `req:create:${requestId}`,
        eventType: 'request:created',
        sourceEngine: 'request_service',
        entityType: 'resource_request',
        entityId: requestId,
        payload: { organizationId: orgId, requestId, urgency },
        dataSource: 'reported',
      });

      res.status(201).json({ requestId });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/requests/:id', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const reqId = Number(req.params.id);
    const { requiredQuantity, urgency, requiredDeadline, minRemainingShelfLifeDays, additionalInstructions, expectedDailyConsumption, shareWithNetwork } =
      req.body || {};

    const existing = db
      .prepare(`SELECT * FROM resource_requests WHERE id = ? AND organization_id = ?`)
      .get(reqId, orgId) as { id: number; status: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Request not found or unauthorized.' });
      return;
    }
    if (['Fulfilled', 'Cancelled', 'Expired'].includes(existing.status)) {
      res.status(400).json({ error: `Cannot edit request in status '${existing.status}'.` });
      return;
    }

    db.prepare(`
      UPDATE resource_requests
      SET required_quantity = COALESCE(?, required_quantity),
          urgency = COALESCE(?, urgency),
          required_deadline = COALESCE(?, required_deadline),
          min_remaining_shelf_life_days = COALESCE(?, min_remaining_shelf_life_days),
          additional_instructions = COALESCE(?, additional_instructions),
          expected_daily_consumption = COALESCE(?, expected_daily_consumption),
          share_with_network = COALESCE(?, share_with_network),
          updated_at = datetime('now')
      WHERE id = ? AND organization_id = ?
    `).run(
      requiredQuantity ? Number(requiredQuantity) : null,
      urgency || null,
      requiredDeadline || null,
      minRemainingShelfLifeDays ? Number(minRemainingShelfLifeDays) : null,
      additionalInstructions !== undefined ? String(additionalInstructions) : null,
      expectedDailyConsumption ? Number(expectedDailyConsumption) : null,
      shareWithNetwork !== undefined ? (shareWithNetwork ? 1 : 0) : null,
      reqId,
      orgId
    );
    res.json({ ok: true });
  });

  router.post('/requests/:id/cancel', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const reqId = Number(req.params.id);
    const info = db
      .prepare(`
        UPDATE resource_requests SET status = 'Cancelled', updated_at = datetime('now')
        WHERE id = ? AND organization_id = ? AND status NOT IN ('Fulfilled', 'Cancelled')
      `)
      .run(reqId, orgId);

    if (info.changes === 0) {
      res.status(404).json({ error: 'Request not found, unauthorized, or already completed.' });
      return;
    }
    twinEngine.emitEvent({
      eventKey: `req:cancel:${reqId}`,
      eventType: 'request:cancelled',
      sourceEngine: 'request_service',
      entityType: 'resource_request',
      entityId: reqId,
      payload: { organizationId: orgId, requestId: reqId },
      dataSource: 'reported',
    });
    res.json({ ok: true });
  });

  // Resource Exchange (Authorized surplus only — never exposes full inventory)
  router.get('/exchange/surplus', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const resourceId = req.query.resourceId ? Number(req.query.resourceId) : null;

    const rows = db
      .prepare(`
        SELECT s.id as declaration_id, s.batch_id, s.resource_id, s.declared_quantity,
               s.min_remaining_shelf_life_days, s.note, s.updated_at,
               r.name as resource_name, r.category, r.unit, r.is_blood_product, r.storage_type,
               b.expiry_date, b.unit_cost, b.storage_requirement, b.last_updated_at, b.is_outdated,
               o.id as supplying_org_id, o.name as supplying_org_name, o.org_type, o.city, o.state
        FROM surplus_declarations s
        JOIN inventory_batches b ON b.id = s.batch_id
        JOIN resource_catalog r ON r.id = s.resource_id
        JOIN organizations o ON o.id = s.organization_id
        WHERE s.is_active = 1
          AND s.declared_quantity > 0
          AND s.organization_id != ?
          AND o.verification_status = 'verified'
          ${req.isDemo ? '' : 'AND o.is_synthetic = 0'}
          AND o.sharing_level != 'private'
          AND o.share_surplus_publicly = 1
          AND b.available_quantity >= b.safety_stock
          AND (? IS NULL OR s.resource_id = ?)
        ORDER BY r.name ASC, date(b.expiry_date) ASC
      `)
      .all(orgId, resourceId, resourceId);

    res.json({ surplus: rows });
  });

  router.post('/exchange/match', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const { requestId, resourceId, neededQty, minShelfLifeDays, expectedDailyConsumption, hoursUntilDeadline, urgency } =
        req.body || {};

      if (requestId) {
        const result = matchingEngine.findMatchesForRequest(Number(requestId), orgId);
        res.json(result);
        return;
      }

      if (!resourceId || !neededQty) {
        res.status(400).json({ error: 'Provide either requestId or resourceId + neededQty.' });
        return;
      }

      const result = matchingEngine.searchNetworkSurplus({
        receivingOrgId: orgId,
        resourceId: Number(resourceId),
        neededQty: Math.max(1, Number(neededQty)),
        minShelfLifeDays: Math.max(1, Number(minShelfLifeDays || 7)),
        expectedDailyConsumption: Math.max(0.5, Number(expectedDailyConsumption || 5)),
        hoursUntilDeadline: Math.max(1, Number(hoursUntilDeadline || 48)),
        urgency: urgency || 'medium',
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Smart Procurement
  router.post('/procurement/compare', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const {
        requestId,
        freshUnitCost,
        freshTransportCost,
        freshDeliveryHours,
        freshShelfLifeDays,
        expectedDailyConsumptionOverride,
        quoteSourceLabel,
      } = req.body || {};

      if (!requestId) {
        res.status(400).json({ error: 'requestId is required.' });
        return;
      }

      const comparison = procurementEngine.evaluateRequest({
        requestId: Number(requestId),
        organizationId: orgId,
        freshUnitCost: freshUnitCost !== undefined ? Number(freshUnitCost) : undefined,
        freshTransportCost: freshTransportCost !== undefined ? Number(freshTransportCost) : undefined,
        freshDeliveryHours: freshDeliveryHours !== undefined ? Number(freshDeliveryHours) : undefined,
        freshShelfLifeDays: freshShelfLifeDays !== undefined ? Number(freshShelfLifeDays) : undefined,
        expectedDailyConsumptionOverride:
          expectedDailyConsumptionOverride !== undefined ? Number(expectedDailyConsumptionOverride) : undefined,
        quoteSourceLabel,
      });

      res.json(comparison);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/procurement/history', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const rows = db
      .prepare(`
        SELECT pc.*, r.name as resource_name, r.unit
        FROM procurement_comparisons pc
        JOIN resource_catalog r ON r.id = pc.resource_id
        WHERE pc.organization_id = ?
        ORDER BY pc.id DESC
        LIMIT 20
      `)
      .all(orgId);
    res.json({ history: rows });
  });

  // Forecasting & Risk Monitoring
  router.get('/forecasting', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const consent = forecastingEngine.getConsentState(orgId);
    const forecastPayload = forecastingEngine.generateForecastsForOrganization(orgId);

    // Expiry-date alerts operate independently of forecasting consent
    const expiryAlerts = db
      .prepare(`
        SELECT b.id as batch_id, b.batch_number, b.available_quantity, b.expiry_date,
               r.name as resource_name, r.unit,
               CAST(julianday(b.expiry_date) - julianday('now') AS INTEGER) as days_remaining
        FROM inventory_batches b
        JOIN resource_catalog r ON r.id = b.resource_id
        WHERE b.organization_id = ? AND b.available_quantity > 0 AND date(b.expiry_date) <= date('now', '+14 days')
        ORDER BY date(b.expiry_date) ASC
      `)
      .all(orgId);

    const historySummary = db
      .prepare(`
        SELECT r.id as resource_id, r.name as resource_name, COUNT(*) as days_count,
               MIN(hc.usage_date) as first_date, MAX(hc.usage_date) as last_date,
               MAX(hc.is_synthetic) as has_synthetic
        FROM historical_consumption hc
        JOIN resource_catalog r ON r.id = hc.resource_id
        WHERE hc.organization_id = ?
        GROUP BY r.id
      `)
      .all(orgId);

    res.json({
      consent,
      ...forecastPayload,
      expiryAlerts,
      historySummary,
    });
  });

  router.post('/forecasting/consent', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const userId = req.auth!.userId;
    const { consented, notes } = req.body || {};
    const updated = forecastingEngine.setConsent(orgId, Boolean(consented), notes);
    recordAuditLog(
      db,
      orgId,
      userId,
      consented ? 'forecasting_consent_granted' : 'forecasting_consent_withdrawn',
      'forecasting_consent',
      updated.id,
      { consented: Boolean(consented) }
    );
    res.json({ consent: updated });
  });

  router.post('/forecasting/upload-history', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length === 0) {
        res.status(400).json({ error: 'No historical consumption rows provided.' });
        return;
      }

      const catalog = db.prepare(`SELECT id, name FROM resource_catalog`).all() as Array<{ id: number; name: string }>;
      let upserted = 0;
      const errors: Array<{ row: number; error: string }> = [];

      const upsert = db.prepare(`
        INSERT INTO historical_consumption (organization_id, resource_id, usage_date, quantity_used, is_synthetic, source_label)
        VALUES (?, ?, ?, ?, 0, 'hospital_csv_upload')
        ON CONFLICT(organization_id, resource_id, usage_date) DO UPDATE SET
          quantity_used = excluded.quantity_used,
          is_synthetic = 0,
          source_label = 'hospital_csv_upload'
      `);

      const tx = db.transaction(() => {
        rows.forEach((raw: Record<string, unknown>, idx: number) => {
          const resName = String(raw.resource_name || raw.resourceName || '').trim();
          const dateStr = String(raw.usage_date || raw.date || '').trim().slice(0, 10);
          const qty = Number(raw.quantity_used ?? raw.quantity);

          const resMatch = catalog.find((c) => c.name.toLowerCase() === resName.toLowerCase());
          if (!resMatch) {
            errors.push({ row: idx + 1, error: `Unknown resource "${resName}".` });
            return;
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            errors.push({ row: idx + 1, error: `Invalid date "${dateStr}". Use YYYY-MM-DD.` });
            return;
          }
          if (Number.isNaN(qty) || qty < 0) {
            errors.push({ row: idx + 1, error: 'Quantity must be >= 0.' });
            return;
          }

          upsert.run(orgId, resMatch.id, dateStr, qty);
          upserted += 1;
        });
      });

      tx();
      recordAuditLog(db, orgId, userId, 'historical_consumption_uploaded', 'historical_consumption', null, {
        upserted,
      });
      res.json({ upserted, errors });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Digital Twin Network
  router.get('/digital-twin', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const snapshot = twinEngine.getNetworkSnapshot(req.auth!.orgId);
    res.json(snapshot);
  });

  // Transfers & Shipment Tracking
  router.get('/vehicles', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const vehicles = db.prepare(`SELECT * FROM vehicles ORDER BY vehicle_code ASC`).all();
    res.json({ vehicles });
  });

  router.get('/transfers', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const transfers = db
      .prepare(`
        SELECT t.*, r.name as resource_name, r.unit, r.storage_type, r.min_temp_c, r.max_temp_c,
               o1.name as supplying_org_name, o1.city as supplying_city,
               o2.name as receiving_org_name, o2.city as receiving_city,
               b.batch_number, b.expiry_date
        FROM transfers t
        JOIN resource_catalog r ON r.id = t.resource_id
        JOIN organizations o1 ON o1.id = t.supplying_org_id
        JOIN organizations o2 ON o2.id = t.receiving_org_id
        JOIN inventory_batches b ON b.id = t.batch_id
        WHERE t.supplying_org_id = ? OR t.receiving_org_id = ?
        ORDER BY t.id DESC
      `)
      .all(orgId, orgId) as Array<Record<string, unknown>>;

    const enriched = transfers.map((t) => {
      const approvals = db
        .prepare(`
          SELECT ta.*, o.name as org_name
          FROM transfer_approvals ta
          JOIN organizations o ON o.id = ta.organization_id
          WHERE ta.transfer_id = ?
        `)
        .all(t.id);

      const shipment = db
        .prepare(`
          SELECT sh.*, v.vehicle_code, v.name as vehicle_name, v.vehicle_type
          FROM shipments sh
          JOIN vehicles v ON v.id = sh.vehicle_id
          WHERE sh.transfer_id = ?
        `)
        .get(t.id) as Record<string, unknown> | undefined;

      let events: unknown[] = [];
      let temperatures: unknown[] = [];
      if (shipment) {
        events = db
          .prepare(`SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY id DESC`)
          .all(shipment.id);
        temperatures = db
          .prepare(`SELECT * FROM temperature_readings WHERE shipment_id = ? ORDER BY id ASC`)
          .all(shipment.id);
      }

      return {
        ...t,
        viewerRole: t.supplying_org_id === orgId ? 'supplier' : 'receiver',
        approvals,
        shipment: shipment
          ? {
              ...shipment,
              routeCoords: JSON.parse(String(shipment.route_coords_json || '[]')),
              events,
              temperatures,
            }
          : null,
      };
    });

    res.json({ transfers: enriched });
  });

  router.post('/transfers', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const orgId = req.auth!.orgId;
      const userId = req.auth!.userId;
      const { requestId, supplyingOrgId, batchId, quantity, transportCost } = req.body || {};

      const transferId = logisticsEngine.initiateTransfer({
        requestId: requestId ? Number(requestId) : null,
        supplyingOrgId: Number(supplyingOrgId),
        receivingOrgId: orgId,
        batchId: Number(batchId),
        quantity: Number(quantity),
        actorUserId: userId,
        transportCost: transportCost !== undefined ? Number(transportCost) : undefined,
      });

      res.status(201).json({ transferId });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/transfers/:id/approve', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
      const result = logisticsEngine.submitApproval({
        transferId: Number(req.params.id),
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
        decision,
        comment: req.body?.comment,
      });
      res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  });

  router.post('/transfers/:id/reserve', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const result = logisticsEngine.reserveStock({
        transferId: Number(req.params.id),
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/transfers/:id/dispatch', requireAuth, async (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const vehicleId = Number(req.body?.vehicleId);
      if (!vehicleId) {
        res.status(400).json({ error: 'Vehicle selection is required for dispatch.' });
        return;
      }
      const result = await logisticsEngine.dispatchTransfer({
        transferId: Number(req.params.id),
        vehicleId,
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/shipments/:id/simulate-step', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const result = logisticsEngine.advanceSimulatedShipment({
        shipmentId: Number(req.params.id),
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
        simulateColdChainExcursion: Boolean(req.body?.simulateColdChainExcursion),
      });
      res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  });

  router.post('/transfers/:id/accept', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const result = logisticsEngine.acceptDelivery({
        transferId: Number(req.params.id),
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
        reviewResolution: req.body?.reviewResolution,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/transfers/:id/cancel', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    try {
      const result = logisticsEngine.cancelTransfer({
        transferId: Number(req.params.id),
        actorOrgId: req.auth!.orgId,
        actorUserId: req.auth!.userId,
        reason: req.body?.reason,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Notifications
  router.get('/notifications', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const notifications = db
      .prepare(`SELECT * FROM notifications WHERE organization_id = ? ORDER BY id DESC LIMIT 40`)
      .all(req.auth!.orgId);
    res.json({ notifications });
  });

  router.post('/notifications/:id/read', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND organization_id = ?`).run(
      Number(req.params.id),
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE organization_id = ?`).run(req.auth!.orgId);
    res.json({ ok: true });
  });

  // Settings, Privacy & Immutable Audit Logs
  router.get('/settings', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const org = db
      .prepare(`
        SELECT id, name, org_type, registration_identifier, city, state, address,
               latitude, longitude, contact_person, contact_phone, contact_email,
               verification_status, sharing_level, share_surplus_publicly,
               share_requests_publicly, notification_prefs_json, last_inventory_sync_at
        FROM organizations WHERE id = ?
      `)
      .get(orgId);
    const consent = forecastingEngine.getConsentState(orgId);
    const historyCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM historical_consumption WHERE organization_id = ?`).get(orgId) as { cnt: number }
    ).cnt;
    res.json({ organization: org, consent, historyRecordCount: historyCount });
  });

  router.put('/settings/profile', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const userId = req.auth!.userId;
    const { contactPerson, contactPhone, address, city, state } = req.body || {};
    db.prepare(`
      UPDATE organizations
      SET contact_person = COALESCE(?, contact_person),
          contact_phone = COALESCE(?, contact_phone),
          address = COALESCE(?, address),
          city = COALESCE(?, city),
          state = COALESCE(?, state)
      WHERE id = ?
    `).run(contactPerson || null, contactPhone || null, address || null, city || null, state || null, orgId);
    recordAuditLog(db, orgId, userId, 'profile_updated', 'organization', orgId, { contactPerson, city });
    res.json({ ok: true });
  });

  router.put('/settings/privacy', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const userId = req.auth!.userId;
    const { sharingLevel, shareSurplusPublicly, shareRequestsPublicly, notificationPrefs } = req.body || {};
    if (sharingLevel && !['private', 'matching_only', 'network_shared'].includes(sharingLevel)) {
      res.status(400).json({ error: 'Invalid sharing level.' });
      return;
    }

    db.prepare(`
      UPDATE organizations
      SET sharing_level = COALESCE(?, sharing_level),
          share_surplus_publicly = COALESCE(?, share_surplus_publicly),
          share_requests_publicly = COALESCE(?, share_requests_publicly),
          notification_prefs_json = COALESCE(?, notification_prefs_json)
      WHERE id = ?
    `).run(
      sharingLevel || null,
      shareSurplusPublicly !== undefined ? (shareSurplusPublicly ? 1 : 0) : null,
      shareRequestsPublicly !== undefined ? (shareRequestsPublicly ? 1 : 0) : null,
      notificationPrefs ? JSON.stringify(notificationPrefs) : null,
      orgId
    );

    recordAuditLog(db, orgId, userId, 'privacy_settings_updated', 'organization', orgId, {
      sharingLevel,
      shareSurplusPublicly,
      shareRequestsPublicly,
    });
    twinEngine.emitEvent({
      eventKey: `privacy:${orgId}:${Date.now()}`,
      eventType: 'organization:privacy_updated',
      sourceEngine: 'settings_service',
      entityType: 'organization',
      entityId: orgId,
      payload: { organizationId: orgId, sharingLevel },
      dataSource: 'reported',
    });
    res.json({ ok: true });
  });

  router.post('/settings/password', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const userId = req.auth!.userId;
    const orgId = req.auth!.orgId;
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) {
      res.status(400).json({ error: 'Current password and new password (min 8 chars) are required.' });
      return;
    }

    const user = db
      .prepare(`SELECT password_hash FROM users WHERE id = ? AND organization_id = ?`)
      .get(userId, orgId) as { password_hash: string } | undefined;

    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (!user.password_hash || user.password_hash.startsWith('!')) {
      res.status(400).json({ error: 'Password management is not available for this account.' });
      return;
    }

    if (!verifyPassword(String(currentPassword), user.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(String(newPassword)), userId);
    recordAuditLog(db, orgId, userId, 'password_changed', 'user', userId, {});
    res.json({ ok: true });
  });

  router.delete('/settings/historical-data', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const orgId = req.auth!.orgId;
    const userId = req.auth!.userId;
    db.prepare(`DELETE FROM historical_consumption WHERE organization_id = ?`).run(orgId);
    db.prepare(`DELETE FROM forecast_results WHERE organization_id = ?`).run(orgId);
    recordAuditLog(db, orgId, userId, 'historical_data_purged', 'historical_consumption', null, {});
    res.json({ ok: true });
  });

  // Read-only hospital audit logs (cannot be modified via API)
  router.get('/audit-logs', requireAuth, (req: Request, res: Response) => {
    const { db, twinEngine, forecastingEngine, matchingEngine, procurementEngine, logisticsEngine } = req.envCtx!;
    const logs = db
      .prepare(`
        SELECT al.*, u.full_name as actor_name
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.actor_user_id
        WHERE al.organization_id = ?
        ORDER BY al.id DESC
        LIMIT 60
      `)
      .all(req.auth!.orgId);
    res.json({ logs });
  });

  return router;
}
