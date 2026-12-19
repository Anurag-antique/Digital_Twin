import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { DataProvenanceTag } from '../components/DataProvenanceTag.tsx';

interface TwinNode {
  id: number;
  name: string;
  orgType: 'hospital' | 'blood_bank';
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  isCurrentOrg: boolean;
  sharingLevel: string;
  lastSyncAt: string;
  hoursSinceSync: number;
  isStale: boolean;
  sharedSurplusCount: number;
  sharedSurplusUnits: number;
  sharedSurplusItems: Array<{
    resourceName: string;
    declaredQuantity: number;
    unit: string;
    expiryDate: string;
  }>;
  sharedRequestsCount: number;
  sharedRequests: Array<{
    requestId: number;
    resourceName: string;
    remainingQuantity: number;
    unit: string;
    urgency: string;
  }>;
}

interface TwinShipment {
  shipmentId: number;
  transferId: number | null;
  isParticipant: boolean;
  originName: string;
  destinationName: string;
  vehicleCode: string;
  vehicleName: string;
  routeCoords: [number, number][];
  routeSource: string;
  distanceKm: number;
  etaMinutes: number;
  progressPct: number;
  currentLat: number;
  currentLng: number;
  status: string;
  coldChainViolated: boolean;
  resourceSummary: string;
  isSimulated: boolean;
}

interface TwinSnapshot {
  generatedAt: string;
  privacyNotice: string;
  stats: {
    verifiedOrganizations: number;
    organizationsSharingSurplus: number;
    totalSharedSurplusUnits: number;
    openSharedRequests: number;
    activeShipments: number;
  };
  nodes: TwinNode[];
  shipments: TwinShipment[];
  recentEvents: Array<{
    id: number;
    event_type: string;
    source_engine: string;
    data_source: 'reported' | 'predicted' | 'simulated' | 'synthetic';
    created_at: string;
  }>;
}

