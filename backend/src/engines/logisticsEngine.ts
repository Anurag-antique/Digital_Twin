import { DbInstance } from '../db/schema.ts';
import { createNotification, recordAuditLog } from './notificationEngine.ts';
import { DigitalTwinEngine } from './digitalTwinEngine.ts';
import { haversineKm } from './matchingEngine.ts';

async function computeRouteCoords(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): Promise<{ coords: [number, number][]; source: 'osrm' | 'estimated_fallback'; distanceKm: number; etaMinutes: number }> {
  const osrmBase = process.env.OSRM_BASE_URL || 'https://router.project-osrm.org';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    const url = `${osrmBase}/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=simplified&geometries=geojson`;
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (resp.ok) {
      const json = (await resp.json()) as {
        routes?: Array<{
          distance: number;
          duration: number;
          geometry?: { coordinates: [number, number][] };
        }>;
      };
      const route = json.routes?.[0];
      if (route && route.geometry?.coordinates?.length) {
        const coords: [number, number][] = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
        return {
          coords,
          source: 'osrm',
          distanceKm: Math.round((route.distance / 1000) * 10) / 10,
          etaMinutes: Math.max(5, Math.round(route.duration / 60)),
        };
      }
    }
  } catch {
    // Graceful fallback when OSRM is offline or unreachable in sandbox
  }

  const steps = 6;
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const curve = Math.sin(t * Math.PI) * 0.008;
    coords.push([
      Math.round((lat1 + (lat2 - lat1) * t + curve) * 10000) / 10000,
      Math.round((lng1 + (lng2 - lng1) * t - curve * 0.6) * 10000) / 10000,
    ]);
  }
  const distanceKm = haversineKm(lat1, lng1, lat2, lng2);
  const etaMinutes = Math.max(8, Math.round((distanceKm / 52) * 60));
  return { coords, source: 'estimated_fallback', distanceKm, etaMinutes };
}

export class LogisticsEngine {
  constructor(private db: DbInstance, private twinEngine: DigitalTwinEngine) {}

  public initiateTransfer(params: {
    requestId: number | null;
    supplyingOrgId: number;
    receivingOrgId: number;
    batchId: number;
    quantity: number;
    actorUserId: number;
    transportCost?: number;
  }) {
    if (params.supplyingOrgId === params.receivingOrgId) {
      throw new Error('Supplying and receiving organizations must be different.');
    }
    if (params.quantity <= 0 || !Number.isInteger(params.quantity)) {
      throw new Error('Transfer quantity must be a positive whole number.');
    }

    const tx = this.db.transaction(() => {
      const batch = this.db
        .prepare(`
          SELECT b.*, r.is_blood_product, r.name as resource_name, r.unit,
                 o1.latitude as sup_lat, o1.longitude as sup_lng, o1.name as sup_name, o1.sharing_level,
                 o2.latitude as recv_lat, o2.longitude as recv_lng, o2.name as recv_name
          FROM inventory_batches b
          JOIN resource_catalog r ON r.id = b.resource_id
          JOIN organizations o1 ON o1.id = b.organization_id
          JOIN organizations o2 ON o2.id = ?
          WHERE b.id = ? AND b.organization_id = ?
        `)
        .get(params.receivingOrgId, params.batchId, params.supplyingOrgId) as
        | {
            id: number;
            organization_id: number;
            resource_id: number;
            available_quantity: number;
            safety_stock: number;
            transferable_quantity: number;
            unit_cost: number;
            is_blood_product: number;
            resource_name: string;
            unit: string;
            sup_lat: number;
            sup_lng: number;
            sup_name: string;
            sharing_level: string;
            recv_lat: number;
            recv_lng: number;
            recv_name: string;
          }
        | undefined;

      if (!batch) throw new Error('Batch not found at supplying organization.');
      if (batch.sharing_level === 'private') throw new Error('Supplying organization has disabled sharing.');

      const surplus = this.db
        .prepare(`SELECT declared_quantity, is_active FROM surplus_declarations WHERE batch_id = ?`)
        .get(params.batchId) as { declared_quantity: number; is_active: number } | undefined;

      if (!surplus || surplus.is_active !== 1 || surplus.declared_quantity < params.quantity) {
        throw new Error('Requested quantity exceeds explicitly declared transferable surplus.');
      }

      if (batch.available_quantity - params.quantity < batch.safety_stock) {
        throw new Error('Transfer would violate supplier minimum safety stock.');
      }

      const distKm = haversineKm(batch.sup_lat, batch.sup_lng, batch.recv_lat, batch.recv_lng);
      const tCost = params.transportCost ?? Math.round((25 + distKm * 1.45) * 100) / 100;

      const transferRes = this.db
        .prepare(`
          INSERT INTO transfers (
            request_id, supplying_org_id, receiving_org_id, resource_id, batch_id,
            quantity, unit_cost, transport_cost, status, is_blood_transfer
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Awaiting Approvals', ?)
        `)
        .run(
          params.requestId,
          params.supplyingOrgId,
          params.receivingOrgId,
          batch.resource_id,
          batch.id,
          params.quantity,
          batch.unit_cost,
          tCost,
          batch.is_blood_product
        );

      const transferId = Number(transferRes.lastInsertRowid);

      // Receiver initiated -> receiver approval pre-approved; supplier must approve independently
      this.db
        .prepare(`
          INSERT INTO transfer_approvals (transfer_id, organization_id, role, decision, actor_user_id, comment, decided_at)
          VALUES (?, ?, 'receiver', 'approved', ?, 'Transfer requested and approved by receiving organization.', datetime('now'))
        `)
        .run(transferId, params.receivingOrgId, params.actorUserId);

      this.db
        .prepare(`
          INSERT INTO transfer_approvals (transfer_id, organization_id, role, decision)
          VALUES (?, ?, 'supplier', 'pending')
        `)
        .run(transferId, params.supplyingOrgId);

      if (params.requestId) {
        this.db
          .prepare(`UPDATE resource_requests SET status = 'Awaiting Approval', updated_at = datetime('now') WHERE id = ? AND organization_id = ?`)
          .run(params.requestId, params.receivingOrgId);
      }

      createNotification(this.db, {
        organizationId: params.supplyingOrgId,
        category: 'approval',
        severity: 'warning',
        title: `Transfer Approval Requested: ${batch.resource_name}`,
        message: `${batch.recv_name} requested ${params.quantity} ${batch.unit}. Dual hospital approval is required before stock reservation.`,
        linkPath: '/transfers',
      });

      recordAuditLog(this.db, params.receivingOrgId, params.actorUserId, 'transfer_requested', 'transfer', transferId, {
        supplyingOrgId: params.supplyingOrgId,
        quantity: params.quantity,
        batchId: params.batchId,
      });

      return { transferId, batch };
    });

    const { transferId } = tx();

    this.twinEngine.emitEvent({
      eventKey: `transfer:req:${transferId}`,
      eventType: 'transfer:requested',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: transferId,
      payload: {
        transferId,
        supplyingOrgId: params.supplyingOrgId,
        receivingOrgId: params.receivingOrgId,
        quantity: params.quantity,
      },
      dataSource: 'reported',
    });

    return transferId;
  }

