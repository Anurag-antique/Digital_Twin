import { DbInstance } from '../db/schema.ts';

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 1.28 * 10) / 10; // 1.28 road curvature factor
}

export interface MatchCandidateResult {
  batchId: number;
  supplyingOrgId: number;
  supplyingOrgName: string;
  supplyingOrgType: string;
  city: string;
  state: string;
  batchNumber: string;
  resourceId: number;
  resourceName: string;
  unit: string;
  isBloodProduct: boolean;
  eligible: boolean;
  rejectionReason: string | null;
  confirmedTransferableQty: number;
  allocatedQuantity: number;
  remainingShelfLifeDays: number;
  distanceKm: number;
  estimatedDeliveryHours: number;
  transportCost: number;
  unitCost: number;
  score: number;
  explanations: string[];
  batchLastUpdatedAt: string;
}

export interface MatchResponse {
  requestId: number | null;
  resourceId: number;
  resourceName: string;
  requestedQuantity: number;
  totalAllocatable: number;
  shortfallRemaining: number;
  eligibleMatches: MatchCandidateResult[];
  rejectedCandidates: MatchCandidateResult[];
}

export class MatchingEngine {
  constructor(private db: DbInstance, private excludeSynthetic = false) {}

  public findMatchesForRequest(requestId: number, requestingOrgId: number): MatchResponse {
    const reqRow = this.db
      .prepare(`
        SELECT rq.*, r.name as resource_name, r.unit, r.is_blood_product, r.storage_type,
               o.latitude as recv_lat, o.longitude as recv_lng
        FROM resource_requests rq
        JOIN resource_catalog r ON r.id = rq.resource_id
        JOIN organizations o ON o.id = rq.organization_id
        WHERE rq.id = ? AND rq.organization_id = ?
      `)
      .get(requestId, requestingOrgId) as
      | {
          id: number;
          organization_id: number;
          resource_id: number;
          required_quantity: number;
          fulfilled_quantity: number;
          urgency: string;
          required_deadline: string;
          min_remaining_shelf_life_days: number;
          storage_requirement: string;
          expected_daily_consumption: number;
          resource_name: string;
          unit: string;
          is_blood_product: number;
          storage_type: string;
          recv_lat: number;
          recv_lng: number;
        }
      | undefined;

    if (!reqRow) {
      throw new Error('Resource request not found or access denied.');
    }

    const remainingNeeded = Math.max(0, reqRow.required_quantity - reqRow.fulfilled_quantity);
    const deadlineMs = new Date(reqRow.required_deadline).getTime();
    const hoursUntilDeadline = Math.max(1, (deadlineMs - Date.now()) / 3600000);

    return this.evaluateCandidates({
      requestId: reqRow.id,
      receivingOrgId: requestingOrgId,
      recvLat: reqRow.recv_lat,
      recvLng: reqRow.recv_lng,
      resourceId: reqRow.resource_id,
      resourceName: reqRow.resource_name,
      unit: reqRow.unit,
      isBloodProduct: reqRow.is_blood_product === 1,
      requiredStorage: reqRow.storage_requirement,
      neededQty: remainingNeeded,
      minShelfLifeDays: reqRow.min_remaining_shelf_life_days,
      expectedDailyConsumption: Math.max(0.5, reqRow.expected_daily_consumption || 5),
      hoursUntilDeadline,
      urgency: reqRow.urgency,
    });
  }

  public searchNetworkSurplus(params: {
    receivingOrgId: number;
    resourceId: number;
    neededQty: number;
    minShelfLifeDays: number;
    expectedDailyConsumption: number;
    hoursUntilDeadline: number;
    urgency: string;
  }): MatchResponse {
    const recvOrg = this.db
      .prepare(`SELECT latitude, longitude FROM organizations WHERE id = ?`)
      .get(params.receivingOrgId) as { latitude: number; longitude: number };

    const resRow = this.db
      .prepare(`SELECT id, name, unit, is_blood_product, storage_type FROM resource_catalog WHERE id = ?`)
      .get(params.resourceId) as
      | { id: number; name: string; unit: string; is_blood_product: number; storage_type: string }
      | undefined;

    if (!resRow) throw new Error('Resource not found.');

    return this.evaluateCandidates({
      requestId: null,
      receivingOrgId: params.receivingOrgId,
      recvLat: recvOrg.latitude,
      recvLng: recvOrg.longitude,
      resourceId: resRow.id,
      resourceName: resRow.name,
      unit: resRow.unit,
      isBloodProduct: resRow.is_blood_product === 1,
      requiredStorage: resRow.storage_type,
      neededQty: params.neededQty,
      minShelfLifeDays: params.minShelfLifeDays,
      expectedDailyConsumption: Math.max(0.5, params.expectedDailyConsumption),
      hoursUntilDeadline: params.hoursUntilDeadline,
      urgency: params.urgency,
    });
  }

