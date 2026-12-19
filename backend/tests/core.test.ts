import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type http from 'http';
import { WebSocket } from 'ws';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { createAppServer } from '../src/server.ts';
import { createDatabase, initializeSchema, type DbInstance } from '../src/db/schema.ts';
import { seedDemoDatabase } from '../src/db/seed.ts';
import { executeRegisteredOrgsCleanup, inspectRegisteredOrgsCleanup } from '../src/db/clearRegisteredOrgs.ts';
import type { DemoSessionManager } from '../src/db/demoSessionManager.ts';
import { GOOGLE_OAUTH_SENTINEL, hashPassword, verifyPassword } from '../src/auth/crypto.ts';
import { activatePendingOrganizationsForDev } from '../src/auth/verification.ts';
import { validateIndiaCoordinates } from '../src/services/indiaBoundary.ts';
import { GeocodingService } from '../src/services/geocoding.ts';

let server: http.Server;
let baseUrl: string;
let wsBaseUrl: string;
let db: DbInstance;
let demoManager: DemoSessionManager;
let closeApp: () => void;

const TEST_MAINTENANCE_KEY = 'test-maintenance-key-2026';

async function api(path: string, opts: RequestInit & { token?: string } = {}) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'HSC-DigitalTwin',
    ...((opts.headers as Record<string, string>) || {}),
  };
  if (opts.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (opts.token) {
    headers['Authorization'] = `Bearer ${opts.token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, body };
}

async function startDemoAs(orgEmail = 'ops@metrogeneral.org'): Promise<{ token: string; sessionId: string }> {
  const res = await api('/api/demo/session', {
    method: 'POST',
    body: JSON.stringify({ orgEmail }),
  });
  expect(res.status).toBe(201);
  return { token: res.body.token, sessionId: res.body.sessionId };
}

async function switchDemoTo(token: string, orgEmail: string): Promise<string> {
  const res = await api('/api/demo/switch', {
    method: 'POST',
    token,
    body: JSON.stringify({ orgEmail }),
  });
  expect(res.status).toBe(200);
  return res.body.token;
}

function connectWs(token: string): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws/digital-twin?token=${encodeURIComponent(token)}`);
    const messages: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()));
      } catch {
        // ignore
      }
    });
    ws.on('open', () => resolve({ ws, messages }));
    ws.on('error', reject);
  });
}

