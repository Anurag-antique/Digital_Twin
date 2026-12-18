import { DbInstance } from '../db/schema.ts';
import { DigitalTwinEngine } from './digitalTwinEngine.ts';
import { createNotification, recordAuditLog } from './notificationEngine.ts';

export class PendingConfirmationError extends Error {
  public readonly statusCode = 409;
  public readonly requiresConfirmation = true;
  public readonly affectedPendingCount: number;
  public readonly affectedPendingQty: number;

  constructor(affectedPendingCount: number, affectedPendingQty: number, message: string) {
    super(message);
    this.name = 'PendingConfirmationError';
    this.affectedPendingCount = affectedPendingCount;
    this.affectedPendingQty = affectedPendingQty;
  }
}

export interface SurplusListingItem {
  id: number;
  batch_id: number;
  resource_id: number;
  resource_name: string;
  category: string;
  unit: string;
  batch_number: string;
  total_quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  safety_stock: number;
  declared_quantity: number;
  min_remaining_shelf_life_days: number;
  note: string;
  is_active: number;
  withdrawn_at: string | null;
  expiry_date: string;
  storage_requirement: string;
  declared_at: string;
  updated_at: string;
  maxSafeQty: number;
  statusLabel: 'Active' | 'Withdrawn' | 'Depleted';
  canRelist: boolean;
  pendingTransferCount: number;
  pendingTransferQty: number;
  approvedTransferCount: number;
  approvedTransferQty: number;
  reservedTransferCount: number;
  reservedTransferQty: number;
  dispatchedOrCompletedCount: number;
  dispatchedOrCompletedQty: number;
}

export function getOrganizationSurplusListings(db: DbInstance, orgId: number): SurplusListingItem[] {
  const rows = db
    .prepare(
      `SELECT sd.id, sd.batch_id, sd.resource_id, sd.declared_quantity,
              sd.min_remaining_shelf_life_days, sd.note, sd.is_active, sd.withdrawn_at,
              sd.declared_at, sd.updated_at,
              r.name as resource_name, r.category, r.unit,
              b.batch_number, b.total_quantity, b.reserved_quantity, b.available_quantity,
              b.safety_stock, b.expiry_date, b.storage_requirement
       FROM surplus_declarations sd
       JOIN inventory_batches b ON b.id = sd.batch_id
       JOIN resource_catalog r ON r.id = sd.resource_id
       WHERE sd.organization_id = ?
       ORDER BY sd.is_active DESC, sd.updated_at DESC, sd.id DESC`
    )
    .all(orgId) as Array<{
    id: number;
    batch_id: number;
    resource_id: number;
    declared_quantity: number;
    min_remaining_shelf_life_days: number;
    note: string;
    is_active: number;
    withdrawn_at: string | null;
    declared_at: string;
    updated_at: string;
    resource_name: string;
    category: string;
    unit: string;
    batch_number: string;
    total_quantity: number;
    reserved_quantity: number;
    available_quantity: number;
    safety_stock: number;
    expiry_date: string;
    storage_requirement: string;
  }>;

  const transferStatsRows = db
    .prepare(
      `SELECT batch_id, status, COUNT(*) as cnt, COALESCE(SUM(quantity), 0) as qty
       FROM transfers
       WHERE supplying_org_id = ?
       GROUP BY batch_id, status`
    )
    .all(orgId) as Array<{ batch_id: number; status: string; cnt: number; qty: number }>;

  const todayIso = new Date().toISOString().slice(0, 10);

  return rows.map((row) => {
    const batchStats = transferStatsRows.filter((s) => s.batch_id === row.batch_id);
    const sumBy = (statuses: string[]) =>
      batchStats
        .filter((s) => statuses.includes(s.status))
        .reduce(
          (acc, s) => ({ count: acc.count + s.cnt, qty: acc.qty + s.qty }),
          { count: 0, qty: 0 }
        );

    const pending = sumBy(['Requested', 'Awaiting Approvals']);
    const approved = sumBy(['Approved']);
    const reserved = sumBy(['Reserved']);
    const dispatchedOrCompleted = sumBy([
      'Dispatched',
      'In Transit',
      'Delivered',
      'Accepted',
      'Delayed',
      'Condition Review Required',
    ]);

    const maxSafeQty = Math.max(0, row.available_quantity - row.safety_stock);
    const statusLabel: SurplusListingItem['statusLabel'] =
      row.is_active === 0 ? 'Withdrawn' : row.declared_quantity === 0 ? 'Depleted' : 'Active';
    const canRelist = row.is_active === 0 && maxSafeQty > 0 && row.expiry_date >= todayIso;

    return {
      ...row,
      maxSafeQty,
      statusLabel,
      canRelist,
      pendingTransferCount: pending.count,
      pendingTransferQty: pending.qty,
      approvedTransferCount: approved.count,
      approvedTransferQty: approved.qty,
      reservedTransferCount: reserved.count,
      reservedTransferQty: reserved.qty,
      dispatchedOrCompletedCount: dispatchedOrCompleted.count,
      dispatchedOrCompletedQty: dispatchedOrCompleted.qty,
    };
  });
}

