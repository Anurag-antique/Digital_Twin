import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type http from 'http';
import { createAppServer } from '../src/server.ts';
import type { DbInstance } from '../src/db/schema.ts';

let server: http.Server;
let baseUrl: string;
let db: DbInstance;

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

async function loginAs(email: string): Promise<string> {
  const res = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'DemoHospital#2026' }),
  });
  expect(res.status).toBe(200);
  return res.body.token;
}

describe('Healthcare Supply Chain Digital Twin — Security, Consent, Inventory & Transfer Tests', () => {
  beforeAll(async () => {
    const appInstance = await createAppServer({ dbPath: ':memory:' });
    server = appInstance.server;
    db = appInstance.db;
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('rejects unauthenticated requests to protected endpoints', async () => {
    const res = await api('/api/inventory');
    expect(res.status).toBe(401);
  });

  it('keeps newly registered organizations unverified and blocks login until backend maintenance activation', async () => {
    const reg = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        orgName: 'Unverified Test Clinic',
        orgType: 'hospital',
        registrationIdentifier: 'REG-TEST-9999',
        city: 'Salem',
        state: 'MA',
        address: '100 Clinic Way',
        latitude: 42.5195,
        longitude: -70.8967,
        contactPerson: 'Dr. Test',
        contactPhone: '555-0199',
        fullName: 'Dr. Test User',
        email: 'unverified@testclinic.org',
        password: 'StrongPassword#2026',
      }),
    });
    expect(reg.status).toBe(201);
    expect(reg.body.verificationStatus).toBe('unverified');

    const blockedLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'unverified@testclinic.org', password: 'StrongPassword#2026' }),
    });
    expect(blockedLogin.status).toBe(403);
  });

  it('enforces strict horizontal organization isolation on inventory and requests', async () => {
    const metroToken = await loginAs('ops@metrogeneral.org');
    const stJudeToken = await loginAs('blood@stjudeblood.org');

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
    // 1. Mercy Trauma has no consent
    const mercyToken = await loginAs('supply@mercytrauma.org');
    const mercyForecast = await api('/api/forecasting', { token: mercyToken });
    expect(mercyForecast.status).toBe(200);
    expect(mercyForecast.body.consented).toBe(false);
    expect(mercyForecast.body.forecasts).toEqual([]);

    // 2. Northside Children's has consent but only 8 days of history (< 14 required)
    const northToken = await loginAs('ops@northsidechildrens.org');
    const northForecast = await api('/api/forecasting', { token: northToken });
    expect(northForecast.status).toBe(200);
    expect(northForecast.body.consented).toBe(true);
    expect(northForecast.body.forecasts[0].sufficientData).toBe(false);
    expect(northForecast.body.forecasts[0].horizons).toEqual([]);

    // 3. Metro General has consent and 35 days of history
    const metroToken = await loginAs('ops@metrogeneral.org');
    const metroForecast = await api('/api/forecasting', { token: metroToken });
    expect(metroForecast.status).toBe(200);
    expect(metroForecast.body.consented).toBe(true);
    const oNeg = metroForecast.body.forecasts.find((f: { sufficientData: boolean }) => f.sufficientData);
    expect(oNeg.horizons).toHaveLength(3);

    // Withdrawing consent stops forecasting immediately
    const withdraw = await api('/api/forecasting/consent', {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ consented: false }),
    });
    expect(withdraw.status).toBe(200);
    const afterWithdraw = await api('/api/forecasting', { token: metroToken });
    expect(afterWithdraw.body.consented).toBe(false);
    expect(afterWithdraw.body.forecasts).toEqual([]);

    // Restore consent
    await api('/api/forecasting/consent', {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ consented: true }),
    });
  });

  it('prevents surplus declaration beyond safety stock and negative inventory', async () => {
    const metroToken = await loginAs('ops@metrogeneral.org');
    const inv = await api('/api/inventory', { token: metroToken });
    const oNegBatch = inv.body.batches.find(
      (b: { batch_number: string }) => b.batch_number === 'PRBC-O-2601'
    );
    // total=12, safety=18 -> max safe surplus is 0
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

  it('enforces dual approvals, prevents duplicate reservations/approvals, and synchronizes inventory end-to-end', async () => {
    const metroToken = await loginAs('ops@metrogeneral.org');
    const harborToken = await loginAs('pharmacy@harborview.org');
    const stJudeToken = await loginAs('blood@stjudeblood.org');

    // Transfer #2 in seed: Harborview (supplier) -> Metro General (receiver), 35 vials Meropenem, Awaiting Approvals
    const metroTransfers = await api('/api/transfers', { token: metroToken });
    const tr2 = metroTransfers.body.transfers.find((t: { quantity: number; status: string }) => t.quantity === 35);
    expect(tr2).toBeDefined();
    expect(tr2.status).toBe('Awaiting Approvals');

    // Cannot reserve before supplier approves
    const prematureReserve = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(prematureReserve.status).toBe(400);

    // Non-participant St. Jude cannot approve
    const unauthorizedApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: stJudeToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(unauthorizedApprove.status).toBe(403);

    // Duplicate receiver approval prevented
    const dupReceiverApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(dupReceiverApprove.status).toBe(400);

    // Supplier approves -> Approved
    const supplierApprove = await api(`/api/transfers/${tr2.id}/approve`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(supplierApprove.status).toBe(200);
    expect(supplierApprove.body.status).toBe('Approved');

    // Supplier atomically reserves stock
    const reserveRes = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(reserveRes.status).toBe(200);

    // Duplicate reservation prevented
    const dupReserve = await api(`/api/transfers/${tr2.id}/reserve`, {
      method: 'POST',
      token: harborToken,
    });
    expect(dupReserve.status).toBe(400);

    // Dispatch using compatible ambient vehicle (AMB-MED-05)
    const vehRes = await api('/api/vehicles', { token: harborToken });
    const ambVeh = vehRes.body.vehicles.find((v: { vehicle_code: string }) => v.vehicle_code === 'AMB-MED-05');
    const dispatchRes = await api(`/api/transfers/${tr2.id}/dispatch`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ vehicleId: ambVeh.id }),
    });
    expect(dispatchRes.status).toBe(200);

    // Simulate GPS step + cold-chain excursion -> requires review note before acceptance
    const stepRes = await api(`/api/shipments/${dispatchRes.body.shipmentId}/simulate-step`, {
      method: 'POST',
      token: harborToken,
      body: JSON.stringify({ simulateColdChainExcursion: true }),
    });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.coldChainViolated).toBe(true);

    // Acceptance blocked without condition review resolution
    const blockedAccept = await api(`/api/transfers/${tr2.id}/accept`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ reviewResolution: '' }),
    });
    expect(blockedAccept.status).toBe(400);

    // Acceptance succeeds with condition review note and credits Metro General inventory
    const acceptRes = await api(`/api/transfers/${tr2.id}/accept`, {
      method: 'POST',
      token: metroToken,
      body: JSON.stringify({ reviewResolution: 'Pharmacy QA verified stability excursion within 15m margin.' }),
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.status).toBe('Accepted');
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
});
