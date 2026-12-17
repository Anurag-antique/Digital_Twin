import { DbInstance } from '../db/schema.ts';

export interface CreateNotificationInput {
  organizationId: number;
  category: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  linkPath?: string;
}

export function createNotification(db: DbInstance, input: CreateNotificationInput): number {
  const res = db
    .prepare(`
      INSERT INTO notifications (organization_id, category, severity, title, message, link_path)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(
      input.organizationId,
      input.category,
      input.severity,
      input.title,
      input.message,
      input.linkPath || '/dashboard'
    );
  return Number(res.lastInsertRowid);
}

export function recordAuditLog(
  db: DbInstance,
  organizationId: number,
  actorUserId: number | null,
  action: string,
  entityType: string,
  entityId: number | null,
  details: Record<string, unknown>
): void {
  db.prepare(`
    INSERT INTO audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(organizationId, actorUserId, action, entityType, entityId, JSON.stringify(details));
}

export function evaluateInventoryAlerts(db: DbInstance, organizationId: number): void {
  const batches = db
    .prepare(`
      SELECT b.id, b.batch_number, b.available_quantity, b.safety_stock, b.expiry_date, b.last_updated_at,
             r.name as resource_name
      FROM inventory_batches b
      JOIN resource_catalog r ON r.id = b.resource_id
      WHERE b.organization_id = ?
    `)
    .all(organizationId) as Array<{
      id: number;
      batch_number: string;
      available_quantity: number;
      safety_stock: number;
      expiry_date: string;
      last_updated_at: string;
      resource_name: string;
    }>;

  const now = Date.now();
  for (const b of batches) {
    const expTime = new Date(b.expiry_date).getTime();
    const daysLeft = Math.ceil((expTime - now) / (1000 * 60 * 60 * 24));
    if (daysLeft <= 7 && daysLeft >= 0 && b.available_quantity > 0) {
      const title = `Near-Expiry Batch: ${b.resource_name}`;
      const exists = db
        .prepare(`SELECT id FROM notifications WHERE organization_id = ? AND title = ? AND is_read = 0`)
        .get(organizationId, title);
      if (!exists) {
        createNotification(db, {
          organizationId,
          category: 'expiry',
          severity: daysLeft <= 3 ? 'critical' : 'warning',
          title,
          message: `Batch ${b.batch_number} (${b.available_quantity} units) expires in ${daysLeft} day(s).`,
          linkPath: '/inventory',
        });
      }
    }

    const updatedMs = new Date(b.last_updated_at.replace(' ', 'T') + 'Z').getTime();
    if (!Number.isNaN(updatedMs) && (now - updatedMs) / (1000 * 60 * 60) > 72) {
      db.prepare(`UPDATE inventory_batches SET is_outdated = 1 WHERE id = ?`).run(b.id);
    }
  }
}
