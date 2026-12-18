import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { createDatabase, DbInstance } from './schema.ts';

export interface CleanupTargetOrg {
  id: number;
  name: string;
  org_type: string;
  verification_status: string;
  contact_email: string;
  created_at: string;
}

export interface CleanupInspection {
  targets: CleanupTargetOrg[];
  preservedSyntheticCount: number;
  counts: {
    organizations: number;
    users: number;
    inventoryBatches: number;
    inventoryHistory: number;
    historicalConsumption: number;
    forecastingConsents: number;
    forecastResults: number;
    resourceRequests: number;
    surplusDeclarations: number;
    matchingRecommendations: number;
    procurementComparisons: number;
    transfers: number;
    transferApprovals: number;
    stockReservations: number;
    shipments: number;
    notifications: number;
    auditLogs: number;
  };
}

export interface CleanupResult {
  deletedOrgs: number;
  deletedTransfers: number;
  releasedCrossOrgReservations: number;
  backupPath: string | null;
  auditSnapshotPath: string | null;
}

function assertDevelopmentEnvironment(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run registered-organization cleanup in production (NODE_ENV=production).');
  }
}

export function inspectRegisteredOrgsCleanup(db: DbInstance, options?: { pendingOnly?: boolean }): CleanupInspection {
  const statusFilter = options?.pendingOnly ? `AND verification_status = 'unverified'` : '';
  const targets = db
    .prepare(
      `SELECT id, name, org_type, verification_status, contact_email, created_at
       FROM organizations
       WHERE is_synthetic = 0 ${statusFilter}
       ORDER BY id ASC`
    )
    .all() as CleanupTargetOrg[];

  const preservedSyntheticCount = (
    db.prepare(`SELECT COUNT(*) as c FROM organizations WHERE is_synthetic = 1`).get() as { c: number }
  ).c;

  if (targets.length === 0) {
    return {
      targets: [],
      preservedSyntheticCount,
      counts: {
        organizations: 0,
        users: 0,
        inventoryBatches: 0,
        inventoryHistory: 0,
        historicalConsumption: 0,
        forecastingConsents: 0,
        forecastResults: 0,
        resourceRequests: 0,
        surplusDeclarations: 0,
        matchingRecommendations: 0,
        procurementComparisons: 0,
        transfers: 0,
        transferApprovals: 0,
        stockReservations: 0,
        shipments: 0,
        notifications: 0,
        auditLogs: 0,
      },
    };
  }

  const ids = targets.map((t) => t.id);
  const ph = ids.map(() => '?').join(', ');
  const countByOrg = (table: string, col = 'organization_id') =>
    (db.prepare(`SELECT COUNT(*) as c FROM ${table} WHERE ${col} IN (${ph})`).get(...ids) as { c: number }).c;

  const transferRows = db
    .prepare(
      `SELECT id FROM transfers
       WHERE supplying_org_id IN (${ph})
          OR receiving_org_id IN (${ph})
          OR batch_id IN (SELECT id FROM inventory_batches WHERE organization_id IN (${ph}))`
    )
    .all(...ids, ...ids, ...ids) as Array<{ id: number }>;
  const trIds = transferRows.map((r) => r.id);
  const trPh = trIds.map(() => '?').join(', ');

  const countByTransfer = (table: string) =>
    trIds.length === 0
      ? 0
      : (db.prepare(`SELECT COUNT(*) as c FROM ${table} WHERE transfer_id IN (${trPh})`).get(...trIds) as { c: number }).c;

  const matchingRecommendations = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM matching_recommendations
         WHERE receiving_org_id IN (${ph}) OR supplying_org_id IN (${ph})`
      )
      .get(...ids, ...ids) as { c: number }
  ).c;

  return {
    targets,
    preservedSyntheticCount,
    counts: {
      organizations: targets.length,
      users: countByOrg('users'),
      inventoryBatches: countByOrg('inventory_batches'),
      inventoryHistory: countByOrg('inventory_history'),
      historicalConsumption: countByOrg('historical_consumption'),
      forecastingConsents: countByOrg('forecasting_consents'),
      forecastResults: countByOrg('forecast_results'),
      resourceRequests: countByOrg('resource_requests'),
      surplusDeclarations: countByOrg('surplus_declarations'),
      matchingRecommendations,
      procurementComparisons: countByOrg('procurement_comparisons'),
      transfers: trIds.length,
      transferApprovals: countByTransfer('transfer_approvals'),
      stockReservations: countByTransfer('stock_reservations'),
      shipments: countByTransfer('shipments'),
      notifications: countByOrg('notifications'),
      auditLogs: countByOrg('audit_logs'),
    },
  };
}

export async function executeRegisteredOrgsCleanup(
  db: DbInstance,
  options?: { backupPath?: string; writeAuditSnapshot?: boolean; pendingOnly?: boolean }
): Promise<CleanupResult> {
  assertDevelopmentEnvironment();

  const inspection = inspectRegisteredOrgsCleanup(db, { pendingOnly: options?.pendingOnly });
  if (inspection.targets.length === 0) {
    return {
      deletedOrgs: 0,
      deletedTransfers: 0,
      releasedCrossOrgReservations: 0,
      backupPath: null,
      auditSnapshotPath: null,
    };
  }

  let backupPath: string | null = options?.backupPath || null;
  if (!backupPath && db.name && db.name !== ':memory:') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.resolve(path.dirname(db.name), 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    backupPath = path.join(backupDir, `hsc_digital_twin_backup_${stamp}.db`);
  }

  let auditSnapshotPath: string | null = null;
  if (backupPath) {
    const backupDir = path.dirname(backupPath);
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    await db.backup(backupPath);

    if (options?.writeAuditSnapshot !== false) {
      const ids = inspection.targets.map((t) => t.id);
      const ph = ids.map(() => '?').join(', ');
      const auditRows = db
        .prepare(`SELECT * FROM audit_logs WHERE organization_id IN (${ph}) ORDER BY id ASC`)
        .all(...ids);
      auditSnapshotPath = `${backupPath}.audit.json`;
      fs.writeFileSync(
        auditSnapshotPath,
        JSON.stringify(
          {
            capturedAt: new Date().toISOString(),
            targets: inspection.targets,
            counts: inspection.counts,
            auditLogs: auditRows,
          },
          null,
          2
        ),
        'utf8'
      );
    }
  }

  const ids = inspection.targets.map((t) => t.id);
  const ph = ids.map(() => '?').join(', ');

  const txResult = db.transaction(() => {
    // 1. Identify all transfers referencing target orgs or their batches (transfers.batch_id is ON DELETE RESTRICT)
    const transferRows = db
      .prepare(
        `SELECT id FROM transfers
         WHERE supplying_org_id IN (${ph})
            OR receiving_org_id IN (${ph})
            OR batch_id IN (SELECT id FROM inventory_batches WHERE organization_id IN (${ph}))`
      )
      .all(...ids, ...ids, ...ids) as Array<{ id: number }>;
    const trIds = transferRows.map((r) => r.id);

    let releasedCrossOrgReservations = 0;
    let affectedVehicleIds: number[] = [];

    if (trIds.length > 0) {
      const trPh = trIds.map(() => '?').join(', ');

      // Release any active stock reservations on preserved (synthetic) organizations' batches
      const activeReservations = db
        .prepare(
          `SELECT sr.batch_id, sr.organization_id, sr.reserved_quantity
           FROM stock_reservations sr
           JOIN organizations o ON o.id = sr.organization_id
           WHERE sr.transfer_id IN (${trPh}) AND sr.status = 'active' AND o.is_synthetic = 1`
        )
        .all(...trIds) as Array<{ batch_id: number; organization_id: number; reserved_quantity: number }>;

      for (const resv of activeReservations) {
        db.prepare(
          `UPDATE inventory_batches
           SET reserved_quantity = MAX(0, reserved_quantity - ?),
               available_quantity = available_quantity + ?,
               last_updated_at = datetime('now')
           WHERE id = ?`
        ).run(resv.reserved_quantity, resv.reserved_quantity, resv.batch_id);
        releasedCrossOrgReservations += 1;
      }

      // Track vehicles assigned to shipments that will be removed
      const vehRows = db
        .prepare(`SELECT DISTINCT vehicle_id FROM shipments WHERE transfer_id IN (${trPh})`)
        .all(...trIds) as Array<{ vehicle_id: number }>;
      affectedVehicleIds = vehRows.map((v) => v.vehicle_id);

      // Delete transfers (cascades to transfer_approvals, stock_reservations, shipments, shipment_events, temperature_readings)
      db.prepare(`DELETE FROM transfers WHERE id IN (${trPh})`).run(...trIds);

      // Reset vehicles that no longer have active shipments
      for (const vehId of affectedVehicleIds) {
        const remaining = (
          db
            .prepare(
              `SELECT COUNT(*) as c FROM shipments
               WHERE vehicle_id = ? AND status IN ('Preparing', 'Dispatched', 'In Transit', 'Delayed', 'Delivered', 'Condition Review Required')`
            )
            .get(vehId) as { c: number }
        ).c;
        if (remaining === 0) {
          db.prepare(`UPDATE vehicles SET status = 'available' WHERE id = ?`).run(vehId);
        }
      }
    }

    // 2. Clean matching_recommendations referencing target orgs
    db.prepare(
      `DELETE FROM matching_recommendations WHERE receiving_org_id IN (${ph}) OR supplying_org_id IN (${ph})`
    ).run(...ids, ...ids);

    // 3. Delete target organizations (cascades to users, inventory_batches, inventory_history,
    //    historical_consumption, forecasting_consents, forecast_results, resource_requests,
    //    surplus_declarations, procurement_comparisons, notifications, audit_logs)
    const delInfo = db.prepare(`DELETE FROM organizations WHERE id IN (${ph})`).run(...ids);

    // 4. Record cleanup operation in digital_twin_events to preserve audit history
    db.prepare(
      `INSERT INTO digital_twin_events (event_key, event_type, source_engine, entity_type, entity_id, payload_json, data_source)
       VALUES (?, 'dev:cleanup_registered_orgs', 'maintenance_cli', 'organization', NULL, ?, 'reported')`
    ).run(
      `dev-cleanup:${Date.now()}`,
      JSON.stringify({
        deletedOrgIds: ids,
        deletedOrgNames: inspection.targets.map((t) => t.name),
        deletedTransfers: trIds.length,
        releasedCrossOrgReservations,
        backupPath,
      })
    );

    return {
      deletedOrgs: delInfo.changes,
      deletedTransfers: trIds.length,
      releasedCrossOrgReservations,
      backupPath,
      auditSnapshotPath,
    };
  });

  return txResult();
}

async function runCli() {
  assertDevelopmentEnvironment();
  const pendingOnly = process.argv.includes('--pending-only');

  const db = createDatabase();
  try {
    const inspection = inspectRegisteredOrgsCleanup(db, { pendingOnly });
    if (inspection.targets.length === 0) {
      console.log(
        pendingOnly
          ? 'No pending (unverified) non-synthetic organizations found. Nothing to delete.'
          : 'No manually registered (non-synthetic) organizations found. Nothing to delete.'
      );
      return;
    }

    console.log('\n=== Registered Organizations Targeted for Deletion (Development Only) ===');
    for (const org of inspection.targets) {
      console.log(
        `  - #${org.id} | ${org.name} (${org.org_type}) | status=${org.verification_status} | email=${org.contact_email}`
      );
    }
    console.log(`\nPreserved synthetic/demo organizations: ${inspection.preservedSyntheticCount}`);
    console.log('Associated records to be removed:');
    console.log(`  - Organizations:            ${inspection.counts.organizations}`);
    console.log(`  - Users:                    ${inspection.counts.users}`);
    console.log(`  - Inventory Batches:        ${inspection.counts.inventoryBatches}`);
    console.log(`  - Inventory History:        ${inspection.counts.inventoryHistory}`);
    console.log(`  - Historical Consumption:   ${inspection.counts.historicalConsumption}`);
    console.log(`  - Forecasting Consents:     ${inspection.counts.forecastingConsents}`);
    console.log(`  - Forecast Results:         ${inspection.counts.forecastResults}`);
    console.log(`  - Resource Requests:        ${inspection.counts.resourceRequests}`);
    console.log(`  - Surplus Declarations:     ${inspection.counts.surplusDeclarations}`);
    console.log(`  - Matching Recommendations: ${inspection.counts.matchingRecommendations}`);
    console.log(`  - Procurement Comparisons:  ${inspection.counts.procurementComparisons}`);
    console.log(`  - Transfers:                ${inspection.counts.transfers}`);
    console.log(`  - Shipments:                ${inspection.counts.shipments}`);
    console.log(`  - Notifications:            ${inspection.counts.notifications}`);
    console.log(`  - Audit Logs:               ${inspection.counts.auditLogs}`);

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>((resolve) => {
      rl.question('\nType "DELETE" to create a backup and permanently remove these records: ', (ans) => {
        rl.close();
        resolve(ans.trim());
      });
    });

    if (answer !== 'DELETE') {
      console.log('Cleanup cancelled. No changes were made.');
      return;
    }

    const result = await executeRegisteredOrgsCleanup(db, { pendingOnly });
    console.log('\nCleanup completed successfully:');
    console.log(`  - Backup created:         ${result.backupPath}`);
    console.log(`  - Audit snapshot saved:   ${result.auditSnapshotPath}`);
    console.log(`  - Organizations deleted:  ${result.deletedOrgs}`);
    console.log(`  - Transfers deleted:      ${result.deletedTransfers}`);
  } finally {
    db.close();
  }
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('clearRegisteredOrgs.ts') || process.argv[1].endsWith('clearRegisteredOrgs.js'));

if (isDirectRun) {
  runCli().catch((err) => {
    console.error('Cleanup failed:', (err as Error).message);
    process.exit(1);
  });
}