export function DigitalTwinPage() {
  const { lastTwinEvent, wsConnected } = useAuth();
  const [snapshot, setSnapshot] = useState<TwinSnapshot | null>(null);
  const [selectedNode, setSelectedNode] = useState<TwinNode | null>(null);
  const [selectedShipment, setSelectedShipment] = useState<TwinShipment | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'surplus' | 'requests' | 'blood_banks'>('all');

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const loadSnapshot = async () => {
    try {
      const data = await apiRequest<TwinSnapshot>('/api/digital-twin');
      setSnapshot(data);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadSnapshot();
  }, [lastTwinEvent]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current).setView([42.34, -71.25], 9);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    const layerGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = layerGroup;

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(mapContainerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Sync Digital Twin state onto Leaflet layers
  useEffect(() => {
    const layerGroup = layerGroupRef.current;
    if (!layerGroup || !snapshot) return;
    layerGroup.clearLayers();

    const visibleNodes = snapshot.nodes.filter((n) => {
      if (filterMode === 'surplus') return n.sharedSurplusCount > 0;
      if (filterMode === 'requests') return n.sharedRequestsCount > 0;
      if (filterMode === 'blood_banks') return n.orgType === 'blood_bank';
      return true;
    });

    visibleNodes.forEach((node) => {
      const color = node.isCurrentOrg
        ? '#0f766e'
        : node.sharedRequestsCount > 0
        ? '#dc2626'
        : node.sharedSurplusCount > 0
        ? '#16a34a'
        : '#475569';

      const marker = L.circleMarker([node.latitude, node.longitude], {
        radius: node.isCurrentOrg ? 10 : 8,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.92,
      });

      marker.bindTooltip(`${node.name} (${node.city})`, { direction: 'top' });
      marker.on('click', () => {
        setSelectedNode(node);
        setSelectedShipment(null);
      });
      marker.addTo(layerGroup);
    });

    snapshot.shipments.forEach((sh) => {
      if (sh.routeCoords && sh.routeCoords.length > 1) {
        L.polyline(sh.routeCoords, {
          color: sh.coldChainViolated ? '#dc2626' : '#0284c7',
          weight: 3,
          dashArray: sh.routeSource === 'estimated_fallback' ? '6 6' : undefined,
          opacity: 0.8,
        }).addTo(layerGroup);
      }

      const vehicleMarker = L.circleMarker([sh.currentLat, sh.currentLng], {
        radius: 7,
        color: '#0f172a',
        weight: 2,
        fillColor: sh.coldChainViolated ? '#ef4444' : '#f59e0b',
        fillOpacity: 1,
      });

      vehicleMarker.bindTooltip(
        `${sh.vehicleCode} · ${sh.status} (${sh.progressPct}% · Simulated)`,
        { direction: 'top' }
      );
      vehicleMarker.on('click', () => {
        setSelectedShipment(sh);
        setSelectedNode(null);
      });
      vehicleMarker.addTo(layerGroup);
    });
  }, [snapshot, filterMode]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Digital Twin Network</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
            <DataProvenanceTag kind="reported" detail={wsConnected ? 'WebSocket Sync Active' : 'Sync Ready'} />
            <span aria-hidden="true">·</span>
            <DataProvenanceTag kind="simulated" detail="Simulated Transport Fleet" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {(['all', 'surplus', 'requests', 'blood_banks'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setFilterMode(m)}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  filterMode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m === 'all'
                  ? 'All Nodes'
                  : m === 'surplus'
                  ? 'Shared Surplus'
                  : m === 'requests'
                  ? 'Shared Requests'
                  : 'Blood Banks'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={loadSnapshot}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Privacy-Preserving Network KPIs */}
      {snapshot && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Verified Facilities</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-slate-900">
              {snapshot.stats.verifiedOrganizations}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Shared Surplus Units</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-teal-700">
              {snapshot.stats.totalSharedSurplusUnits}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Shared Open Requests</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-red-600">
              {snapshot.stats.openSharedRequests}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Active Routes (Simulated)</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-amber-600">
              {snapshot.stats.activeShipments}
            </div>
          </div>
        </div>
      )}

      {/* Map + Details Drawer */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-3 lg:col-span-8">
          <div ref={mapContainerRef} className="h-[300px] w-full rounded-md border border-slate-200 sm:h-[440px]" />
          <div className="mt-3 flex flex-wrap items-center gap-4 px-1 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-teal-700" /> Your Facility
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> Sharing Surplus
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-600" /> Open Shared Request
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Simulated Vehicle
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-4">
          {selectedNode ? (
            <div className="space-y-4">
              <div className="border-b border-slate-100 pb-3">
                <div className="text-xs font-medium text-teal-700">
                  {selectedNode.orgType === 'blood_bank' ? 'Blood Bank' : 'Hospital'} · {selectedNode.city},{' '}
                  {selectedNode.state}
                </div>
                <h2 className="mt-1 font-display text-lg font-bold text-slate-900">{selectedNode.name}</h2>
                <div className="mt-1 text-xs text-slate-500">
                  Last Sync: <span className="font-mono">{selectedNode.lastSyncAt}</span>{' '}
                  {selectedNode.isStale && <span className="font-semibold text-amber-700">(Outdated &gt;72h)</span>}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Authorized Shared Surplus
                </h3>
                {selectedNode.sharedSurplusItems.length === 0 ? (
                  <p className="mt-1 text-xs text-slate-500">
                    {selectedNode.sharingLevel === 'private'
                      ? 'Organization privacy set to Private.'
                      : 'No surplus publicly shared.'}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {selectedNode.sharedSurplusItems.map((s, i) => (
                      <li key={i} className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5">
                        <span className="font-medium text-slate-800">{s.resourceName}</span>
                        <span className="font-mono font-semibold text-teal-700">
                          {s.declaredQuantity} {s.unit}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Shared Requests
                </h3>
                {selectedNode.sharedRequests.length === 0 ? (
                  <p className="mt-1 text-xs text-slate-500">No shared open requests.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {selectedNode.sharedRequests.map((r) => (
                      <li key={r.requestId} className="flex justify-between rounded bg-red-50/60 px-2.5 py-1.5">
                        <span className="font-medium text-slate-800">{r.resourceName}</span>
                        <span className="font-mono font-semibold text-red-700">
                          {r.remainingQuantity} {r.unit} ({r.urgency})
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : selectedShipment ? (
            <div className="space-y-3">
              <div className="border-b border-slate-100 pb-3">
                <DataProvenanceTag kind="simulated" detail={selectedShipment.vehicleCode} />
                <h2 className="mt-1 font-display text-lg font-bold text-slate-900">
                  {selectedShipment.originName} &rarr; {selectedShipment.destinationName}
                </h2>
              </div>
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Cargo Scope</dt>
                  <dd className="font-medium text-slate-900">{selectedShipment.resourceSummary}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Status</dt>
                  <dd className="font-semibold text-slate-900">{selectedShipment.status}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Progress / ETA</dt>
                  <dd className="font-mono text-slate-900">
                    {selectedShipment.progressPct}% · {selectedShipment.etaMinutes} min
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Route Source</dt>
                  <dd className="font-mono text-slate-700">{selectedShipment.routeSource}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <div className="space-y-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Network Privacy &amp; Live Event Stream
              </h2>
              <p className="text-xs leading-relaxed text-slate-600">{snapshot?.privacyNotice}</p>
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <div className="text-xs font-semibold text-slate-700">Recent Twin State Events</div>
                {snapshot?.recentEvents.slice(0, 8).map((ev) => (
                  <div key={ev.id} className="flex items-center justify-between text-xs">
                    <span className="font-mono text-slate-700">{ev.event_type}</span>
                    <span className="text-slate-400">{ev.data_source}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
