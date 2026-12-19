import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, CheckCircle2, Lock, Navigation, Truck, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { DataProvenanceTag } from '../components/DataProvenanceTag.tsx';

interface TransferRecord {
  id: number;
  request_id: number | null;
  supplying_org_id: number;
  receiving_org_id: number;
  supplying_org_name: string;
  supplying_city: string;
  receiving_org_name: string;
  receiving_city: string;
  resource_name: string;
  unit: string;
  storage_type: string;
  min_temp_c: number;
  max_temp_c: number;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  transport_cost: number;
  status: string;
  is_blood_transfer: number;
  viewerRole: 'supplier' | 'receiver';
  created_at: string;
  approvals: Array<{
    id: number;
    role: 'supplier' | 'receiver';
    decision: 'pending' | 'approved' | 'rejected';
    org_name: string;
    comment: string;
    decided_at: string | null;
  }>;
  shipment: {
    id: number;
    vehicle_code: string;
    vehicle_name: string;
    vehicle_type: string;
    routeCoords: [number, number][];
    route_source: string;
    distance_km: number;
    eta_minutes: number;
    progress_pct: number;
    current_lat: number;
    current_lng: number;
    status: string;
    cold_chain_violated: number;
    events: Array<{
      id: number;
      event_type: string;
      description: string;
      is_simulated: number;
      created_at: string;
    }>;
    temperatures: Array<{
      id: number;
      temperature_c: number;
      target_min_c: number;
      target_max_c: number;
      is_violation: number;
      recorded_at: string;
    }>;
  } | null;
}

interface Vehicle {
  id: number;
  vehicle_code: string;
  name: string;
  vehicle_type: string;
  supported_storage_types_json: string;
  min_temp_c: number;
  max_temp_c: number;
  capacity_units: number;
  status: string;
}