function getApprovedTransferQty(db: DbInstance, batchId: number, orgId: number): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(quantity), 0) as qty
       FROM transfers
       WHERE batch_id = ? AND supplying_org_id = ? AND status = 'Approved'`
    )
    .get(batchId, orgId) as { qty: number };
  return row.qty;
}

interface PendingTransferRow {
  id: number;
  receiving_org_id: number;
  quantity: number;
  resource_name: string;
  unit: string;
  sup_name: string;
}

function cancelInvalidatedPendingTransfers(
  db: DbInstance,
  batchId: number,
  orgId: number,
  remainingUnapprovedCapacity: number,
  confirmAffectingPending: boolean,
  reasonNote: string
): Array<{ transferId: number; receivingOrgId: number }> {
  const pendingRows = db
    .prepare(
      `SELECT t.id, t.receiving_org_id, t.quantity, r.name as resource_name, r.unit, o.name as sup_name
       FROM transfers t
       JOIN resource_catalog r ON r.id = t.resource_id
       JOIN organizations o ON o.id = t.supplying_org_id
       WHERE t.batch_id = ? AND t.supplying_org_id = ? AND t.status IN ('Requested', 'Awaiting Approvals')
       ORDER BY t.created_at ASC, t.id ASC`
    )
    .all(batchId, orgId) as PendingTransferRow[];

  let availableCap = Math.max(0, remainingUnapprovedCapacity);
  const toCancel: PendingTransferRow[] = [];

  for (const tr of pendingRows) {
    if (tr.quantity <= availableCap) {
      availableCap -= tr.quantity;
    } else {
      toCancel.push(tr);
    }
  }

  if (toCancel.length > 0 && !confirmAffectingPending) {
    const totalAffectedQty = toCancel.reduce((acc, t) => acc + t.quantity, 0);
    throw new PendingConfirmationError(
      toCancel.length,
      totalAffectedQty,
      `This change will cancel ${toCancel.length} pending transfer request(s) totaling ${totalAffectedQty} units that can no longer be fulfilled. Confirm to proceed.`
    );
  }

  const cancelled: Array<{ transferId: number; receivingOrgId: number }> = [];
  for (const tr of toCancel) {
    db.prepare(`UPDATE transfers SET status = 'Cancelled', updated_at = datetime('now') WHERE id = ?`).run(tr.id);
    db.prepare(
      `UPDATE transfer_approvals
       SET decision = 'rejected', comment = ?, decided_at = datetime('now')
       WHERE transfer_id = ? AND decision = 'pending'`
    ).run(reasonNote, tr.id);

    createNotification(db, {
      organizationId: tr.receiving_org_id,
      category: 'transfer',
      severity: 'warning',
      title: `Transfer Request #${tr.id} Cancelled`,
      message: `${tr.sup_name} modified or withdrew its surplus listing for ${tr.resource_name}; your pending request (${tr.quantity} ${tr.unit}) was cancelled.`,
      linkPath: '/transfers',
    });

    cancelled.push({ transferId: tr.id, receivingOrgId: tr.receiving_org_id });
  }

  return cancelled;
}