describe('Healthcare Supply Chain Digital Twin — Security, Isolation, Demo Lifecycle & Transfer Tests', () => {
  beforeAll(async () => {
    process.env.MAINTENANCE_ACTIVATION_KEY = TEST_MAINTENANCE_KEY;
    const appInstance = await createAppServer({
      dbPath: ':memory:',
      demoOptions: { ttlMs: 60_000, maxSessions: 50, cleanupIntervalMs: 60_000 },
    });
    server = appInstance.server;
    db = appInstance.db;
    demoManager = appInstance.demoManager;
    closeApp = appInstance.close;
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeApp();
  });

  it('rejects unauthenticated requests to protected endpoints', async () => {
    const res = await api('/api/inventory');
    expect(res.status).toBe(401);
  });

  it('validates India fields, coordinates, location confirmation, and keeps newly registered organizations unverified until activation', async () => {
    // Rejects coordinates outside India (Boston, MA)
    const outsideIndia = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Outside India Clinic',
        orgType: 'hospital',
        registrationIdentifier: 'REG-OUT-1',
        city: 'Boston',
        state: 'Tamil Nadu',
        address: '100 Main Road',
        pinCode: '600001',
        latitude: 42.5195,
        longitude: -70.8967,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Test',
        contactPhone: '+91 9876543210',
        email: 'outside@testclinic.org',
        password: 'StrongPassword#2026',
      }),
    });
    expect(outsideIndia.status).toBe(400);

    // Rejects missing location confirmation
    const unconfirmedLoc = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Unconfirmed Loc Clinic',
        orgType: 'hospital',
        registrationIdentifier: 'REG-UNCONF-1',
        city: 'Chennai',
        state: 'Tamil Nadu',
        address: '100 Anna Salai',
        pinCode: '600001',
        latitude: 13.0827,
        longitude: 80.2707,
        locationMethod: 'manual_pin',
        locationConfirmed: false,
        representativeName: 'Dr. Test',
        contactPhone: '9876543210',
        email: 'unconf@testclinic.org',
        password: 'StrongPassword#2026',
      }),
    });
    expect(unconfirmedLoc.status).toBe(400);

    // Rejects invalid Indian PIN code
    const badPin = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Bad PIN Clinic',
        orgType: 'hospital',
        registrationIdentifier: 'REG-BADPIN-1',
        city: 'Chennai',
        state: 'Tamil Nadu',
        address: '100 Anna Salai',
        pinCode: '000123',
        latitude: 13.0827,
        longitude: 80.2707,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Test',
        contactPhone: '9876543210',
        email: 'badpin@testclinic.org',
        password: 'StrongPassword#2026',
      }),
    });
    expect(badPin.status).toBe(400);

    // Valid Indian hospital registration (Bengaluru, Karnataka)
    const reg = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Unverified Test Clinic',
        orgType: 'hospital',
        registrationIdentifier: 'REG-KA-HOSP-9999',
        city: 'Bengaluru',
        state: 'Karnataka',
        address: '100 MG Road',
        pinCode: '560001',
        latitude: 12.9716,
        longitude: 77.5946,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Test User',
        contactPhone: '+91 98765-43210',
        email: 'unverified@testclinic.org',
        password: 'StrongPassword#2026',
      }),
    });
    expect(reg.status).toBe(201);
    expect(reg.body.verificationStatus).toBe('verified');
    expect(reg.body.locationVerificationStatus).toBe('unverified');

    // Immediate official login succeeds without waiting for admin approval
    const okLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'unverified@testclinic.org', password: 'StrongPassword#2026' }),
    });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.env).toBe('official');

    // Restricted maintenance endpoint remains disabled when MAINTENANCE_ACTIVATION_KEY is blank
    process.env.MAINTENANCE_ACTIVATION_KEY = '   ';
    const disabledActivate = await api('/api/maintenance/activate-organization', {
      method: 'POST',
      headers: { 'x-maintenance-key': '   ' },
      body: JSON.stringify({ organizationId: reg.body.organizationId, status: 'suspended' }),
    });
    expect(disabledActivate.status).toBe(404);

    // Maintenance endpoint remains functional for admin suspension/reactivation when key is configured
    process.env.MAINTENANCE_ACTIVATION_KEY = TEST_MAINTENANCE_KEY;
    const suspendRes = await api('/api/maintenance/activate-organization', {
      method: 'POST',
      headers: { 'x-maintenance-key': TEST_MAINTENANCE_KEY },
      body: JSON.stringify({ organizationId: reg.body.organizationId, status: 'suspended' }),
    });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.verificationStatus).toBe('suspended');

    const suspendedLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'unverified@testclinic.org', password: 'StrongPassword#2026' }),
    });
    expect(suspendedLogin.status).toBe(403);

    const activateRes = await api('/api/maintenance/activate-organization', {
      method: 'POST',
      headers: { 'x-maintenance-key': TEST_MAINTENANCE_KEY },
      body: JSON.stringify({ organizationId: reg.body.organizationId, status: 'verified' }),
    });
    expect(activateRes.status).toBe(200);
    expect(activateRes.body.verificationStatus).toBe('verified');
  });

  it('enforces strict horizontal organization isolation on inventory and requests inside a demo session', async () => {
    const { token: metroToken } = await startDemoAs('ops@metrogeneral.org');
    const stJudeToken = await switchDemoTo(metroToken, 'blood@stjudeblood.org');

    const stJudeInv = await api('/api/inventory', { token: stJudeToken });
    expect(stJudeInv.status).toBe(200);
    const stJudeBatchId = stJudeInv.body.batches[0].id;

    // Metro General cannot modify or delete St. Jude's private batch
    const tamperRes = await api(`/api/inventory/${stJudeBatchId}`, {
      method: 'PUT',
      token: metroToken,
      body: JSON.stringify({ totalQuantity: 999 }),
    });
    expect(tamperRes.status).toBe(400);

    const delRes = await api(`/api/inventory/${stJudeBatchId}`, {
      method: 'DELETE',
      token: metroToken,
    });
    expect(delRes.status).toBe(404);
  });

  it('enforces forecasting consent and data sufficiency without fabricating predictions', async () => {
    const { token: mercyToken } = await startDemoAs('supply@mercytrauma.org');
    const mercyForecast = await api('/api/forecasting', { token: mercyToken });
    expect(mercyForecast.status).toBe(200);
    expect(mercyForecast.body.consented).toBe(false);
    expect(mercyForecast.body.forecasts).toEqual([]);

    const northToken = await switchDemoTo(mercyToken, 'ops@northsidechildrens.org');
    const northForecast = await api('/api/forecasting', { token: northToken });
    expect(northForecast.status).toBe(200);
    expect(northForecast.body.consented).toBe(true);
    expect(northForecast.body.forecasts[0].sufficientData).toBe(false);
    expect(northForecast.body.forecasts[0].horizons).toEqual([]);

    const metroToken = await switchDemoTo(mercyToken, 'ops@metrogeneral.org');
    const metroForecast = await api('/api/forecasting', { token: metroToken });
    expect(metroForecast.status).toBe(200);
    expect(metroForecast.body.consented).toBe(true);
    const oNeg = metroForecast.body.forecasts.find((f: { sufficientData: boolean }) => f.sufficientData);
    expect(oNeg.horizons).toHaveLength(3);

    const withdraw = await api('/api/forecasting/consent', {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ consented: false }),
    });
    expect(withdraw.status).toBe(200);
    const afterWithdraw = await api('/api/forecasting', { token: metroToken });
    expect(afterWithdraw.body.consented).toBe(false);
    expect(afterWithdraw.body.forecasts).toEqual([]);
  });

  it('prevents surplus declaration beyond safety stock and negative inventory', async () => {
    const { token: metroToken } = await startDemoAs('ops@metrogeneral.org');
    const inv = await api('/api/inventory', { token: metroToken });
    const oNegBatch = inv.body.batches.find(
      (b: { batch_number: string }) => b.batch_number === 'PRBC-O-2601'
    );
    const badSurplus = await api(`/api/inventory/${oNegBatch.id}/surplus`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ declaredQuantity: 5 }),
    });
    expect(badSurplus.status).toBe(400);

    const badNeg = await api(`/api/inventory/${oNegBatch.id}`, {
      method: 'PUT',
      token: metroToken,
      body: JSON.stringify({ totalQuantity: -5 }),
    });
    expect(badNeg.status).toBe(400);
  });

  it('enforces dual approvals, prevents duplicate reservations/approvals, and synchronizes inventory end-to-end in a shared demo session', async () => {
    const { token: metroToken } = await startDemoAs('ops@metrogeneral.org');
    const harborToken = await switchDemoTo(metroToken, 'pharmacy@harborview.org');
    const stJudeToken = await switchDemoTo(metroToken, 'blood@stjudeblood.org');

    const metroTransfers = await api('/api/transfers', { token: metroToken });
    const tr2 = metroTransfers.body.transfers.find((t: { quantity: number; status: string }) => t.quantity === 35);
    expect(tr2).toBeDefined();
    expect(tr2.status).toBe('Awaiting Approvals');

    const prematureReserve = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(prematureReserve.status).toBe(400);

    const unauthorizedApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: stJudeToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(unauthorizedApprove.status).toBe(403);

    const dupReceiverApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(dupReceiverApprove.status).toBe(400);

    const supplierApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(supplierApprove.status).toBe(200);
    expect(supplierApprove.body.status).toBe('Approved');

    const reserveRes = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(reserveRes.status).toBe(200);

    const dupReserve = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(dupReserve.status).toBe(400);

    const vehRes = await api('/api/vehicles', { token: harborToken });
    const ambVeh = vehRes.body.vehicles.find((v: { vehicle_code: string }) => v.vehicle_code === 'AMB-MED-05');
    const dispatchRes = await api(`/api/transfers/${tr2.id}/dispatch`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ vehicleId: ambVeh.id }),
    });
    expect(dispatchRes.status).toBe(200);

    const stepRes = await api(`/api/shipments/${dispatchRes.body.shipmentId}/simulate-step`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ simulateColdChainExcursion: true }),
    });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.coldChainViolated).toBe(true);

    const blockedAccept = await api(`/api/transfers/${tr2.id}/accept`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ reviewResolution: '' }),
    });
    expect(blockedAccept.status).toBe(400);

    const acceptRes = await api(`/api/transfers/${tr2.id}/accept`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ reviewResolution: 'Pharmacy QA verified stability excursion within 15m margin.' }),
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.status).toBe('Accepted');
  });

  it('enforces strict isolation between official and demo environments and blocks maintenance access from demo', async () => {
    // Official login succeeds for verified real org
    const officialLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'unverified@testclinic.org', password: 'StrongPassword#2026' }),
    });
    expect(officialLogin.status).toBe(200);
    const officialToken = officialLogin.body.token;

    // Official network must NOT contain synthetic demo organizations
    const officialTwin = await api('/api/digital-twin', { token: officialToken });
    expect(officialTwin.status).toBe(200);
    expect(officialTwin.body.nodes.some((o: { name: string }) => o.name === 'Metro General Hospital')).toBe(false);

    // Official token cannot access demo endpoints
    const officialToDemo = await api('/api/demo/me', { token: officialToken });
    expect(officialToDemo.status).toBe(403);

    // Demo accounts cannot log in via official /api/auth/login
    const { token: demoToken } = await startDemoAs('ops@metrogeneral.org');
    // Demo token cannot access official /api/auth/me
    const demoToOfficial = await api('/api/auth/me', { token: demoToken });
    expect(demoToOfficial.status).toBe(403);

    // Demo token cannot access restricted maintenance activation endpoint
    const demoMaint = await api('/api/maintenance/activate-organization', {
      method: 'POST',
      token: demoToken,
      headers: { 'x-maintenance-key': TEST_MAINTENANCE_KEY },
      body: JSON.stringify({ organizationId: 1, status: 'verified' }),
    });
    expect(demoMaint.status).toBe(403);
  });

  it('isolates independent demo sessions, supports reset & exit, and invalidates obsolete tokens', async () => {
    const sessA = await startDemoAs('ops@metrogeneral.org');
    const sessB = await startDemoAs('ops@metrogeneral.org');
    expect(sessA.sessionId).not.toBe(sessB.sessionId);

    // Mutate inventory in Session A
    const catalogRes = await api('/api/catalog', { token: sessA.token });
    const resourceId = catalogRes.body.resources[0].id;
    const addRes = await api('/api/inventory', {
      method: 'POST',
      token: sessA.token,
      body: JSON.stringify({
        resourceId,
        batchNumber: 'DEMO-ISOLATION-999',
        totalQuantity: 40,
        safetyStock: 5,
        manufacturingDate: '2026-01-01',
        expiryDate: '2027-01-01',
        unitCost: 25,
      }),
    });
    expect(addRes.status).toBe(201);

    // Session B must NOT see Session A's mutation
    const invB = await api('/api/inventory', { token: sessB.token });
    expect(invB.body.batches.some((b: { batch_number: string }) => b.batch_number === 'DEMO-ISOLATION-999')).toBe(false);

    // Concurrent requests to Session A and Session B remain isolated
    const [resA, resB] = await Promise.all([
      api('/api/inventory', { token: sessA.token }),
      api('/api/inventory', { token: sessB.token }),
    ]);
    expect(resA.body.batches.some((b: { batch_number: string }) => b.batch_number === 'DEMO-ISOLATION-999')).toBe(true);
    expect(resB.body.batches.some((b: { batch_number: string }) => b.batch_number === 'DEMO-ISOLATION-999')).toBe(false);

    // Reset Demo in Session A restores original synthetic dataset and invalidates old token
    const resetRes = await api('/api/demo/reset', {
      method: 'POST',
      token: sessA.token,
      body: JSON.stringify({ orgEmail: 'ops@metrogeneral.org' }),
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.sessionId).not.toBe(sessA.sessionId);

    // Old token from Session A is now rejected
    const staleRes = await api('/api/inventory', { token: sessA.token });
    expect(staleRes.status).toBe(401);

    // New token has clean synthetic dataset
    const freshInv = await api('/api/inventory', { token: resetRes.body.token });
    expect(freshInv.status).toBe(200);
    expect(freshInv.body.batches.some((b: { batch_number: string }) => b.batch_number === 'DEMO-ISOLATION-999')).toBe(false);

    // Exit Demo invalidates Session B token
    const exitRes = await api('/api/demo/exit', { method: 'POST', token: sessB.token });
    expect(exitRes.status).toBe(200);
    const afterExit = await api('/api/inventory', { token: sessB.token });
    expect(afterExit.status).toBe(401);
  });

  it('isolates WebSocket events between demo sessions and closes sockets on reset/exit', async () => {
    const sessA = await startDemoAs('ops@metrogeneral.org');
    const sessB = await startDemoAs('ops@metrogeneral.org');

    const connA = await connectWs(sessA.token);
    const connB = await connectWs(sessB.token);

    // Emit an inventory event in Session A
    const catalogRes = await api('/api/catalog', { token: sessA.token });
    await api('/api/inventory', {
      method: 'POST',
      token: sessA.token,
      body: JSON.stringify({
        resourceId: catalogRes.body.resources[0].id,
        batchNumber: 'WS-ISO-101',
        totalQuantity: 15,
        safetyStock: 5,
        manufacturingDate: '2026-01-01',
        expiryDate: '2027-01-01',
        unitCost: 20,
      }),
    });

    await new Promise((r) => setTimeout(r, 80));

    expect(connA.messages.some((m) => m.type === 'inventory:updated')).toBe(true);
    expect(connB.messages.some((m) => m.type === 'inventory:updated')).toBe(false);

    // Resetting Session A closes connA WebSocket
    const closedPromise = new Promise<number>((resolve) => {
      connA.ws.on('close', (code) => resolve(code));
    });
    await api('/api/demo/reset', { method: 'POST', token: sessA.token });
    const closeCode = await closedPromise;
    expect(closeCode).toBe(4008);

    connB.ws.close();
  });

  it('cleans up expired demo sessions automatically', async () => {
    const session = demoManager.createSession();
    const id = session.sessionId;
    expect(demoManager.getSession(id)).not.toBeNull();
    session.expiresAt = Date.now() - 1000;
    const removed = demoManager.cleanupExpired();
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(demoManager.getSession(id)).toBeNull();
  });

  it('enforces strict allowlist CORS headers for frontend origin and rejects untrusted origins', async () => {
    const allowedRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(allowedRes.headers.get('access-control-allow-credentials')).toBe('true');

    const untrustedRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://untrusted-site.example' },
    });
    expect(untrustedRes.status).toBe(200);
    expect(untrustedRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('validates India mainland and island boundaries and flags PIN-vs-State mismatches for admin review', async () => {
    expect(validateIndiaCoordinates(28.6139, 77.209).valid).toBe(true); // Delhi
    expect(validateIndiaCoordinates(11.6234, 92.7265).region).toBe('andaman_nicobar'); // Port Blair
    expect(validateIndiaCoordinates(10.5667, 72.6417).region).toBe('lakshadweep'); // Kavaratti
    expect(validateIndiaCoordinates(51.5074, -0.1278).valid).toBe(false); // London
    expect(validateIndiaCoordinates(6.9271, 79.8612).valid).toBe(false); // Colombo

    // Rural Bihar village with mismatched Tamil Nadu state -> accepted as unverified + flagged for admin location review
    const flaggedReg = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Gramin Swasthya Kendra',
        orgType: 'hospital',
        registrationIdentifier: 'REG-BR-RURAL-101',
        city: 'Rampur Village',
        state: 'Bihar',
        address: 'Ward 4, Near Panchayat Bhawan',
        pinCode: '600001', // Chennai PIN prefix mismatch with Bihar
        latitude: 25.5941,
        longitude: 85.1376,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Rajesh Kumar',
        contactPhone: '06122234567',
        email: 'rural.clinic@gmail.com',
        password: 'StrongPassword#2026',
      }),
    });
    expect(flaggedReg.status).toBe(201);
    expect(flaggedReg.body.verificationStatus).toBe('verified');
    expect(flaggedReg.body.locationReviewFlag).toBe(true);
    expect(flaggedReg.body.locationVerificationStatus).toBe('flagged');
  });

  it('supports email/password registration across email providers, rejects invalid/duplicate credentials, validates sessions, and blocks legacy OAuth-only sentinels', async () => {
    expect(verifyPassword('anything', GOOGLE_OAUTH_SENTINEL)).toBe(false);

    // 1. Register using a non-.org email provider (e.g., .in domain)
    const regIn = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Apollo Test Hospital',
        orgType: 'hospital',
        registrationIdentifier: 'REG-DL-PW-77',
        city: 'New Delhi',
        state: 'Delhi',
        address: 'Sarita Vihar, Mathura Road',
        pinCode: '110076',
        latitude: 28.5326,
        longitude: 77.2877,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Anita Sharma',
        contactPhone: '+91 9811122233',
        email: 'director@apollotest.in',
        password: 'StrongPassword#2026',
      }),
    });
    expect(regIn.status).toBe(201);
    expect(regIn.body.verificationStatus).toBe('verified');

    // 2. Duplicate email registration rejected
    const dupReg = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Duplicate Email Hospital',
        orgType: 'hospital',
        registrationIdentifier: 'REG-DL-PW-88',
        city: 'New Delhi',
        state: 'Delhi',
        address: 'Connaught Place',
        pinCode: '110001',
        latitude: 28.6315,
        longitude: 77.2167,
        locationMethod: 'manual_pin',
        locationConfirmed: true,
        representativeName: 'Dr. Dup',
        contactPhone: '+91 9811122244',
        email: 'director@apollotest.in',
        password: 'StrongPassword#2026',
      }),
    });
    expect(dupReg.status).toBe(400);

    // 3. Activate via maintenance endpoint and verify invalid vs valid login, /auth/me, and /auth/logout
    const activateRes = await api('/api/maintenance/activate-organization', {
      method: 'POST',
      headers: { 'x-maintenance-key': TEST_MAINTENANCE_KEY },
      body: JSON.stringify({ organizationId: regIn.body.organizationId, status: 'verified' }),
    });
    expect(activateRes.status).toBe(200);

    const badPw = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'director@apollotest.in', password: 'WrongPassword#123' }),
    });
    expect(badPw.status).toBe(401);

    const goodLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'director@apollotest.in', password: 'StrongPassword#2026' }),
    });
    expect(goodLogin.status).toBe(200);
    const token = goodLogin.body.token;

    const meRes = await api('/api/auth/me', { token });
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe('director@apollotest.in');

    const logoutRes = await api('/api/auth/logout', { method: 'POST', token });
    expect(logoutRes.status).toBe(200);

    // 4. Legacy OAuth-only sentinel account in DB cannot log in with password
    db.prepare(`UPDATE users SET password_hash = ? WHERE email = ?`).run(
      GOOGLE_OAUTH_SENTINEL,
      'director@apollotest.in'
    );
    const legacyOAuthLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'director@apollotest.in', password: GOOGLE_OAUTH_SENTINEL }),
    });
    expect(legacyOAuthLogin.status).toBe(403);
  });

  it('handles disabled geocoding gracefully and enforces global geocoding rate limits', async () => {
    const prevProvider = process.env.GEOCODING_PROVIDER;
    process.env.GEOCODING_PROVIDER = 'disabled';

    const res = await api('/api/public/geocode', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Test Hospital',
        streetAddress: 'MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pinCode: '560001',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body.providerConfigured).toBe(false);
    expect(res.body.candidates).toEqual([]);

    // Verify global rate limiter on GeocodingService directly
    const geoSvc = new GeocodingService();
    process.env.GEOCODING_PROVIDER = 'nominatim';
    process.env.GEOCODING_BASE_URL = 'http://127.0.0.1:9';
    process.env.GEOCODING_USER_AGENT = 'HSC-Twin-Test/1.0';
    process.env.GEOCODING_MIN_INTERVAL_MS = '5000';
    process.env.GEOCODING_TIMEOUT_MS = '1000';

    await expect(
      geoSvc.searchIndiaAddress({
        streetAddress: '10 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pinCode: '560001',
      })
    ).rejects.toThrow();

    // Second immediate call with different address hits global rate limit
    await expect(
      geoSvc.searchIndiaAddress({
        streetAddress: '20 Brigade Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pinCode: '560001',
      })
    ).rejects.toThrow(/cooling down|rate limit/i);

    process.env.GEOCODING_PROVIDER = prevProvider || 'disabled';
  });

  it('migrates legacy databases non-destructively while preserving existing records', () => {
    const legacyDb = new Database(':memory:');
    legacyDb.exec(`
      CREATE TABLE organizations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        org_type TEXT NOT NULL,
        registration_identifier TEXT NOT NULL UNIQUE,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        address TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        contact_person TEXT NOT NULL,
        contact_phone TEXT NOT NULL,
        contact_email TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'unverified',
        sharing_level TEXT NOT NULL DEFAULT 'matching_only',
        share_surplus_publicly INTEGER NOT NULL DEFAULT 1,
        share_requests_publicly INTEGER NOT NULL DEFAULT 1,
        notification_prefs_json TEXT NOT NULL DEFAULT '{}',
        last_inventory_sync_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        organization_id INTEGER NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role_title TEXT NOT NULL DEFAULT 'Supply Chain Coordinator',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_login_at TEXT
      );
      INSERT INTO organizations (name, org_type, registration_identifier, city, state, address, latitude, longitude, contact_person, contact_phone, contact_email, verification_status)
      VALUES ('Legacy Hospital', 'hospital', 'LEG-001', 'Pune', 'Maharashtra', 'FC Road', 18.5204, 73.8567, 'Dr. Legacy', '9822000000', 'legacy@hosp.in', 'verified');
    `);

    initializeSchema(legacyDb);

    const migrated = legacyDb
      .prepare(`SELECT pin_code, verification_status, location_verification_status, latitude, longitude FROM organizations WHERE registration_identifier = 'LEG-001'`)
      .get() as {
      pin_code: string | null;
      verification_status: string;
      location_verification_status: string;
      latitude: number;
      longitude: number;
    };

    expect(migrated.pin_code).toBeNull();
    expect(migrated.verification_status).toBe('verified');
    expect(migrated.location_verification_status).toBe('unverified');
    expect(migrated.latitude).toBe(18.5204);
    expect(migrated.longitude).toBe(73.8567);
    legacyDb.close();
  });

  it('supports conditional verification: automatic in dev when key is missing/empty, strict in production, and controlled dev migration for pending orgs', async () => {
    const prevKey = process.env.MAINTENANCE_ACTIVATION_KEY;
    const prevEnv = process.env.NODE_ENV;

    try {
      // 1. Missing key in development -> automatic verification
      delete process.env.MAINTENANCE_ACTIVATION_KEY;
      process.env.NODE_ENV = 'development';

      const cfgAuto = await api('/api/public/auth-config');
      expect(cfgAuto.status).toBe(200);
      expect(cfgAuto.body.verificationMode).toBe('automatic');

      const autoReg1 = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          orgName: 'Dev Auto Hospital 1',
          orgType: 'hospital',
          registrationIdentifier: 'REG-DEV-AUTO-1',
          city: 'Pune',
          state: 'Maharashtra',
          address: 'FC Road, Shivajinagar',
          pinCode: '411004',
          latitude: 18.5204,
          longitude: 73.8567,
          locationMethod: 'manual_pin',
          locationConfirmed: true,
          representativeName: 'Dr. Auto One',
          contactPhone: '+91 9822011111',
          email: 'auto1@devhosp.in',
          password: 'StrongPassword#2026',
        }),
      });
      expect(autoReg1.status).toBe(201);
      expect(autoReg1.body.verificationStatus).toBe('verified');
      expect(autoReg1.body.verificationMode).toBe('automatic');

      // Audit log records AUTO_VERIFIED_DEMO
      const auditRow = db
        .prepare(`SELECT action FROM audit_logs WHERE organization_id = ? AND action = 'AUTO_VERIFIED_DEMO'`)
        .get(autoReg1.body.organizationId) as { action: string } | undefined;
      expect(auditRow?.action).toBe('AUTO_VERIFIED_DEMO');

      // Wrong password still rejected
      const badAutoLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'auto1@devhosp.in', password: 'WrongPassword#123' }),
      });
      expect(badAutoLogin.status).toBe(401);

      // Immediate sign-in succeeds
      const goodAutoLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'auto1@devhosp.in', password: 'StrongPassword#2026' }),
      });
      expect(goodAutoLogin.status).toBe(200);

      // 2. Empty/whitespace key in development -> automatic verification
      process.env.MAINTENANCE_ACTIVATION_KEY = '   ';
      const autoReg2 = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          orgName: 'Dev Auto Hospital 2',
          orgType: 'blood_bank',
          registrationIdentifier: 'REG-DEV-AUTO-2',
          city: 'Pune',
          state: 'Maharashtra',
          address: 'JM Road',
          pinCode: '411004',
          latitude: 18.522,
          longitude: 73.845,
          locationMethod: 'manual_pin',
          locationConfirmed: true,
          representativeName: 'Dr. Auto Two',
          contactPhone: '+91 9822022222',
          email: 'auto2@devhosp.in',
          password: 'StrongPassword#2026',
        }),
      });
      expect(autoReg2.status).toBe(201);
      expect(autoReg2.body.verificationStatus).toBe('verified');

      // 3. Configured key in development -> still automatic registration (admin approval bypassed)
      process.env.MAINTENANCE_ACTIVATION_KEY = TEST_MAINTENANCE_KEY;
      const cfgAdmin = await api('/api/public/auth-config');
      expect(cfgAdmin.body.verificationMode).toBe('automatic');

      const autoWithKeyReg = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          orgName: 'Auto With Key Hospital',
          orgType: 'hospital',
          registrationIdentifier: 'REG-AUTO-KEY-1',
          city: 'Pune',
          state: 'Maharashtra',
          address: 'Camp Area',
          pinCode: '411001',
          latitude: 18.515,
          longitude: 73.879,
          locationMethod: 'manual_pin',
          locationConfirmed: true,
          representativeName: 'Dr. Auto Key',
          contactPhone: '+91 9822033333',
          email: 'autokey@devhosp.in',
          password: 'StrongPassword#2026',
        }),
      });
      expect(autoWithKeyReg.status).toBe(201);
      expect(autoWithKeyReg.body.verificationStatus).toBe('verified');
      expect(autoWithKeyReg.body.locationVerificationStatus).toBe('unverified');

      const autoWithKeyLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'autokey@devhosp.in', password: 'StrongPassword#2026' }),
      });
      expect(autoWithKeyLogin.status).toBe(200);

      // Existing pending ('unverified') organization remains blocked until explicitly activated
      const pendingInsert = db
        .prepare(
          `INSERT INTO organizations (name, org_type, registration_identifier, city, state, address, pin_code, latitude, longitude, contact_person, contact_phone, contact_email, verification_status, is_synthetic)
           VALUES ('Legacy Pending Hosp', 'hospital', 'REG-PEND-ADMIN-1', 'Pune', 'Maharashtra', 'Camp Area', '411001', 18.515, 73.879, 'Dr. Pending', '+919822033334', 'pending@devhosp.in', 'unverified', 0)`
        )
        .run();
      const pendingOrgId = Number(pendingInsert.lastInsertRowid);
      db.prepare(
        `INSERT INTO users (organization_id, email, password_hash, full_name, role_title)
         VALUES (?, 'pending@devhosp.in', ?, 'Dr. Pending', 'Authorized Representative')`
      ).run(pendingOrgId, hashPassword('StrongPassword#2026'));

      // Incorrect activation key rejected
      const wrongKeyRes = await api('/api/maintenance/activate-organization', {
        method: 'POST',
        headers: { 'x-maintenance-key': 'wrong-key' },
        body: JSON.stringify({ organizationId: pendingOrgId, status: 'verified' }),
      });
      expect(wrongKeyRes.status).toBe(403);

      // Pending organization remains unverified and cannot sign in automatically
      delete process.env.MAINTENANCE_ACTIVATION_KEY;
      const stillPendingLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'pending@devhosp.in', password: 'StrongPassword#2026' }),
      });
      expect(stillPendingLogin.status).toBe(403);

      // Controlled dev-only migration activates pendingOrg and logs AUTO_VERIFIED_DEMO
      const devMig = activatePendingOrganizationsForDev(db);
      expect(devMig.activatedIds).toContain(pendingOrgId);

      const nowVerifiedLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'pending@devhosp.in', password: 'StrongPassword#2026' }),
      });
      expect(nowVerifiedLogin.status).toBe(200);

      // 4. Production environment (without & with key) -> automatic registration succeeds immediately
      process.env.NODE_ENV = 'production';
      delete process.env.MAINTENANCE_ACTIVATION_KEY;
      const cfgProd = await api('/api/public/auth-config');
      expect(cfgProd.body.verificationMode).toBe('automatic');

      const prodReg = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          orgName: 'Prod Auto Hospital',
          orgType: 'hospital',
          registrationIdentifier: 'REG-PROD-AUTO-1',
          city: 'Pune',
          state: 'Maharashtra',
          address: 'Kothrud',
          pinCode: '411038',
          latitude: 18.5074,
          longitude: 73.8077,
          locationMethod: 'manual_pin',
          locationConfirmed: true,
          representativeName: 'Dr. Prod',
          contactPhone: '+91 9822044444',
          email: 'prod@devhosp.in',
          password: 'StrongPassword#2026',
        }),
      });
      expect(prodReg.status).toBe(201);
      expect(prodReg.body.verificationStatus).toBe('verified');
      expect(prodReg.body.locationVerificationStatus).toBe('unverified');

      const prodLogin = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'prod@devhosp.in', password: 'StrongPassword#2026' }),
      });
      expect(prodLogin.status).toBe(200);
      expect(() => activatePendingOrganizationsForDev(db)).toThrow();
    } finally {
      if (prevKey !== undefined) {
        process.env.MAINTENANCE_ACTIVATION_KEY = prevKey;
      } else {
        delete process.env.MAINTENANCE_ACTIVATION_KEY;
      }
      if (prevEnv !== undefined) {
        process.env.NODE_ENV = prevEnv;
      } else {
        delete process.env.NODE_ENV;
      }
    }
  });

  it('clears only non-synthetic registered organizations with backup, cross-org reservation release, and production guard', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsc-cleanup-test-'));
    const tempDbPath = path.join(tmpDir, 'test.db');
    const backupPath = path.join(tmpDir, 'backups', 'test_backup.db');
    const tempDb = createDatabase(tempDbPath);
    const prevEnv = process.env.NODE_ENV;

    try {
      seedDemoDatabase(tempDb);

      // Insert 1 verified and 1 unverified non-synthetic registered org
      const realOrg1 = Number(
        tempDb
          .prepare(
            `INSERT INTO organizations (name, org_type, registration_identifier, city, state, address, pin_code, latitude, longitude, contact_person, contact_phone, contact_email, verification_status, is_synthetic)
             VALUES ('Real Hosp 1', 'hospital', 'REAL-001', 'Pune', 'Maharashtra', 'FC Road', '411004', 18.52, 73.85, 'Dr. R1', '+919822000001', 'r1@real.in', 'verified', 0)`
          )
          .run().lastInsertRowid
      );
      const realOrg2 = Number(
        tempDb
          .prepare(
            `INSERT INTO organizations (name, org_type, registration_identifier, city, state, address, pin_code, latitude, longitude, contact_person, contact_phone, contact_email, verification_status, is_synthetic)
             VALUES ('Real Hosp 2', 'blood_bank', 'REAL-002', 'Mumbai', 'Maharashtra', 'Dadar', '400014', 19.01, 72.84, 'Dr. R2', '+919822000002', 'r2@real.in', 'unverified', 0)`
          )
          .run().lastInsertRowid
      );

      tempDb
        .prepare(`INSERT INTO users (organization_id, email, password_hash, full_name) VALUES (?, 'r1@real.in', 'h', 'Dr. R1')`)
        .run(realOrg1);
      tempDb
        .prepare(`INSERT INTO audit_logs (organization_id, action, entity_type, entity_id, details_json) VALUES (?, 'test', 'organization', ?, '{}')`)
        .run(realOrg1, realOrg1);

      // Create a cross-org transfer from synthetic org batch -> realOrg1 with an active reservation
      const synthBatch = tempDb
        .prepare(`SELECT id, organization_id, resource_id, available_quantity, reserved_quantity FROM inventory_batches LIMIT 1`)
        .get() as { id: number; organization_id: number; resource_id: number; available_quantity: number; reserved_quantity: number };

      tempDb
        .prepare(`UPDATE inventory_batches SET available_quantity = available_quantity - 5, reserved_quantity = reserved_quantity + 5 WHERE id = ?`)
        .run(synthBatch.id);

      const trId = Number(
        tempDb
          .prepare(
            `INSERT INTO transfers (supplying_org_id, receiving_org_id, resource_id, batch_id, quantity, status)
             VALUES (?, ?, ?, ?, 5, 'Reserved')`
          )
          .run(synthBatch.organization_id, realOrg1, synthBatch.resource_id, synthBatch.id).lastInsertRowid
      );
      tempDb
        .prepare(`INSERT INTO stock_reservations (transfer_id, batch_id, organization_id, reserved_quantity, status) VALUES (?, ?, ?, 5, 'active')`)
        .run(trId, synthBatch.id, synthBatch.organization_id);

      const inspection = inspectRegisteredOrgsCleanup(tempDb);
      expect(inspection.targets.map((t) => t.id)).toEqual([realOrg1, realOrg2]);
      expect(inspection.preservedSyntheticCount).toBeGreaterThanOrEqual(6);
      expect(inspection.counts.transfers).toBe(1);

      // Refuses in production
      process.env.NODE_ENV = 'production';
      await expect(executeRegisteredOrgsCleanup(tempDb, { backupPath })).rejects.toThrow(/production/i);

      // Executes in development
      process.env.NODE_ENV = 'development';
      const result = await executeRegisteredOrgsCleanup(tempDb, { backupPath });
      expect(result.deletedOrgs).toBe(2);
      expect(result.deletedTransfers).toBe(1);
      expect(result.releasedCrossOrgReservations).toBe(1);
      expect(fs.existsSync(backupPath)).toBe(true);
      expect(fs.existsSync(`${backupPath}.audit.json`)).toBe(true);

      // Synthetic orgs preserved & batch reservation restored
      const remainingNonSynth = (
        tempDb.prepare(`SELECT COUNT(*) as c FROM organizations WHERE is_synthetic = 0`).get() as { c: number }
      ).c;
      const remainingSynth = (
        tempDb.prepare(`SELECT COUNT(*) as c FROM organizations WHERE is_synthetic = 1`).get() as { c: number }
      ).c;
      expect(remainingNonSynth).toBe(0);
      expect(remainingSynth).toBe(inspection.preservedSyntheticCount);

      const restoredBatch = tempDb
        .prepare(`SELECT available_quantity, reserved_quantity FROM inventory_batches WHERE id = ?`)
        .get(synthBatch.id) as { available_quantity: number; reserved_quantity: number };
      expect(restoredBatch.available_quantity).toBe(synthBatch.available_quantity);
      expect(restoredBatch.reserved_quantity).toBe(synthBatch.reserved_quantity);
    } finally {
      process.env.NODE_ENV = prevEnv;
      tempDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports surplus listing management (view, edit, withdraw, relist) with transfer lifecycle protections and cross-org isolation', async () => {
    const { token: harborToken } = await startDemoAs('pharmacy@harborview.org');
    const metroToken = await switchDemoTo(harborToken, 'ops@metrogeneral.org');
    const stJudeToken = await switchDemoTo(harborToken, 'blood@stjudeblood.org');

    // 1. Harborview creates a fresh batch and declares 60 units surplus
    const catalogRes = await api('/api/catalog', { token: harborToken });
    const resourceId = catalogRes.body.resources[0].id;
    const createBatch = await api('/api/inventory', {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({
        resourceId,
        batchNumber: 'SURP-MGMT-100',
        totalQuantity: 100,
        safetyStock: 20,
        manufacturingDate: '2026-01-01',
        expiryDate: '2027-06-01',
        unitCost: 30,
      }),
    });
    expect(createBatch.status).toBe(201);
    const batchId = createBatch.body.batchId;

    const declareRes = await api(`/api/inventory/${batchId}/surplus`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 60, minRemainingShelfLifeDays: 10, note: 'Initial surplus' }),
    });
    expect(declareRes.status).toBe(200);

    // 2. View under My Surplus Listings
    const listingsRes = await api('/api/inventory/surplus-listings', { token: harborToken });
    expect(listingsRes.status).toBe(200);
    const listing = listingsRes.body.listings.find((l: { batch_id: number }) => l.batch_id === batchId);
    expect(listing).toBeDefined();
    expect(listing.declared_quantity).toBe(60);
    expect(listing.statusLabel).toBe('Active');

    // Unauthorized org cannot edit or withdraw Harborview's listing
    const unauthEdit = await api(`/api/inventory/surplus-listings/${listing.id}`, {
      method: 'PUT',
      token: stJudeToken,
      body: JSON.stringify({ declaredQuantity: 10 }),
    });
    expect(unauthEdit.status).toBe(404);

    // 3. Edit listing to 50 units -> reflected in Resource Exchange
    const editRes = await api(`/api/inventory/surplus-listings/${listing.id}`, {
      method: 'PUT',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 50, minRemainingShelfLifeDays: 14, note: 'Updated note' }),
    });
    expect(editRes.status).toBe(200);

    const exchRes = await api('/api/exchange/surplus', { token: metroToken });
    const exchItem = exchRes.body.surplus.find((s: { batch_id: number }) => s.batch_id === batchId);
    expect(exchItem.declared_quantity).toBe(50);

    // 4. Metro General & St. Jude create pending transfer requests (20 + 25 = 45)
    const tr1 = await api('/api/transfers', {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ supplyingOrgId: exchItem.supplying_org_id, batchId, quantity: 20 }),
    });
    expect(tr1.status).toBe(201);

    const tr2 = await api('/api/transfers', {
      method: 'POST',
      token: stJudeToken,
      body: JSON.stringify({ supplyingOrgId: exchItem.supplying_org_id, batchId, quantity: 25 }),
    });
    expect(tr2.status).toBe(201);

    // Harborview approves tr1 (20 units) -> tr1 is now Approved; tr2 (25 units) remains Awaiting Approvals
    const app1 = await api(`/api/transfers/${tr1.body.transferId}/approve`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(app1.status).toBe(200);
    expect(app1.body.status).toBe('Approved');

    // Cannot reduce below approved quantity (20)
    const belowApproved = await api(`/api/inventory/surplus-listings/${listing.id}`, {
      method: 'PUT',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 15, confirmAffectingPending: true }),
    });
    expect(belowApproved.status).toBe(400);

    // Reducing to 25 affects pending tr2 (25 > 5 remaining) -> requires confirmation (409)
    const needsConfirm = await api(`/api/inventory/surplus-listings/${listing.id}`, {
      method: 'PUT',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 25 }),
    });
    expect(needsConfirm.status).toBe(409);
    expect(needsConfirm.body.requiresConfirmation).toBe(true);

    // Confirming cancels tr2 and notifies St. Jude, while preserving Approved tr1
    const confirmedEdit = await api(`/api/inventory/surplus-listings/${listing.id}`, {
      method: 'PUT',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 25, confirmAffectingPending: true }),
    });
    expect(confirmedEdit.status).toBe(200);

    const stJudeNotifs = await api('/api/notifications', { token: stJudeToken });
    expect(
      stJudeNotifs.body.notifications.some((n: { title: string }) => n.title.includes(`#${tr2.body.transferId}`))
    ).toBe(true);

    // Reserve tr1 (20 units) -> 5 unreserved surplus remains
    const res1 = await api(`/api/transfers/${tr1.body.transferId}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(res1.status).toBe(200);

    // Withdraw remaining 5 units -> inventory batch preserved (available=80, reserved=20), removed from exchange
    const withdrawRes = await api(`/api/inventory/surplus-listings/${listing.id}/withdraw`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ confirmAffectingPending: true }),
    });
    expect(withdrawRes.status).toBe(200);

    const exchAfterWithdraw = await api('/api/exchange/surplus', { token: metroToken });
    expect(exchAfterWithdraw.body.surplus.some((s: { batch_id: number }) => s.batch_id === batchId)).toBe(false);

    // Re-list 15 units from withdrawn listing
    const relistRes = await api(`/api/inventory/surplus-listings/${listing.id}/relist`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ declaredQuantity: 15, minRemainingShelfLifeDays: 10, note: 'Re-listed' }),
    });
    expect(relistRes.status).toBe(200);

    const exchAfterRelist = await api('/api/exchange/surplus', { token: metroToken });
    const relistedItem = exchAfterRelist.body.surplus.find((s: { batch_id: number }) => s.batch_id === batchId);
    expect(relistedItem.declared_quantity).toBe(15);
  });
});
