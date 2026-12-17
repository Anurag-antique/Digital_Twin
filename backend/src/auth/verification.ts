import { DbInstance } from '../db/schema.ts';
import { recordAuditLog } from '../engines/notificationEngine.ts';

export type VerificationMode = 'automatic' | 'administrative' | 'unavailable';

export function getConfiguredMaintenanceKey(): string {
  return (process.env.MAINTENANCE_ACTIVATION_KEY || '').trim();
}

/**
 * Determines organization verification mode from MAINTENANCE_ACTIVATION_KEY and NODE_ENV.
 * Never auto-verifies in production when the maintenance key is missing.
 */
export function getVerificationMode(): VerificationMode {
  const key = getConfiguredMaintenanceKey();
  if (key.length > 0) {
    return 'administrative';
  }
  if (process.env.NODE_ENV === 'production') {
    return 'unavailable';
  }
  return 'automatic';
}

/**
 * Controlled development-only migration to activate previously registered
 * pending organizations when MAINTENANCE_ACTIVATION_KEY is unconfigured.
 */
export function activatePendingOrganizationsForDev(db: DbInstance): {
  activatedIds: number[];
  count: number;
} {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Development-only pending organization activation cannot run in production.');
  }
  if (getConfiguredMaintenanceKey().length > 0) {
    throw new Error('Cannot auto-verify pending organizations while MAINTENANCE_ACTIVATION_KEY is configured.');
  }

  const runMigration = db.transaction(() => {
    const pending = db
      .prepare(`SELECT id FROM organizations WHERE verification_status = 'unverified' AND is_synthetic = 0`)
      .all() as Array<{ id: number }>;

    const activatedIds: number[] = [];
    const updateStmt = db.prepare(`UPDATE organizations SET verification_status = 'verified' WHERE id = ?`);

    for (const row of pending) {
      updateStmt.run(row.id);
      recordAuditLog(db, row.id, null, 'AUTO_VERIFIED_DEMO', 'organization', row.id, {
        verification_status: 'verified',
        reason: 'Controlled development-only activation for previously pending organization',
      });
      activatedIds.push(row.id);
    }

    return { activatedIds, count: activatedIds.length };
  });

  return runMigration();
}