  public submitApproval(params: {
    transferId: number;
    actorOrgId: number;
    actorUserId: number;
    decision: 'approved' | 'rejected';
    comment?: string;
  }) {
    const tx = this.db.transaction(() => {
      const transfer = this.db
        .prepare(`SELECT * FROM transfers WHERE id = ?`)
        .get(params.transferId) as
        | {
            id: number;
            request_id: number | null;
            supplying_org_id: number;
            receiving_org_id: number;
            batch_id: number;
            quantity: number;
            status: string;
          }
        | undefined;

      if (!transfer) throw new Error('Transfer not found.');

      let role: 'supplier' | 'receiver';
      if (params.actorOrgId === transfer.supplying_org_id) {
        role = 'supplier';
      } else if (params.actorOrgId === transfer.receiving_org_id) {
        role = 'receiver';
      } else {
        throw new Error('Forbidden: organization is not a participant in this transfer.');
      }

      const approvalRow = this.db
        .prepare(`SELECT * FROM transfer_approvals WHERE transfer_id = ? AND role = ?`)
        .get(transfer.id, role) as { id: number; decision: string } | undefined;

      if (!approvalRow) throw new Error('Approval record missing.');
      if (approvalRow.decision !== 'pending') {
        throw new Error(`Duplicate approval prevented: ${role} decision was already recorded as '${approvalRow.decision}'.`);
      }

      this.db
        .prepare(`
          UPDATE transfer_approvals
          SET decision = ?, actor_user_id = ?, comment = ?, decided_at = datetime('now')
          WHERE transfer_id = ? AND role = ?
        `)
        .run(params.decision, params.actorUserId, params.comment || '', transfer.id, role);

      if (params.decision === 'rejected') {
        this.db
          .prepare(`UPDATE transfers SET status = 'Rejected', updated_at = datetime('now') WHERE id = ?`)
          .run(transfer.id);
        const otherOrg = role === 'supplier' ? transfer.receiving_org_id : transfer.supplying_org_id;
        createNotification(this.db, {
          organizationId: otherOrg,
          category: 'transfer',
          severity: 'warning',
          title: `Transfer #${transfer.id} Rejected`,
          message: `The ${role} organization declined transfer #${transfer.id}. ${params.comment || ''}`,
          linkPath: '/transfers',
        });
        recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'transfer_rejected', 'transfer', transfer.id, { role });
        return { status: 'Rejected' };
      }

      // Check both approvals
      const allApprovals = this.db
        .prepare(`SELECT role, decision FROM transfer_approvals WHERE transfer_id = ?`)
        .all(transfer.id) as Array<{ role: string; decision: string }>;

      const supplierOk = allApprovals.some((a) => a.role === 'supplier' && a.decision === 'approved');
      const receiverOk = allApprovals.some((a) => a.role === 'receiver' && a.decision === 'approved');

      let newStatus = transfer.status;
      if (supplierOk && receiverOk) {
        newStatus = 'Approved';
        this.db
          .prepare(`UPDATE transfers SET status = 'Approved', updated_at = datetime('now') WHERE id = ?`)
          .run(transfer.id);

        createNotification(this.db, {
          organizationId: transfer.supplying_org_id,
          category: 'transfer',
          severity: 'success',
          title: `Transfer #${transfer.id} Approved by Both Hospitals`,
          message: 'Ready for stock reservation, vehicle assignment, and dispatch.',
          linkPath: '/transfers',
        });
        createNotification(this.db, {
          organizationId: transfer.receiving_org_id,
          category: 'transfer',
          severity: 'success',
          title: `Transfer #${transfer.id} Approved by Both Hospitals`,
          message: 'Supplier can now reserve stock and dispatch shipment.',
          linkPath: '/transfers',
        });
      }

      recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'transfer_approved', 'transfer', transfer.id, {
        role,
        resultingStatus: newStatus,
      });

      return { status: newStatus };
    });

    const res = tx();
    this.twinEngine.emitEvent({
      eventKey: `transfer:approval:${params.transferId}:${params.actorOrgId}:${res.status}`,
      eventType: res.status === 'Approved' ? 'transfer:approved' : 'transfer:approval_updated',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: params.transferId,
      payload: { transferId: params.transferId, status: res.status },
      dataSource: 'reported',
    });
    return res;
  }

  public reserveStock(params: { transferId: number; actorOrgId: number; actorUserId: number }) {
    const tx = this.db.transaction(() => {
      const transfer = this.db
        .prepare(`SELECT * FROM transfers WHERE id = ?`)
        .get(params.transferId) as
        | {
            id: number;
            supplying_org_id: number;
            receiving_org_id: number;
            batch_id: number;
            quantity: number;
            status: string;
          }
        | undefined;

      if (!transfer) throw new Error('Transfer not found.');
      if (transfer.supplying_org_id !== params.actorOrgId) {
        throw new Error('Only the supplying organization can reserve stock from its inventory.');
      }
      if (transfer.status !== 'Approved') {
        throw new Error(`Cannot reserve stock when transfer status is '${transfer.status}'. Both hospitals must approve first.`);
      }

      const existingRes = this.db
        .prepare(`SELECT id FROM stock_reservations WHERE transfer_id = ? AND status = 'active'`)
        .get(transfer.id);
      if (existingRes) {
        throw new Error('Duplicate reservation prevented: stock is already reserved for this transfer.');
      }

      const batch = this.db
        .prepare(`SELECT * FROM inventory_batches WHERE id = ? AND organization_id = ?`)
        .get(transfer.batch_id, transfer.supplying_org_id) as
        | {
            id: number;
            total_quantity: number;
            reserved_quantity: number;
            available_quantity: number;
            safety_stock: number;
            transferable_quantity: number;
          }
        | undefined;

      if (!batch) throw new Error('Source batch not found.');
      if (batch.available_quantity < transfer.quantity) {
        throw new Error('Insufficient available quantity in batch to reserve.');
      }
      if (batch.available_quantity - transfer.quantity < batch.safety_stock) {
        throw new Error('Reservation rejected: would breach supplier minimum safety stock.');
      }

      this.db
        .prepare(`
          INSERT INTO stock_reservations (transfer_id, batch_id, organization_id, reserved_quantity, status)
          VALUES (?, ?, ?, ?, 'active')
        `)
        .run(transfer.id, batch.id, transfer.supplying_org_id, transfer.quantity);

      const newReserved = batch.reserved_quantity + transfer.quantity;
      const newAvailable = batch.available_quantity - transfer.quantity;
      const newTransferable = Math.max(0, Math.min(batch.transferable_quantity - transfer.quantity, newAvailable - batch.safety_stock));

      this.db
        .prepare(`
          UPDATE inventory_batches
          SET reserved_quantity = ?, available_quantity = ?, transferable_quantity = ?, last_updated_at = datetime('now')
          WHERE id = ?
        `)
        .run(newReserved, newAvailable, newTransferable, batch.id);

      this.db
        .prepare(`UPDATE surplus_declarations SET declared_quantity = MAX(0, declared_quantity - ?), updated_at = datetime('now') WHERE batch_id = ?`)
        .run(transfer.quantity, batch.id);

      this.db
        .prepare(`
          INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
          VALUES (?, ?, 'stock_reserved', 0, ?, ?, ?, ?)
        `)
        .run(
          batch.id,
          transfer.supplying_org_id,
          transfer.quantity,
          -transfer.quantity,
          `Reserved ${transfer.quantity} units for transfer #${transfer.id}`,
          params.actorUserId
        );

      this.db
        .prepare(`UPDATE transfers SET status = 'Reserved', updated_at = datetime('now') WHERE id = ?`)
        .run(transfer.id);

      recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'stock_reserved', 'transfer', transfer.id, {
        batchId: batch.id,
        quantity: transfer.quantity,
      });

      return { status: 'Reserved' };
    });

    const result = tx();
    this.twinEngine.emitEvent({
      eventKey: `transfer:reserved:${params.transferId}`,
      eventType: 'inventory:reserved',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: params.transferId,
      payload: { transferId: params.transferId },
      dataSource: 'reported',
    });
    return result;
  }

  public async dispatchTransfer(params: {
    transferId: number;
    vehicleId: number;
    actorOrgId: number;
    actorUserId: number;
  }) {
    const transfer = this.db
      .prepare(`
        SELECT t.*, r.storage_type, r.min_temp_c, r.max_temp_c, r.name as resource_name,
               o1.latitude as origin_lat, o1.longitude as origin_lng, o1.name as origin_name,
               o2.latitude as dest_lat, o2.longitude as dest_lng, o2.name as dest_name
        FROM transfers t
        JOIN resource_catalog r ON r.id = t.resource_id
        JOIN organizations o1 ON o1.id = t.supplying_org_id
        JOIN organizations o2 ON o2.id = t.receiving_org_id
        WHERE t.id = ?
      `)
      .get(params.transferId) as
      | {
          id: number;
          supplying_org_id: number;
          receiving_org_id: number;
          quantity: number;
          status: string;
          storage_type: string;
          min_temp_c: number;
          max_temp_c: number;
          resource_name: string;
          origin_lat: number;
          origin_lng: number;
          origin_name: string;
          dest_lat: number;
          dest_lng: number;
          dest_name: string;
        }
      | undefined;

    if (!transfer) throw new Error('Transfer not found.');
    if (transfer.supplying_org_id !== params.actorOrgId) {
      throw new Error('Only the supplying organization can confirm dispatch.');
    }
    if (transfer.status !== 'Reserved') {
      throw new Error(`Dispatch requires both approvals and active stock reservation (current status: '${transfer.status}').`);
    }

    // Verify dual approvals strictly on server
    const approvals = this.db
      .prepare(`SELECT role, decision FROM transfer_approvals WHERE transfer_id = ?`)
      .all(transfer.id) as Array<{ role: string; decision: string }>;
    const bothApproved =
      approvals.some((a) => a.role === 'supplier' && a.decision === 'approved') &&
      approvals.some((a) => a.role === 'receiver' && a.decision === 'approved');
    if (!bothApproved) {
      throw new Error('Dispatch blocked: both supplying and receiving hospital approvals are mandatory.');
    }

    const route = await computeRouteCoords(
      transfer.origin_lat,
      transfer.origin_lng,
      transfer.dest_lat,
      transfer.dest_lng
    );

    const tx = this.db.transaction(() => {
      const vehicle = this.db
        .prepare(`SELECT * FROM vehicles WHERE id = ?`)
        .get(params.vehicleId) as
        | {
            id: number;
            vehicle_code: string;
            name: string;
            supported_storage_types_json: string;
            capacity_units: number;
            status: string;
          }
        | undefined;

      if (!vehicle) throw new Error('Vehicle not found.');
      if (vehicle.status !== 'available') {
        throw new Error(`Duplicate vehicle allocation prevented: vehicle ${vehicle.vehicle_code} is currently '${vehicle.status}'.`);
      }

      const supported = JSON.parse(vehicle.supported_storage_types_json) as string[];
      if (!supported.includes(transfer.storage_type)) {
        throw new Error(`Vehicle ${vehicle.vehicle_code} does not support ${transfer.storage_type} storage.`);
      }
      if (vehicle.capacity_units < transfer.quantity) {
        throw new Error(`Transfer quantity exceeds vehicle capacity (${vehicle.capacity_units}).`);
      }

      this.db
        .prepare(`UPDATE vehicles SET status = 'in_transit', current_lat = ?, current_lng = ? WHERE id = ?`)
        .run(transfer.origin_lat, transfer.origin_lng, vehicle.id);

      const shipRes = this.db
        .prepare(`
          INSERT INTO shipments (
            transfer_id, vehicle_id, origin_org_id, destination_org_id,
            route_coords_json, route_source, distance_km, eta_minutes,
            progress_pct, current_lat, current_lng, status, dispatched_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 5, ?, ?, 'Dispatched', datetime('now'))
        `)
        .run(
          transfer.id,
          vehicle.id,
          transfer.supplying_org_id,
          transfer.receiving_org_id,
          JSON.stringify(route.coords),
          route.source,
          route.distanceKm,
          route.etaMinutes,
          transfer.origin_lat,
          transfer.origin_lng
        );
      const shipmentId = Number(shipRes.lastInsertRowid);

      const midTemp = Math.round(((transfer.min_temp_c + transfer.max_temp_c) / 2) * 10) / 10;
      this.db
        .prepare(`
          INSERT INTO temperature_readings (shipment_id, temperature_c, target_min_c, target_max_c, is_violation, is_simulated)
          VALUES (?, ?, ?, ?, 0, 1)
        `)
        .run(shipmentId, midTemp, transfer.min_temp_c, transfer.max_temp_c);

      this.db
        .prepare(`
          INSERT INTO shipment_events (shipment_id, event_type, description, actor_org_id, actor_user_id, lat, lng, is_simulated)
          VALUES (?, 'dispatched', ?, ?, ?, ?, ?, 1)
        `)
        .run(
          shipmentId,
          `Dispatched via ${vehicle.vehicle_code} (${route.source === 'osrm' ? 'OSRM road route' : 'estimated fallback route'}). Simulated telemetry active.`,
          params.actorOrgId,
          params.actorUserId,
          transfer.origin_lat,
          transfer.origin_lng
        );

      this.db
        .prepare(`UPDATE transfers SET status = 'Dispatched', updated_at = datetime('now') WHERE id = ?`)
        .run(transfer.id);

      createNotification(this.db, {
        organizationId: transfer.receiving_org_id,
        category: 'transfer',
        severity: 'info',
        title: `Shipment Dispatched: ${transfer.resource_name}`,
        message: `${transfer.origin_name} dispatched ${transfer.quantity} units via ${vehicle.vehicle_code} (ETA ${route.etaMinutes} min).`,
        linkPath: '/transfers',
      });

      recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'transfer_dispatched', 'shipment', shipmentId, {
        transferId: transfer.id,
        vehicleCode: vehicle.vehicle_code,
        routeSource: route.source,
      });

      return { shipmentId, routeSource: route.source };
    });

    const out = tx();
    this.twinEngine.emitEvent({
      eventKey: `shipment:dispatched:${out.shipmentId}`,
      eventType: 'shipment:dispatched',
      sourceEngine: 'logistics_engine',
      entityType: 'shipment',
      entityId: out.shipmentId,
      payload: {
        transferId: transfer.id,
        shipmentId: out.shipmentId,
        originOrgId: transfer.supplying_org_id,
        destinationOrgId: transfer.receiving_org_id,
      },
      dataSource: 'simulated',
    });

    return out;
  }

  public advanceSimulatedShipment(params: {
    shipmentId: number;
    actorOrgId: number;
    actorUserId: number;
    simulateColdChainExcursion?: boolean;
  }) {
    const tx = this.db.transaction(() => {
      const sh = this.db
        .prepare(`
          SELECT sh.*, t.supplying_org_id, t.receiving_org_id, t.resource_id, r.min_temp_c, r.max_temp_c, r.name as resource_name
          FROM shipments sh
          JOIN transfers t ON t.id = sh.transfer_id
          JOIN resource_catalog r ON r.id = t.resource_id
          WHERE sh.id = ?
        `)
        .get(params.shipmentId) as
        | {
            id: number;
            transfer_id: number;
            vehicle_id: number;
            route_coords_json: string;
            progress_pct: number;
            eta_minutes: number;
            status: string;
            cold_chain_violated: number;
            supplying_org_id: number;
            receiving_org_id: number;
            min_temp_c: number;
            max_temp_c: number;
            resource_name: string;
          }
        | undefined;

      if (!sh) throw new Error('Shipment not found.');
      if (params.actorOrgId !== sh.supplying_org_id && params.actorOrgId !== sh.receiving_org_id) {
        throw new Error('Forbidden: only participating organizations can interact with this shipment.');
      }
      if (['Accepted'].includes(sh.status)) {
        throw new Error('Shipment already accepted.');
      }

      const coords = JSON.parse(sh.route_coords_json) as [number, number][];
      const nextPct = Math.min(100, sh.progress_pct + 30);
      const idx = Math.min(coords.length - 1, Math.floor((nextPct / 100) * (coords.length - 1)));
      const [lat, lng] = coords[idx];
      const remEta = Math.max(0, Math.round(sh.eta_minutes * (1 - nextPct / 100)));

      // Temperature telemetry (simulated)
      let tempC = Math.round(((sh.min_temp_c + sh.max_temp_c) / 2 + (Math.random() - 0.5) * 1.2) * 10) / 10;
      let isViolation = 0;
      if (params.simulateColdChainExcursion) {
        tempC = Math.round((sh.max_temp_c + 4.8) * 10) / 10;
        isViolation = 1;
      }

      this.db
        .prepare(`
          INSERT INTO temperature_readings (shipment_id, temperature_c, target_min_c, target_max_c, is_violation, is_simulated)
          VALUES (?, ?, ?, ?, ?, 1)
        `)
        .run(sh.id, tempC, sh.min_temp_c, sh.max_temp_c, isViolation);

      const violatedFlag = sh.cold_chain_violated === 1 || isViolation === 1 ? 1 : 0;
      let nextStatus = nextPct >= 100 ? (violatedFlag ? 'Condition Review Required' : 'Delivered') : 'In Transit';
      let nextTransferStatus = nextStatus;

      if (isViolation) {
        nextStatus = nextPct >= 100 ? 'Condition Review Required' : 'Condition Review Required';
        nextTransferStatus = 'Condition Review Required';
        createNotification(this.db, {
          organizationId: sh.receiving_org_id,
          category: 'cold_chain',
          severity: 'critical',
          title: `Cold-Chain Violation Alert: Shipment #${sh.id}`,
          message: `Simulated sensor recorded ${tempC}C (allowed ${sh.min_temp_c}C to ${sh.max_temp_c}C) for ${sh.resource_name}. Receiving-hospital review required before acceptance.`,
          linkPath: '/transfers',
        });
        createNotification(this.db, {
          organizationId: sh.supplying_org_id,
          category: 'cold_chain',
          severity: 'critical',
          title: `Cold-Chain Violation Alert: Shipment #${sh.id}`,
          message: `Simulated temperature excursion (${tempC}C) flagged during transit of ${sh.resource_name}.`,
          linkPath: '/transfers',
        });
      } else if (nextPct >= 100 && !violatedFlag) {
        createNotification(this.db, {
          organizationId: sh.receiving_org_id,
          category: 'delivery',
          severity: 'success',
          title: `Shipment #${sh.id} Delivered`,
          message: `${sh.resource_name} arrived at receiving dock. Confirm acceptance to synchronize inventory.`,
          linkPath: '/transfers',
        });
      }

      this.db
        .prepare(`
          UPDATE shipments
          SET progress_pct = ?, current_lat = ?, current_lng = ?, eta_minutes = ?,
              status = ?, cold_chain_violated = ?,
              delivered_at = CASE WHEN ? >= 100 THEN COALESCE(delivered_at, datetime('now')) ELSE delivered_at END
          WHERE id = ?
        `)
        .run(nextPct, lat, lng, remEta, nextStatus, violatedFlag, nextPct, sh.id);

      this.db
        .prepare(`UPDATE vehicles SET current_lat = ?, current_lng = ? WHERE id = ?`)
        .run(lat, lng, sh.vehicle_id);

      this.db
        .prepare(`UPDATE transfers SET status = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(nextTransferStatus, sh.transfer_id);

      this.db
        .prepare(`
          INSERT INTO shipment_events (shipment_id, event_type, description, actor_org_id, actor_user_id, lat, lng, is_simulated)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `)
        .run(
          sh.id,
          isViolation ? 'cold_chain_violation' : nextPct >= 100 ? 'delivered' : 'gps_checkpoint',
          isViolation
            ? `Cold-chain excursion simulated at ${tempC}C (allowed ${sh.min_temp_c}–${sh.max_temp_c}C). Review required.`
            : nextPct >= 100
            ? `Arrived at receiving facility (100% progress). Temp ${tempC}C nominal.`
            : `Simulated GPS update: ${nextPct}% complete, ETA ${remEta} min, temp ${tempC}C.`,
          params.actorOrgId,
          params.actorUserId,
          lat,
          lng
        );

      return { shipmentId: sh.id, progressPct: nextPct, status: nextStatus, tempC, coldChainViolated: Boolean(violatedFlag) };
    });

    const res = tx();
    this.twinEngine.emitEvent({
      eventKey: `shipment:step:${res.shipmentId}:${res.progressPct}:${Date.now()}`,
      eventType: res.coldChainViolated ? 'shipment:cold_chain_alert' : 'shipment:updated',
      sourceEngine: 'logistics_engine',
      entityType: 'shipment',
      entityId: res.shipmentId,
      payload: res,
      dataSource: 'simulated',
    });
    return res;
  }

  public acceptDelivery(params: {
    transferId: number;
    actorOrgId: number;
    actorUserId: number;
    reviewResolution?: string;
  }) {
    const tx = this.db.transaction(() => {
      const transfer = this.db
        .prepare(`
          SELECT t.*, sh.id as shipment_id, sh.vehicle_id, sh.cold_chain_violated, sh.status as shipment_status,
                 b.batch_number, b.manufacturing_date, b.expiry_date, b.storage_requirement, b.unit_cost as batch_unit_cost,
                 r.name as resource_name, r.unit
          FROM transfers t
          JOIN shipments sh ON sh.transfer_id = t.id
          JOIN inventory_batches b ON b.id = t.batch_id
          JOIN resource_catalog r ON r.id = t.resource_id
          WHERE t.id = ?
        `)
        .get(params.transferId) as
        | {
            id: number;
            request_id: number | null;
            supplying_org_id: number;
            receiving_org_id: number;
            resource_id: number;
            batch_id: number;
            quantity: number;
            status: string;
            shipment_id: number;
            vehicle_id: number;
            cold_chain_violated: number;
            shipment_status: string;
            batch_number: string;
            manufacturing_date: string;
            expiry_date: string;
            storage_requirement: string;
            batch_unit_cost: number;
            resource_name: string;
            unit: string;
          }
        | undefined;

      if (!transfer) throw new Error('Transfer or shipment not found.');
      if (transfer.receiving_org_id !== params.actorOrgId) {
        throw new Error('Only the receiving organization can accept delivery.');
      }
      if (!['Delivered', 'Condition Review Required', 'In Transit', 'Dispatched'].includes(transfer.status)) {
        throw new Error(`Cannot accept delivery in status '${transfer.status}'.`);
      }
      if (transfer.cold_chain_violated === 1 && !params.reviewResolution?.trim()) {
        throw new Error('Cold-chain violation detected. A clinical condition review note is mandatory before acceptance.');
      }

      // 1. Consume stock reservation & deduct supplier total + reserved
      const resRow = this.db
        .prepare(`SELECT * FROM stock_reservations WHERE transfer_id = ? AND status = 'active'`)
        .get(transfer.id) as { id: number; reserved_quantity: number } | undefined;

      if (resRow) {
        this.db
          .prepare(`UPDATE stock_reservations SET status = 'consumed', updated_at = datetime('now') WHERE id = ?`)
          .run(resRow.id);

        this.db
          .prepare(`
            UPDATE inventory_batches
            SET total_quantity = MAX(0, total_quantity - ?),
                reserved_quantity = MAX(0, reserved_quantity - ?),
                last_updated_at = datetime('now')
            WHERE id = ?
          `)
          .run(transfer.quantity, transfer.quantity, transfer.batch_id);

        this.db
          .prepare(`
            INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
            VALUES (?, ?, 'transfer_delivered', ?, ?, 0, ?, ?)
          `)
          .run(
            transfer.batch_id,
            transfer.supplying_org_id,
            -transfer.quantity,
            -transfer.quantity,
            `Transfer #${transfer.id} accepted by receiving hospital`,
            params.actorUserId
          );
      }

      // 2. Credit receiving hospital inventory (create traced batch)
      const recvBatchCode = `${transfer.batch_number}-TR${transfer.id}`;
      const insBatch = this.db
        .prepare(`
          INSERT INTO inventory_batches (
            organization_id, resource_id, batch_number, total_quantity, reserved_quantity,
            available_quantity, safety_stock, transferable_quantity, manufacturing_date,
            expiry_date, storage_requirement, unit_cost, is_outdated, last_updated_at
          ) VALUES (?, ?, ?, ?, 0, ?, 0, 0, ?, ?, ?, ?, 0, datetime('now'))
        `)
        .run(
          transfer.receiving_org_id,
          transfer.resource_id,
          recvBatchCode,
          transfer.quantity,
          transfer.quantity,
          transfer.manufacturing_date,
          transfer.expiry_date,
          transfer.storage_requirement,
          transfer.batch_unit_cost
        );
      const recvBatchId = Number(insBatch.lastInsertRowid);

      this.db
        .prepare(`
          INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
          VALUES (?, ?, 'transfer_received', ?, 0, 0, ?, ?)
        `)
        .run(
          recvBatchId,
          transfer.receiving_org_id,
          transfer.quantity,
          `Received ${transfer.quantity} ${transfer.unit} via Transfer #${transfer.id}${params.reviewResolution ? ` (Condition Review: ${params.reviewResolution})` : ''}`,
          params.actorUserId
        );

      // 3. Update shipment, release vehicle, update transfer & request
      this.db
        .prepare(`
          UPDATE shipments
          SET status = 'Accepted', progress_pct = 100, eta_minutes = 0,
              delivered_at = COALESCE(delivered_at, datetime('now')),
              accepted_at = datetime('now')
          WHERE id = ?
        `)
        .run(transfer.shipment_id);

      this.db.prepare(`UPDATE vehicles SET status = 'available' WHERE id = ?`).run(transfer.vehicle_id);
      this.db.prepare(`UPDATE transfers SET status = 'Accepted', updated_at = datetime('now') WHERE id = ?`).run(transfer.id);

      this.db
        .prepare(`
          INSERT INTO shipment_events (shipment_id, event_type, description, actor_org_id, actor_user_id, is_simulated)
          VALUES (?, 'accepted', ?, ?, ?, 0)
        `)
        .run(
          transfer.shipment_id,
          `Delivery accepted and synchronized into receiving inventory (${recvBatchCode}).${params.reviewResolution ? ` Clinical review: ${params.reviewResolution}` : ''}`,
          params.actorOrgId,
          params.actorUserId
        );

      if (transfer.request_id) {
        const rq = this.db
          .prepare(`SELECT required_quantity, fulfilled_quantity FROM resource_requests WHERE id = ?`)
          .get(transfer.request_id) as { required_quantity: number; fulfilled_quantity: number } | undefined;
        if (rq) {
          const newFulfilled = rq.fulfilled_quantity + transfer.quantity;
          const reqStatus = newFulfilled >= rq.required_quantity ? 'Fulfilled' : 'Partially Fulfilled';
          this.db
            .prepare(`UPDATE resource_requests SET fulfilled_quantity = ?, status = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(newFulfilled, reqStatus, transfer.request_id);
        }
      }

      createNotification(this.db, {
        organizationId: transfer.supplying_org_id,
        category: 'delivery',
        severity: 'success',
        title: `Transfer #${transfer.id} Accepted`,
        message: `Receiving hospital confirmed intake of ${transfer.quantity} ${transfer.unit} (${transfer.resource_name}).`,
        linkPath: '/transfers',
      });

      recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'transfer_accepted', 'transfer', transfer.id, {
        receivedBatchId: recvBatchId,
        reviewResolution: params.reviewResolution || null,
      });

      return { status: 'Accepted', receivedBatchId: recvBatchId };
    });

    const out = tx();
    this.twinEngine.emitEvent({
      eventKey: `transfer:accepted:${params.transferId}`,
      eventType: 'transfer:accepted',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: params.transferId,
      payload: { transferId: params.transferId },
      dataSource: 'reported',
    });
    return out;
  }

  public cancelTransfer(params: { transferId: number; actorOrgId: number; actorUserId: number; reason?: string }) {
    const tx = this.db.transaction(() => {
      const transfer = this.db
        .prepare(`SELECT * FROM transfers WHERE id = ?`)
        .get(params.transferId) as
        | {
            id: number;
            supplying_org_id: number;
            receiving_org_id: number;
            batch_id: number;
            quantity: number;
            status: string;
          }
        | undefined;

      if (!transfer) throw new Error('Transfer not found.');
      if (params.actorOrgId !== transfer.supplying_org_id && params.actorOrgId !== transfer.receiving_org_id) {
        throw new Error('Forbidden: not a participating organization.');
      }
      if (['Dispatched', 'In Transit', 'Delivered', 'Accepted', 'Cancelled', 'Rejected'].includes(transfer.status)) {
        throw new Error(`Cannot cancel transfer in status '${transfer.status}'.`);
      }

      // Release active reservation if present
      const resRow = this.db
        .prepare(`SELECT * FROM stock_reservations WHERE transfer_id = ? AND status = 'active'`)
        .get(transfer.id) as { id: number; reserved_quantity: number } | undefined;

      if (resRow) {
        this.db
          .prepare(`UPDATE stock_reservations SET status = 'released', updated_at = datetime('now') WHERE id = ?`)
          .run(resRow.id);

        this.db
          .prepare(`
            UPDATE inventory_batches
            SET reserved_quantity = MAX(0, reserved_quantity - ?),
                available_quantity = available_quantity + ?,
                last_updated_at = datetime('now')
            WHERE id = ?
          `)
          .run(resRow.reserved_quantity, resRow.reserved_quantity, transfer.batch_id);

        this.db
          .prepare(`
            INSERT INTO inventory_history (batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id)
            VALUES (?, ?, 'reservation_released', 0, ?, 0, ?, ?)
          `)
          .run(
            transfer.batch_id,
            transfer.supplying_org_id,
            -resRow.reserved_quantity,
            `Released ${resRow.reserved_quantity} units from cancelled Transfer #${transfer.id}`,
            params.actorUserId
          );
      }

      this.db
        .prepare(`UPDATE transfers SET status = 'Cancelled', updated_at = datetime('now') WHERE id = ?`)
        .run(transfer.id);

      recordAuditLog(this.db, params.actorOrgId, params.actorUserId, 'transfer_cancelled', 'transfer', transfer.id, {
        reason: params.reason || 'Cancelled by participant',
      });
      return { status: 'Cancelled' };
    });

    const out = tx();
    this.twinEngine.emitEvent({
      eventKey: `transfer:cancelled:${params.transferId}`,
      eventType: 'transfer:cancelled',
      sourceEngine: 'logistics_engine',
      entityType: 'transfer',
      entityId: params.transferId,
      payload: { transferId: params.transferId },
      dataSource: 'reported',
    });
    return out;
  }
}