export function upsertOrUpdateSurplusListing(
  db: DbInstance,
  twinEngine: DigitalTwinEngine,
  params: {
    orgId: number;
    userId: number;
    batchId?: number;
    listingId?: number;
    declaredQuantity: number;
    minRemainingShelfLifeDays?: number;
    note?: string;
    confirmAffectingPending?: boolean;
    actionMode: 'declare' | 'edit' | 'relist';
  }
) {
  const qty = Number(params.declaredQuantity);
  if (!Number.isInteger(qty) || qty < 0) {
    throw new Error('Declared surplus quantity must be a non-negative integer.');
  }
  if (params.actionMode === 'relist' && qty < 1) {
    throw new Error('Re-listed surplus quantity must be at least 1 unit.');
  }

  const shelfDays = Math.max(1, Number(params.minRemainingShelfLifeDays || 5));
  const cleanNote = String(params.note || '').trim();

  let cancelledTransfers: Array<{ transferId: number; receivingOrgId: number }> = [];
  let targetBatchId = params.batchId || 0;
  let targetListingId = params.listingId || 0;

  const tx = db.transaction(() => {
    let existingListing:
      | {
          id: number;
          batch_id: number;
          declared_quantity: number;
          min_remaining_shelf_life_days: number;
          note: string;
          is_active: number;
        }
      | undefined;

    if (params.listingId) {
      existingListing = db
        .prepare(
          `SELECT id, batch_id, declared_quantity, min_remaining_shelf_life_days, note, is_active
           FROM surplus_declarations WHERE id = ? AND organization_id = ?`
        )
        .get(params.listingId, params.orgId) as typeof existingListing;

      if (!existingListing) {
        throw new Error('Surplus listing not found or unauthorized.');
      }
      targetBatchId = existingListing.batch_id;
    }

    const batch = db
      .prepare(`SELECT * FROM inventory_batches WHERE id = ? AND organization_id = ?`)
      .get(targetBatchId, params.orgId) as
      | {
          id: number;
          resource_id: number;
          available_quantity: number;
          safety_stock: number;
          transferable_quantity: number;
          expiry_date: string;
        }
      | undefined;

    if (!batch) {
      throw new Error('Batch not found or unauthorized.');
    }

    if (!existingListing) {
      existingListing = db
        .prepare(
          `SELECT id, batch_id, declared_quantity, min_remaining_shelf_life_days, note, is_active
           FROM surplus_declarations WHERE batch_id = ? AND organization_id = ?`
        )
        .get(batch.id, params.orgId) as typeof existingListing;
    }

    if (params.actionMode === 'relist') {
      if (!existingListing || existingListing.is_active !== 0) {
        throw new Error('Only withdrawn surplus listings can be re-listed.');
      }
      const todayIso = new Date().toISOString().slice(0, 10);
      if (batch.expiry_date < todayIso) {
        throw new Error('Cannot re-list an expired batch.');
      }
    }

    const maxSafe = Math.max(0, batch.available_quantity - batch.safety_stock);
    if (qty > maxSafe) {
      throw new Error(
        `Declared surplus (${qty}) exceeds safe transferable limit (${maxSafe} units above safety stock ${batch.safety_stock}).`
      );
    }

    const approvedQty = getApprovedTransferQty(db, batch.id, params.orgId);
    if (qty < approvedQty) {
      throw new Error(
        `Cannot reduce surplus below ${approvedQty} units already committed to approved transfers.`
      );
    }

    const remainingUnapproved = qty - approvedQty;
    cancelledTransfers = cancelInvalidatedPendingTransfers(
      db,
      batch.id,
      params.orgId,
      remainingUnapproved,
      Boolean(params.confirmAffectingPending),
      'Cancelled because supplier updated available surplus quantity.'
    );

    const prevState = existingListing
      ? {
          declaredQuantity: existingListing.declared_quantity,
          minRemainingShelfLifeDays: existingListing.min_remaining_shelf_life_days,
          note: existingListing.note,
          isActive: existingListing.is_active,
        }
      : null;

    db.prepare(
      `UPDATE inventory_batches
       SET transferable_quantity = ?, last_updated_at = datetime('now'), is_outdated = 0
       WHERE id = ? AND organization_id = ?`
    ).run(qty, batch.id, params.orgId);

    if (existingListing) {
      db.prepare(
        `UPDATE surplus_declarations
         SET declared_quantity = ?,
             min_remaining_shelf_life_days = ?,
             note = ?,
             is_active = ?,
             withdrawn_at = CASE WHEN ? > 0 THEN NULL ELSE datetime('now') END,
             updated_at = datetime('now')
         WHERE id = ? AND organization_id = ?`
      ).run(qty, shelfDays, cleanNote, qty > 0 ? 1 : 0, qty, existingListing.id, params.orgId);
      targetListingId = existingListing.id;
    } else {
      const ins = db
        .prepare(
          `INSERT INTO surplus_declarations (organization_id, batch_id, resource_id, declared_quantity, min_remaining_shelf_life_days, note, is_active, withdrawn_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, datetime('now'))`
        )
        .run(params.orgId, batch.id, batch.resource_id, qty, shelfDays, cleanNote, qty > 0 ? 1 : 0);
      targetListingId = Number(ins.lastInsertRowid);
    }

    const actionType =
      params.actionMode === 'relist'
        ? 'surplus_relisted'
        : params.actionMode === 'edit'
        ? 'surplus_updated'
        : 'surplus_declared';

    db.prepare(
      `INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
       VALUES (?, ?, ?, 0, 0, ?, ?, ?)`
    ).run(
      batch.id,
      params.orgId,
      actionType,
      qty - batch.transferable_quantity,
      `${actionType === 'surplus_relisted' ? 'Re-listed' : actionType === 'surplus_updated' ? 'Updated' : 'Declared'} ${qty} transferable surplus units`,
      params.userId
    );

    recordAuditLog(db, params.orgId, params.userId, actionType, 'surplus_declaration', targetListingId, {
      batchId: batch.id,
      previous: prevState,
      updated: { declaredQuantity: qty, minRemainingShelfLifeDays: shelfDays, note: cleanNote, isActive: qty > 0 ? 1 : 0 },
      cancelledPendingTransferIds: cancelledTransfers.map((c) => c.transferId),
    });
  });

  tx();

  const eventType =
    params.actionMode === 'relist'
      ? 'surplus:relisted'
      : params.actionMode === 'edit'
      ? 'surplus:updated'
      : 'surplus:declared';

  twinEngine.emitEvent({
    eventKey: `${eventType}:${targetListingId}:${Date.now()}`,
    eventType,
    sourceEngine: 'inventory_service',
    entityType: 'surplus_declaration',
    entityId: targetListingId,
    payload: { organizationId: params.orgId, batchId: targetBatchId, declaredQuantity: qty },
    dataSource: 'reported',
  });

  for (const c of cancelledTransfers) {
    twinEngine.emitEvent({
      eventKey: `transfer:cancelled:${c.transferId}:${Date.now()}`,
      eventType: 'transfer:cancelled',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: c.transferId,
      payload: { transferId: c.transferId, receivingOrgId: c.receivingOrgId },
      dataSource: 'reported',
    });
  }

  return { listingId: targetListingId, batchId: targetBatchId, declaredQuantity: qty, cancelledTransfers };
}