  private evaluateCandidates(input: {
    requestId: number | null;
    receivingOrgId: number;
    recvLat: number;
    recvLng: number;
    resourceId: number;
    resourceName: string;
    unit: string;
    isBloodProduct: boolean;
    requiredStorage: string;
    neededQty: number;
    minShelfLifeDays: number;
    expectedDailyConsumption: number;
    hoursUntilDeadline: number;
    urgency: string;
  }): MatchResponse {
    const syntheticFilter = this.excludeSynthetic ? 'AND o.is_synthetic = 0' : '';
    // Only fetch explicitly declared active surpluses from non-private verified organizations
    const candidates = this.db
      .prepare(`
        SELECT b.id as batch_id, b.batch_number, b.available_quantity, b.safety_stock,
               b.transferable_quantity, b.expiry_date, b.storage_requirement, b.unit_cost,
               b.is_outdated, b.last_updated_at,
               s.declared_quantity, s.min_remaining_shelf_life_days as supplier_min_shelf,
               o.id as org_id, o.name as org_name, o.org_type, o.city, o.state, o.latitude, o.longitude,
               o.sharing_level
        FROM surplus_declarations s
        JOIN inventory_batches b ON b.id = s.batch_id
        JOIN organizations o ON o.id = s.organization_id
        WHERE s.resource_id = ?
          AND s.is_active = 1
          AND s.organization_id != ?
          AND o.verification_status = 'verified'
          ${syntheticFilter}
          AND o.sharing_level != 'private'
      `)
      .all(input.resourceId, input.receivingOrgId) as Array<{
      batch_id: number;
      batch_number: string;
      available_quantity: number;
      safety_stock: number;
      transferable_quantity: number;
      expiry_date: string;
      storage_requirement: string;
      unit_cost: number;
      is_outdated: number;
      last_updated_at: string;
      declared_quantity: number;
      supplier_min_shelf: number;
      org_id: number;
      org_name: string;
      org_type: string;
      city: string;
      state: string;
      latitude: number;
      longitude: number;
      sharing_level: string;
    }>;

    // Check available vehicles that support required storage
    const compatibleVehicles = this.db
      .prepare(`SELECT id, supported_storage_types_json FROM vehicles WHERE status = 'available'`)
      .all() as Array<{ id: number; supported_storage_types_json: string }>;

    const hasCompatibleVehicle = compatibleVehicles.some((v) => {
      try {
        const types = JSON.parse(v.supported_storage_types_json) as string[];
        return types.includes(input.requiredStorage);
      } catch {
        return false;
      }
    });

    const eligibleList: MatchCandidateResult[] = [];
    const rejectedList: MatchCandidateResult[] = [];
    const nowMs = Date.now();

    for (const c of candidates) {
      const distanceKm = haversineKm(c.latitude, c.longitude, input.recvLat, input.recvLng);
      const estimatedDeliveryHours = Math.round((0.5 + distanceKm / 55) * 10) / 10;
      const transportCost = Math.round((25 + distanceKm * 1.45) * 100) / 100;
      const remainingDays = Math.ceil((new Date(c.expiry_date).getTime() - nowMs) / 86400000);

      // Protect supplier safety stock strictly
      const safeExcess = Math.max(0, c.available_quantity - c.safety_stock);
      const confirmedTransferable = Math.min(c.declared_quantity, c.transferable_quantity, safeExcess);

      const updatedMs = new Date(c.last_updated_at.replace(' ', 'T') + 'Z').getTime();
      const hoursSinceUpdate = Number.isNaN(updatedMs) ? 0 : (nowMs - updatedMs) / 3600000;

      let rejectionReason: string | null = null;
      const explanations: string[] = [];

      if (c.is_outdated === 1 || hoursSinceUpdate > 72) {
        rejectionReason = `Inventory record outdated (${Math.round(hoursSinceUpdate)}h since last verification; >72h threshold).`;
      } else if (confirmedTransferable <= 0) {
        rejectionReason = 'No safe transferable surplus remains above supplier safety stock.';
      } else if (c.storage_requirement !== input.requiredStorage) {
        rejectionReason = `Storage mismatch: batch requires ${c.storage_requirement}, request requires ${input.requiredStorage}.`;
      } else if (!hasCompatibleVehicle) {
        rejectionReason = `No available transport vehicle currently supports ${input.requiredStorage} conditions.`;
      } else if (remainingDays < input.minShelfLifeDays) {
        rejectionReason = `Insufficient shelf life: ${remainingDays}d remaining is below receiver minimum (${input.minShelfLifeDays}d).`;
      } else if (estimatedDeliveryHours > input.hoursUntilDeadline) {
        rejectionReason = `Delivery ETA (${estimatedDeliveryHours}h) exceeds required deadline (${Math.round(input.hoursUntilDeadline)}h).`;
      } else {
        // Consumption-Before-Expiry Validation: receiver must be able to consume reasonable batch portion before expiry
        const usableDaysAfterTransit = Math.max(0, remainingDays - estimatedDeliveryHours / 24);
        const maxConsumableBeforeExpiry = Math.floor(usableDaysAfterTransit * input.expectedDailyConsumption);
        if (maxConsumableBeforeExpiry < Math.min(confirmedTransferable, input.neededQty) * 0.5 || usableDaysAfterTransit <= 1) {
          rejectionReason = `Consumption-Before-Expiry check failed: only ~${maxConsumableBeforeExpiry} ${input.unit} can be consumed within ${Math.round(usableDaysAfterTransit)} usable days before expiry, risking wastage transfer.`;
        }
      }

      if (rejectionReason) {
        rejectedList.push({
          batchId: c.batch_id,
          supplyingOrgId: c.org_id,
          supplyingOrgName: c.org_name,
          supplyingOrgType: c.org_type,
          city: c.city,
          state: c.state,
          batchNumber: c.batch_number,
          resourceId: input.resourceId,
          resourceName: input.resourceName,
          unit: input.unit,
          isBloodProduct: input.isBloodProduct,
          eligible: false,
          rejectionReason,
          confirmedTransferableQty: confirmedTransferable,
          allocatedQuantity: 0,
          remainingShelfLifeDays: remainingDays,
          distanceKm,
          estimatedDeliveryHours,
          transportCost,
          unitCost: c.unit_cost,
          score: 0,
          explanations: [rejectionReason],
          batchLastUpdatedAt: c.last_updated_at,
        });
        continue;
      }

      // Compute multi-factor explainable score (0-100)
      const deliveryScore = Math.max(0, 35 - estimatedDeliveryHours * 3.5);
      const shelfScore = Math.min(25, (remainingDays / Math.max(1, input.minShelfLifeDays)) * 12);
      const qtyCoverage = Math.min(20, (confirmedTransferable / Math.max(1, input.neededQty)) * 20);
      const costScore = Math.max(0, 20 - transportCost * 0.12);
      const totalScore = Math.round(Math.min(99, deliveryScore + shelfScore + qtyCoverage + costScore) * 10) / 10;

      explanations.push(`Supplier safety stock (${c.safety_stock} ${input.unit}) fully protected.`);
      explanations.push(`ETA ${estimatedDeliveryHours}h (${distanceKm} km) satisfies deadline.`);
      explanations.push(`${remainingDays}d shelf life passes Consumption-Before-Expiry validation at ${input.expectedDailyConsumption} ${input.unit}/day.`);
      if (remainingDays <= 14) {
        explanations.push('Prioritized to prevent regional expiry wastage while matching receiver consumption.');
      }

      eligibleList.push({
        batchId: c.batch_id,
        supplyingOrgId: c.org_id,
        supplyingOrgName: c.org_name,
        supplyingOrgType: c.org_type,
        city: c.city,
        state: c.state,
        batchNumber: c.batch_number,
        resourceId: input.resourceId,
        resourceName: input.resourceName,
        unit: input.unit,
        isBloodProduct: input.isBloodProduct,
        eligible: true,
        rejectionReason: null,
        confirmedTransferableQty: confirmedTransferable,
        allocatedQuantity: 0,
        remainingShelfLifeDays: remainingDays,
        distanceKm,
        estimatedDeliveryHours,
        transportCost,
        unitCost: c.unit_cost,
        score: totalScore,
        explanations,
        batchLastUpdatedAt: c.last_updated_at,
      });
    }

    // Rank highest score first and compute multi-supplier split allocation
    eligibleList.sort((a, b) => b.score - a.score);
    let remainingToAllocate = input.neededQty;
    let totalAllocatable = 0;

    for (const m of eligibleList) {
      if (remainingToAllocate <= 0) break;
      const usableDaysAfterTransit = Math.max(1, m.remainingShelfLifeDays - m.estimatedDeliveryHours / 24);
      const maxConsumable = Math.max(1, Math.floor(usableDaysAfterTransit * input.expectedDailyConsumption));
      const alloc = Math.min(remainingToAllocate, m.confirmedTransferableQty, maxConsumable);
      if (alloc > 0) {
        m.allocatedQuantity = alloc;
        remainingToAllocate -= alloc;
        totalAllocatable += alloc;
      }
    }

    if (input.requestId) {
      const del = this.db.prepare(`DELETE FROM matching_recommendations WHERE request_id = ?`);
      del.run(input.requestId);
      const ins = this.db.prepare(`
        INSERT INTO matching_recommendations (
          request_id, receiving_org_id, supplying_org_id, batch_id, recommended_quantity,
          eligibility_passed, rejection_reason, score, distance_km, estimated_delivery_hours,
          transport_cost, unit_cost, remaining_shelf_life_days, explanation_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of [...eligibleList, ...rejectedList]) {
        ins.run(
          input.requestId,
          input.receivingOrgId,
          item.supplyingOrgId,
          item.batchId,
          item.allocatedQuantity,
          item.eligible ? 1 : 0,
          item.rejectionReason,
          item.score,
          item.distanceKm,
          item.estimatedDeliveryHours,
          item.transportCost,
          item.unitCost,
          item.remainingShelfLifeDays,
          JSON.stringify(item.explanations)
        );
      }
    }

    return {
      requestId: input.requestId,
      resourceId: input.resourceId,
      resourceName: input.resourceName,
      requestedQuantity: input.neededQty,
      totalAllocatable,
      shortfallRemaining: Math.max(0, input.neededQty - totalAllocatable),
      eligibleMatches: eligibleList,
      rejectedCandidates: rejectedList,
    };
  }
}
