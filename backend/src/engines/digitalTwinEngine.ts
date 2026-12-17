import { DbInstance } from '../db/schema.ts';

export type TwinBroadcaster = (event: {
  type: string;
  sourceEngine: string;
  entityType: string;
  entityId: number | null;
  dataSource: 'reported' | 'predicted' | 'simulated' | 'synthetic';
  payload: Record<string, unknown>;
  createdAt: string;
}) => void;

export class DigitalTwinEngine {
  private broadcaster?: TwinBroadcaster;
  private excludeSynthetic: boolean;

  constructor(private db: DbInstance, broadcaster?: TwinBroadcaster, excludeSynthetic = false) {
    this.broadcaster = broadcaster;
    this.excludeSynthetic = excludeSynthetic;
  }

  public setBroadcaster(broadcaster: TwinBroadcaster): void {
    this.broadcaster = broadcaster;
  }

  public emitEvent(params: {
    eventKey: string;
    eventType: string;
    sourceEngine: string;
    entityType: string;
    entityId: number | null;
    payload: Record<string, unknown>;
    dataSource: 'reported' | 'predicted' | 'simulated' | 'synthetic';
  }): boolean {
    const res = this.db
      .prepare(`
        INSERT INTO digital_twin_events (
          event_key, event_type, source_engine, entity_type, entity_id, payload_json, data_source
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_key) DO NOTHING
      `)
      .run(
        params.eventKey,
        params.eventType,
        params.sourceEngine,
        params.entityType,
        params.entityId,
        JSON.stringify(params.payload),
        params.dataSource
      );

    if (res.changes === 0) {
      return false; // Duplicate event prevented
    }

    if (this.broadcaster) {
      this.broadcaster({
        type: params.eventType,
        sourceEngine: params.sourceEngine,
        entityType: params.entityType,
        entityId: params.entityId,
        dataSource: params.dataSource,
        payload: params.payload,
        createdAt: new Date().toISOString(),
      });
    }
    return true;
  }