export function withdrawSurplusListing(
  db: DbInstance,
  twinEngine: DigitalTwinEngine,
  params: {
    orgId: number;
    userId: number;
    listingId: number;
    confirmAffectingPending?: boolean;
  }
) {
  let cancelledTransfers: Array<{ transferId: number; receivingOrgId: number }> = [];
  let targetBatchId = 0;
  let remainingApprovedQty = 0;

  const tx = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT sd.id, sd.batch_id, sd.declared_quantity, sd.is_active, b.transferable_quantity
         FROM surplus_declarations sd
         JOIN inventory_batches b ON b.id = sd.batch_id
         WHERE sd.id = ? AND sd.organization_id = ?`
      )
      .get(params.listingId, params.orgId) as
      | {
          id: number;
          batch_id: number;
          declared_quantity: number;
          is_active: number;
          transferable_quantity: number;
        }
      | undefined;

    if (!existing) {
      throw new Error('Surplus listing not found or unauthorized.');
    }
    if (existing.is_active === 0) {
      throw new Error('Surplus listing is already withdrawn.');
    }

    targetBatchId = existing.batch_id;
    remainingApprovedQty = getApprovedTransferQty(db, existing.batch_id, params.orgId);

    if (remainingApprovedQty > 0 && existing.declared_quantity <= remainingApprovedQty) {
      throw new Error(
        `Cannot withdraw: all ${existing.declared_quantity} declared units are committed to approved transfers.`
      );
    }

    cancelledTransfers = cancelInvalidatedPendingTransfers(
      db,
      existing.batch_id,
      params.orgId,
      0,
      Boolean(params.confirmAffectingPending),
      'Cancelled because supplier withdrew the surplus listing.'
    );

    const nextQty = remainingApprovedQty > 0 ? remainingApprovedQty : 0;
    const nextActive = remainingApprovedQty > 0 ? 1 : 0;

    db.prepare(
      `UPDATE inventory_batches
       SET transferable_quantity = ?, last_updated_at = datetime('now')
       WHERE id = ? AND organization_id = ?`
    ).run(nextQty, existing.batch_id, params.orgId);

    db.prepare(
      `UPDATE surplus_declarations
       SET declared_quantity = ?,
           is_active = ?,
           withdrawn_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END,
           updated_at = datetime('now')
       WHERE id = ? AND organization_id = ?`
    ).run(nextQty, nextActive, nextActive, existing.id, params.orgId);

    db.prepare(
      `INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
       VALUES (?, ?, 'surplus_withdrawn', 0, 0, ?, ?, ?)`
    ).run(
      existing.batch_id,
      params.orgId,
      nextQty - existing.transferable_quantity,
      nextActive === 0
        ? 'Withdrew surplus listing from network exchange'
        : `Withdrew uncommitted surplus; retained ${nextQty} units for approved transfers`,
      params.userId
    );

    recordAuditLog(db, params.orgId, params.userId, 'surplus_withdrawn', 'surplus_declaration', existing.id, {
      batchId: existing.batch_id,
      previous: { declaredQuantity: existing.declared_quantity, isActive: existing.is_active },
      updated: { declaredQuantity: nextQty, isActive: nextActive },
      cancelledPendingTransferIds: cancelledTransfers.map((c) => c.transferId),
    });
  });

  tx();

  twinEngine.emitEvent({
    eventKey: `surplus:withdrawn:${params.listingId}:${Date.now()}`,
    eventType: 'surplus:withdrawn',
    sourceEngine: 'inventory_service',
    entityType: 'surplus_declaration',
    entityId: params.listingId,
    payload: {
      organizationId: params.orgId,
      batchId: targetBatchId,
      remainingApprovedQty,
    },
    dataSource: 'reported',
  });

  for (const c of cancelledTransfers) {
    twinEngine.emitEvent({
      eventKey: `transfer:cancelled:${c.transferId}:${Date.now()}`,
      eventType: 'transfer:cancelled',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: c.transferId,
      payload: { transferId: c.transferId, receivingOrgId: c.receivingOrgId },
      dataSource: 'reported',
    });
  }

  return {
    listingId: params.listingId,
    batchId: targetBatchId,
    remainingApprovedQty,
    cancelledTransfers,
  };
}