export function TransfersPage() {
  const { lastTwinEvent } = useAuth();
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [reviewNote, setReviewNote] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [confirmAction, setConfirmAction] = useState<{
    type: 'approve' | 'reject' | 'reserve' | 'dispatch' | 'accept' | 'cancel';
    transfer: TransferRecord;
  } | null>(null);

  const trackMapRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const loadData = async () => {
    try {
      const [trRes, vehRes] = await Promise.all([
        apiRequest<{ transfers: TransferRecord[] }>('/api/transfers'),
        apiRequest<{ vehicles: Vehicle[] }>('/api/vehicles'),
      ]);
      setTransfers(trRes.transfers);
      setVehicles(vehRes.vehicles);
      if (!selectedId && trRes.transfers[0]) {
        setSelectedId(trRes.transfers[0].id);
      }
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  useEffect(() => {
    loadData();
  }, [lastTwinEvent]);

  const selected = transfers.find((t) => t.id === selectedId) || transfers[0] || null;

  // Compatible available vehicles for dispatch
  const compatibleVehicles = selected
    ? vehicles.filter((v) => {
        if (v.status !== 'available') return false;
        if (v.capacity_units < selected.quantity) return false;
        try {
          const types = JSON.parse(v.supported_storage_types_json) as string[];
          return types.includes(selected.storage_type);
        } catch {
          return false;
        }
      })
    : [];

  useEffect(() => {
    if (compatibleVehicles[0] && !selectedVehicleId) {
      setSelectedVehicleId(String(compatibleVehicles[0].id));
    }
  }, [selected?.id, vehicles.length]);

  // Render shipment map when selected shipment exists
  useEffect(() => {
    if (!trackMapRef.current) return;
    if (!leafletMapRef.current) {
      const map = L.map(trackMapRef.current).setView([42.35, -71.1], 10);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);
      leafletMapRef.current = map;
      layerGroupRef.current = L.layerGroup().addTo(map);
    }
    const map = leafletMapRef.current;
    const group = layerGroupRef.current!;
    group.clearLayers();

    if (selected?.shipment) {
      const sh = selected.shipment;
      if (sh.routeCoords.length > 1) {
        const poly = L.polyline(sh.routeCoords, {
          color: sh.cold_chain_violated ? '#dc2626' : '#0f766e',
          weight: 4,
        }).addTo(group);
        map.fitBounds(poly.getBounds(), { padding: [30, 30] });
      }
      L.circleMarker([sh.current_lat, sh.current_lng], {
        radius: 8,
        color: '#0f172a',
        weight: 2,
        fillColor: sh.cold_chain_violated ? '#ef4444' : '#f59e0b',
        fillOpacity: 1,
      })
        .bindTooltip(`${sh.vehicle_code} (${sh.progress_pct}% · Simulated GPS)`)
        .addTo(group);
    }
  }, [selected?.id, selected?.shipment?.progress_pct, selected?.shipment?.cold_chain_violated]);

  useEffect(() => {
    return () => {
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const el = trackMapRef.current;
    const map = leafletMapRef.current;
    if (!el || !map) return;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el);
    return () => ro.disconnect();
  }, [selected?.id]);

  const executeConfirmAction = async () => {
    if (!confirmAction) return;
    const { type, transfer } = confirmAction;
    setFeedback(null);
    try {
      if (type === 'approve' || type === 'reject') {
        await apiRequest(`/api/transfers/${transfer.id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ decision: type === 'approve' ? 'approved' : 'rejected' }),
        });
      } else if (type === 'reserve') {
        await apiRequest(`/api/transfers/${transfer.id}/reserve`, { method: 'POST' });
      } else if (type === 'dispatch') {
        await apiRequest(`/api/transfers/${transfer.id}/dispatch`, {
          method: 'POST',
          body: JSON.stringify({ vehicleId: Number(selectedVehicleId) }),
        });
      } else if (type === 'accept') {
        await apiRequest(`/api/transfers/${transfer.id}/accept`, {
          method: 'POST',
          body: JSON.stringify({ reviewResolution: reviewNote }),
        });
        setReviewNote('');
      } else if (type === 'cancel') {
        await apiRequest(`/api/transfers/${transfer.id}/cancel`, { method: 'POST' });
      }
      setConfirmAction(null);
      setFeedback({ type: 'success', text: `Transfer #${transfer.id} action (${type}) completed.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
      setConfirmAction(null);
    }
  };

  const simulateGpsStep = async (shipmentId: number, excursion = false) => {
    setFeedback(null);
    try {
      const res = await apiRequest<{ progressPct: number; tempC: number; coldChainViolated: boolean }>(
        `/api/shipments/${shipmentId}/simulate-step`,
        {
          method: 'POST',
          body: JSON.stringify({ simulateColdChainExcursion: excursion }),
        }
      );
      setFeedback({
        type: res.coldChainViolated ? 'error' : 'success',
        text: res.coldChainViolated
          ? `Cold-chain excursion simulated (${res.tempC}C). Condition Review Required before acceptance.`
          : `Simulated GPS advanced to ${res.progressPct}% (sensor ${res.tempC}C).`,
      });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const myApproval = selected?.approvals.find((a) => a.role === selected.viewerRole);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">
          Transfers &amp; Shipment Tracking
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          Dual hospital approval, atomic stock reservation, cold-chain vehicle dispatch, simulated GPS/temperature monitoring, and digital chain of custody.
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-md border px-4 py-3 text-sm ${
            feedback.type === 'error'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Transfer Queue */}
        <div className="space-y-3 lg:col-span-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Authorized Transfers ({transfers.length})
          </div>
          {transfers.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              No active or historical transfers for your facility yet.
            </div>
          ) : (
            transfers.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedId(t.id)}
                className={`block w-full rounded-lg border p-4 text-left transition-colors ${
                  selected?.id === t.id
                    ? 'border-teal-700 bg-teal-50/30'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-slate-500">
                    TR-#{t.id} · {t.viewerRole === 'supplier' ? 'OUTGOING' : 'INCOMING'}
                  </span>
                  <span
                    className={`font-semibold ${
                      t.status === 'Condition Review Required' || t.status === 'Rejected'
                        ? 'text-red-600'
                        : t.status === 'Accepted'
                        ? 'text-emerald-700'
                        : 'text-teal-700'
                    }`}
                  >
                    {t.status}
                  </span>
                </div>
                <div className="mt-1 font-semibold text-slate-900">{t.resource_name}</div>
                <div className="mt-0.5 text-xs text-slate-600">
                  {t.supplying_org_name} &rarr; {t.receiving_org_name}
                </div>
                <div className="mt-1 font-mono text-xs text-slate-500">
                  {t.quantity} {t.unit} · Batch {t.batch_number}
                </div>
              </button>
            ))
          )}
        </div>

        {/* Right Detail & Logistics Workspace */}
        <div className="space-y-6 lg:col-span-8">
          {selected && (
            <>
              {/* Transfer Lifecycle & Controls */}
              <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <div className="text-xs font-mono text-slate-500">
                      Transfer #{selected.id} · {selected.storage_type} ({selected.min_temp_c}°C to {selected.max_temp_c}°C)
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900">
                      {selected.quantity} {selected.unit} · {selected.resource_name}
                    </h2>
                    <div className="mt-1 text-xs text-slate-600">
                      From <strong>{selected.supplying_org_name}</strong> ({selected.supplying_city}) to{' '}
                      <strong>{selected.receiving_org_name}</strong> ({selected.receiving_city})
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-slate-500">Lifecycle State</div>
                    <div className="text-base font-bold text-teal-700">{selected.status}</div>
                  </div>
                </div>

                {/* Dual Approval Gate Display */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {selected.approvals.map((ap) => (
                    <div key={ap.id} className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold uppercase text-slate-700">{ap.role} Approval</span>
                        <span
                          className={`font-semibold uppercase ${
                            ap.decision === 'approved'
                              ? 'text-emerald-700'
                              : ap.decision === 'rejected'
                              ? 'text-red-600'
                              : 'text-amber-600'
                          }`}
                        >
                          {ap.decision}
                        </span>
                      </div>
                      <div className="mt-1 text-slate-800">{ap.org_name}</div>
                      {ap.comment && <div className="mt-1 text-slate-500">{ap.comment}</div>}
                    </div>
                  ))}
                </div>

                {/* Role-Specific Action Controls */}
                <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
                  {selected.status === 'Awaiting Approvals' && myApproval?.decision === 'pending' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ type: 'approve', transfer: selected })}
                        className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Approve as {selected.viewerRole}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ type: 'reject', transfer: selected })}
                        className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        <XCircle className="h-4 w-4" />
                        <span>Decline Transfer</span>
                      </button>
                    </>
                  )}

                  {selected.status === 'Approved' && selected.viewerRole === 'supplier' && (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ type: 'reserve', transfer: selected })}
                      className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
                    >
                      <Lock className="h-4 w-4" />
                      <span>Atomically Reserve Stock</span>
                    </button>
                  )}

                  {selected.status === 'Reserved' && selected.viewerRole === 'supplier' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={selectedVehicleId}
                        onChange={(e) => setSelectedVehicleId(e.target.value)}
                        className="w-full max-w-full rounded-md border border-slate-300 px-3 py-2 text-xs sm:w-auto"
                      >
                        <option value="">Select compatible synthetic vehicle...</option>
                        {compatibleVehicles.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.vehicle_code} · {v.name} ({v.min_temp_c}°C to {v.max_temp_c}°C)
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedVehicleId}
                        onClick={() => setConfirmAction({ type: 'dispatch', transfer: selected })}
                        className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        <Truck className="h-4 w-4" />
                        <span>Confirm Dispatch</span>
                      </button>
                    </div>
                  )}

                  {['Awaiting Approvals', 'Approved', 'Reserved'].includes(selected.status) && (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ type: 'cancel', transfer: selected })}
                      className="ml-auto text-xs font-medium text-slate-500 hover:text-red-600"
                    >
                      Cancel Transfer
                    </button>
                  )}
                </div>
              </div>

              {/* Shipment Tracking & Cold-Chain Telemetry */}
              {selected.shipment && (
                <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-semibold text-slate-900">
                        Shipment #{selected.shipment.id} · {selected.shipment.vehicle_code}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <DataProvenanceTag kind="simulated" detail="Synthetic Vehicle Telemetry" />
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">
                          Route: {selected.shipment.route_source === 'osrm' ? 'OSRM Road Routing' : 'Estimated Route Fallback'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">
                          {selected.shipment.progress_pct}% · ETA {selected.shipment.eta_minutes} min
                        </span>
                      </div>
                    </div>

                    {selected.shipment.status !== 'Accepted' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => simulateGpsStep(selected.shipment!.id, false)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                          <span>Advance Simulated GPS</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => simulateGpsStep(selected.shipment!.id, true)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                        >
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>Simulate Temp Excursion</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {selected.shipment.cold_chain_violated === 1 && (
                    <div className="rounded-md border border-red-300 bg-red-50 p-3.5 text-xs text-red-800">
                      <strong>Cold-Chain Violation Flagged:</strong> Temperature exceeded {selected.min_temp_c}°C–{selected.max_temp_c}°C safe corridor. Receiving hospital clinical condition review is mandatory before acceptance.
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <div ref={trackMapRef} className="h-60 w-full rounded-md border border-slate-200" />

                    <div className="h-60 rounded-md border border-slate-200 p-3">
                      <div className="mb-2 text-xs font-medium text-slate-600">
                        Cold-Chain Temperature Log (°C · Simulated)
                      </div>
                      <ResponsiveContainer width="100%" height="88%">
                        <LineChart data={selected.shipment.temperatures}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="recorded_at" tick={{ fontSize: 10 }} tickFormatter={(v) => String(v).slice(11, 16)} />
                          <YAxis tick={{ fontSize: 10 }} domain={['auto', 'auto']} />
                          <Tooltip />
                          <ReferenceLine y={selected.max_temp_c} stroke="#dc2626" strokeDasharray="3 3" />
                          <ReferenceLine y={selected.min_temp_c} stroke="#0284c7" strokeDasharray="3 3" />
                          <Line type="monotone" dataKey="temperature_c" name="Temp °C" stroke="#0f766e" strokeWidth={2} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Receiver Delivery Acceptance & Condition Review */}
                  {selected.viewerRole === 'receiver' &&
                    ['Dispatched', 'In Transit', 'Delivered', 'Condition Review Required'].includes(selected.status) && (
                      <div className="rounded-md border border-teal-200 bg-teal-50/40 p-4 space-y-3">
                        <div className="text-sm font-semibold text-slate-900">
                          Receiving Hospital Delivery Confirmation
                        </div>
                        {selected.shipment.cold_chain_violated === 1 && (
                          <input
                            type="text"
                            value={reviewNote}
                            onChange={(e) => setReviewNote(e.target.value)}
                            placeholder="Mandatory clinical condition review resolution before accepting..."
                            className="w-full rounded-md border border-red-300 bg-white px-3 py-2 text-xs"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'accept', transfer: selected })}
                          className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
                        >
                          Confirm Delivery &amp; Synchronize Inventory
                        </button>
                      </div>
                    )}

                  {/* Digital Chain of Custody */}
                  <div className="border-t border-slate-100 pt-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Digital Chain of Custody
                    </h4>
                    <div className="mt-2 space-y-2">
                      {selected.shipment.events.map((ev) => (
                        <div key={ev.id} className="flex flex-col gap-1 border-b border-slate-50 pb-2 text-xs last:border-b-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-3 sm:border-b-0 sm:pb-0">
                          <div>
                            <span className="font-mono font-semibold text-slate-800">{ev.event_type}</span>
                            <span className="mx-2 text-slate-300">·</span>
                            <span className="text-slate-600">{ev.description}</span>
                          </div>
                          <span className="font-mono text-slate-400 whitespace-nowrap">
                            {ev.created_at.slice(0, 16)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={`Confirm ${confirmAction?.type?.toUpperCase()} Action`}
        description={
          confirmAction?.type === 'dispatch'
            ? `Dispatch Transfer #${confirmAction.transfer.id} using selected vehicle?`
            : confirmAction?.type === 'accept'
            ? `Accept delivery of Transfer #${confirmAction.transfer.id} and synchronize receiving hospital inventory?`
            : `Proceed with ${confirmAction?.type} on Transfer #${confirmAction?.transfer.id}?`
        }
        variant={confirmAction?.type === 'reject' || confirmAction?.type === 'cancel' ? 'danger' : 'primary'}
        onConfirm={executeConfirmAction}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