  public getNetworkSnapshot(viewerOrgId: number) {
    const syntheticFilter = this.excludeSynthetic ? 'AND is_synthetic = 0' : '';
    const orgSyntheticFilter = this.excludeSynthetic ? 'AND o.is_synthetic = 0' : '';
    const shipmentSyntheticFilter = this.excludeSynthetic ? 'AND o1.is_synthetic = 0 AND o2.is_synthetic = 0' : '';

    // Only verified organizations; never expose private inventory counts!
    const orgs = this.db
      .prepare(`
        SELECT id, name, org_type, city, state, latitude, longitude,
               sharing_level, share_surplus_publicly, share_requests_publicly, last_inventory_sync_at
        FROM organizations
        WHERE verification_status = 'verified' ${syntheticFilter}
      `)
      .all() as Array<{
      id: number;
      name: string;
      org_type: string;
      city: string;
      state: string;
      latitude: number;
      longitude: number;
      sharing_level: string;
      share_surplus_publicly: number;
      share_requests_publicly: number;
      last_inventory_sync_at: string;
    }>;

    // Only explicitly authorized surplus declarations from non-private organizations
    const sharedSurplus = this.db
      .prepare(`
        SELECT s.id, s.organization_id, s.resource_id, s.declared_quantity, s.updated_at,
               r.name as resource_name, r.category, r.unit, r.is_blood_product, r.storage_type,
               b.expiry_date
        FROM surplus_declarations s
        JOIN organizations o ON o.id = s.organization_id
        JOIN resource_catalog r ON r.id = s.resource_id
        JOIN inventory_batches b ON b.id = s.batch_id
        WHERE s.is_active = 1
          AND s.declared_quantity > 0
          AND o.verification_status = 'verified'
          ${orgSyntheticFilter}
          AND o.sharing_level != 'private'
          AND (o.share_surplus_publicly = 1 OR o.id = ?)
          AND b.available_quantity >= b.safety_stock
      `)
      .all(viewerOrgId) as Array<Record<string, unknown>>;

    // Only shared open requests (or the viewer's own requests)
    const sharedRequests = this.db
      .prepare(`
        SELECT rq.id, rq.organization_id, rq.resource_id, rq.required_quantity, rq.fulfilled_quantity,
               rq.urgency, rq.required_deadline, rq.status, rq.updated_at,
               r.name as resource_name, r.unit, r.is_blood_product
        FROM resource_requests rq
        JOIN organizations o ON o.id = rq.organization_id
        JOIN resource_catalog r ON r.id = rq.resource_id
        WHERE rq.status IN ('Pending', 'Matching', 'Matched', 'Awaiting Approval', 'Partially Fulfilled')
          AND o.verification_status = 'verified'
          ${orgSyntheticFilter}
          AND ((rq.share_with_network = 1 AND o.share_requests_publicly = 1 AND o.sharing_level != 'private') OR rq.organization_id = ?)
      `)
      .all(viewerOrgId) as Array<Record<string, unknown>>;

    // Active transfers: full operational detail ONLY for participating orgs; anonymized transit corridor for non-participants
    const activeShipmentsRaw = this.db
      .prepare(`
        SELECT sh.id as shipment_id, sh.transfer_id, sh.vehicle_id, sh.origin_org_id, sh.destination_org_id,
               sh.route_coords_json, sh.route_source, sh.distance_km, sh.eta_minutes, sh.progress_pct,
               sh.current_lat, sh.current_lng, sh.status, sh.cold_chain_violated, sh.dispatched_at,
               v.vehicle_code, v.name as vehicle_name,
               t.quantity, t.is_blood_transfer, r.name as resource_name, r.unit,
               o1.name as origin_name, o2.name as destination_name
        FROM shipments sh
        JOIN transfers t ON t.id = sh.transfer_id
        JOIN vehicles v ON v.id = sh.vehicle_id
        JOIN resource_catalog r ON r.id = t.resource_id
        JOIN organizations o1 ON o1.id = sh.origin_org_id
        JOIN organizations o2 ON o2.id = sh.destination_org_id
        WHERE sh.status IN ('Preparing', 'Dispatched', 'In Transit', 'Delayed', 'Delivered', 'Condition Review Required')
          ${shipmentSyntheticFilter}
      `)
      .all() as Array<{
      shipment_id: number;
      transfer_id: number;
      vehicle_id: number;
      origin_org_id: number;
      destination_org_id: number;
      route_coords_json: string;
      route_source: string;
      distance_km: number;
      eta_minutes: number;
      progress_pct: number;
      current_lat: number;
      current_lng: number;
      status: string;
      cold_chain_violated: number;
      dispatched_at: string | null;
      vehicle_code: string;
      vehicle_name: string;
      quantity: number;
      is_blood_transfer: number;
      resource_name: string;
      unit: string;
      origin_name: string;
      destination_name: string;
    }>;

    const visibleShipments = activeShipmentsRaw.map((s) => {
      const isParticipant = s.origin_org_id === viewerOrgId || s.destination_org_id === viewerOrgId;
      return {
        shipmentId: s.shipment_id,
        transferId: isParticipant ? s.transfer_id : null,
        isParticipant,
        originOrgId: s.origin_org_id,
        destinationOrgId: s.destination_org_id,
        originName: s.origin_name,
        destinationName: s.destination_name,
        vehicleCode: s.vehicle_code,
        vehicleName: s.vehicle_name,
        routeCoords: JSON.parse(s.route_coords_json),
        routeSource: s.route_source,
        distanceKm: s.distance_km,
        etaMinutes: s.eta_minutes,
        progressPct: s.progress_pct,
        currentLat: s.current_lat,
        currentLng: s.current_lng,
        status: s.status,
        coldChainViolated: Boolean(s.cold_chain_violated),
        resourceSummary: isParticipant
          ? `${s.quantity} ${s.unit} of ${s.resource_name}`
          : s.is_blood_transfer
          ? 'Authorized Blood Product Transfer'
          : 'Authorized Medical Supply Transfer',
        isSimulated: true,
      };
    });

    const vehicles = this.db
      .prepare(`SELECT id, vehicle_code, name, vehicle_type, current_lat, current_lng, status, is_synthetic FROM vehicles`)
      .all();

    const recentEvents = this.db
      .prepare(`
        SELECT id, event_type, source_engine, entity_type, entity_id, data_source, created_at
        FROM digital_twin_events
        ORDER BY id DESC
        LIMIT 25
      `)
      .all();

    const nodes = orgs.map((org) => {
      const orgSurplus = sharedSurplus.filter((s) => s.organization_id === org.id);
      const orgRequests = sharedRequests.filter((r) => r.organization_id === org.id);
      const updatedMs = new Date(org.last_inventory_sync_at.replace(' ', 'T') + 'Z').getTime();
      const hoursSinceSync = Number.isNaN(updatedMs) ? 0 : Math.round(((Date.now() - updatedMs) / 3600000) * 10) / 10;

      return {
        id: org.id,
        name: org.name,
        orgType: org.org_type,
        city: org.city,
        state: org.state,
        latitude: org.latitude,
        longitude: org.longitude,
        isCurrentOrg: org.id === viewerOrgId,
        sharingLevel: org.id === viewerOrgId ? org.sharing_level : org.sharing_level === 'private' ? 'private' : 'authorized',
        lastSyncAt: org.last_inventory_sync_at,
        hoursSinceSync,
        isStale: hoursSinceSync > 72,
        sharedSurplusCount: orgSurplus.length,
        sharedSurplusUnits: orgSurplus.reduce((acc, item) => acc + Number(item.declared_quantity || 0), 0),
        sharedSurplusItems: orgSurplus.map((item) => ({
          resourceId: item.resource_id,
          resourceName: item.resource_name,
          category: item.category,
          unit: item.unit,
          declaredQuantity: item.declared_quantity,
          expiryDate: item.expiry_date,
        })),
        sharedRequestsCount: orgRequests.length,
        sharedRequests: orgRequests.map((rq) => ({
          requestId: rq.id,
          resourceName: rq.resource_name,
          remainingQuantity: Number(rq.required_quantity) - Number(rq.fulfilled_quantity),
          unit: rq.unit,
          urgency: rq.urgency,
        })),
      };
    });

    return {
      generatedAt: new Date().toISOString(),
      privacyNotice:
        'Only explicitly shared surplus declarations, authorized requests, and participant-scoped transfers are visible. Private hospital inventory and consumption logs remain isolated.',
      stats: {
        verifiedOrganizations: nodes.length,
        organizationsSharingSurplus: nodes.filter((n) => n.sharedSurplusCount > 0).length,
        totalSharedSurplusUnits: nodes.reduce((acc, n) => acc + n.sharedSurplusUnits, 0),
        openSharedRequests: sharedRequests.length,
        activeShipments: visibleShipments.length,
      },
      nodes,
      shipments: visibleShipments,
      vehicles,
      recentEvents,
    };
  }
}
