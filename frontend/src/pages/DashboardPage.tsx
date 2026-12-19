import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useAuth, usePortalPath } from '../context/AuthContext.tsx';
import { DataProvenanceTag } from '../components/DataProvenanceTag.tsx';

interface DashboardData {
  organization: {
    id: number;
    name: string;
    org_type: string;
    last_inventory_sync_at: string;
  };
  forecastingConsented: boolean;
  stats: {
    totalBatches: number;
    availableUnits: number;
    reservedUnits: number;
    transferableUnits: number;
    confirmedShortagesCount: number;
    predictedShortagesCount: number | null;
    nearExpiryCount: number;
    outdatedCount: number;
    pendingRequestsCount: number;
    activeTransfersCount: number;
    pendingApprovalsCount: number;
  };
  confirmedShortages: Array<{
    resource_id: number;
    resource_name: string;
    unit: string;
    available_qty: number;
    safety_stock: number;
  }>;
  predictedShortages: Array<{
    resource_id: number;
    resource_name: string;
    unit: string;
    predicted_demand: number;
    stockout_risk: string;
  }>;
  recentHistory: Array<{
    id: number;
    batch_number: string;
    resource_name: string;
    action_type: string;
    delta_total: number;
    delta_reserved: number;
    note: string;
    created_at: string;
  }>;
  consumptionTrend: Array<{
    usage_date: string;
    total_used: number;
    is_synthetic: number;
  }>;
  priorityAlerts: Array<{
    id: number;
    severity: string;
    title: string;
    message: string;
    link_path: string;
  }>;
}

export function DashboardPage() {
  const { lastTwinEvent } = useAuth();
  const portalPath = usePortalPath();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = async () => {
    try {
      const res = await apiRequest<DashboardData>('/api/dashboard');
      setData(res);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [lastTwinEvent]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-slate-200 bg-white p-4" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-lg border border-slate-200 bg-white p-4" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        Failed to load dashboard: {error}
      </div>
    );
  }

  const s = data.stats;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            {data.organization.name} Operational Overview
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
            <DataProvenanceTag kind="reported" detail={`Synced ${data.organization.last_inventory_sync_at}`} />
            <span aria-hidden="true">·</span>
            <DataProvenanceTag kind="synthetic" detail="Demo Hospital Workspace" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
          <Link
            to={portalPath('/inventory')}
            className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            Manage Inventory
          </Link>
          <Link
            to={portalPath('/requests')}
            className="rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
          >
            New Resource Request
          </Link>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-3.5 sm:p-4">
          <div className="text-xs font-medium text-slate-500">Inventory Batches</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 sm:text-2xl">
            {s.totalBatches}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums sm:text-xs">
            {s.availableUnits} avail · {s.reservedUnits} res
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 sm:p-4">
          <div className="text-xs font-medium text-slate-500">Confirmed Shortages</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums sm:text-2xl ${
              s.confirmedShortagesCount > 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {s.confirmedShortagesCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 sm:text-xs">
            {s.confirmedShortagesCount > 0 ? 'Below minimum safety stock' : 'All safety buffers nominal'}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 sm:p-4">
          <div className="text-xs font-medium text-slate-500">Predicted Shortages (72h)</div>
          {data.forecastingConsented ? (
            <>
              <div
                className={`mt-1 font-mono text-xl font-semibold tabular-nums sm:text-2xl ${
                  (s.predictedShortagesCount || 0) > 0 ? 'text-amber-600' : 'text-emerald-700'
                }`}
              >
                {s.predictedShortagesCount ?? 0}
              </div>
              <div className="mt-1 text-[11px] text-teal-700 sm:text-xs">Forecasting consent active</div>
            </>
          ) : (
            <>
              <div className="mt-1 text-sm font-semibold text-slate-700">Consent Disabled</div>
              <Link to={portalPath('/forecasting')} className="mt-1 inline-block text-xs font-medium text-teal-700 hover:underline">
                Enable local forecasting
              </Link>
            </>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 sm:p-4">
          <div className="text-xs font-medium text-slate-500">Near-Expiry &amp; Transfers</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-xl font-semibold tabular-nums sm:gap-3 sm:text-2xl">
            <span className={s.nearExpiryCount > 0 ? 'text-amber-600' : 'text-slate-900'}>
              {s.nearExpiryCount}
            </span>
            <span className="text-sm font-normal text-slate-400">/</span>
            <span className="text-teal-700">{s.activeTransfersCount}</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 sm:text-xs">
            {s.nearExpiryCount} expiring ≤7d · {s.pendingApprovalsCount} pending
          </div>
        </div>
      </div>

      {/* Main Split: Consumption Trend & Priority Alerts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Hospital Resource Consumption Trend (14 Days)
              </h2>
              <p className="text-xs text-slate-500">
                Derived strictly from this organization&apos;s own historical usage logs.
              </p>
            </div>
            {data.consumptionTrend.some((c) => c.is_synthetic === 1) && (
              <DataProvenanceTag kind="synthetic" />
            )}
          </div>

          {data.consumptionTrend.length === 0 ? (
            <div className="mt-6 flex h-56 flex-col items-center justify-center rounded-md border border-dashed border-slate-200 bg-slate-50 p-6 text-center">
              <p className="text-sm font-medium text-slate-700">No historical consumption records available</p>
              <p className="mt-1 text-xs text-slate-500">
                Upload your hospital&apos;s CSV/Excel usage history in Forecasting &amp; Risk Monitoring to view trends.
              </p>
              <Link
                to={portalPath('/forecasting')}
                className="mt-3 rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
              >
                Upload Historical Usage
              </Link>
            </div>
          ) : (
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.consumptionTrend} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="usage_date" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => String(v).slice(5)} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '6px',
                      borderColor: '#cbd5e1',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total_used"
                    name="Total Units Consumed"
                    stroke="#0f766e"
                    fill="#ccfbf1"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Priority Alerts & Shortage Action Panel */}
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-900">Priority Alerts</h2>
            <span className="font-mono text-xs text-slate-500">{data.priorityAlerts.length} unread</span>
          </div>

          <div className="mt-4 space-y-2.5">
            {data.confirmedShortages.map((cs) => (
              <div key={`cs-${cs.resource_id}`} className="rounded-md border border-red-200 bg-red-50/70 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-red-700">CONFIRMED SHORTAGE</span>
                  <span className="font-mono text-red-700">
                    {cs.available_qty} / {cs.safety_stock} {cs.unit}
                  </span>
                </div>
                <div className="mt-1 text-sm font-medium text-slate-900">{cs.resource_name}</div>
                <Link
                  to={portalPath('/exchange')}
                  className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-teal-800 hover:underline"
                >
                  <span>Find Compatible Surplus</span>
                  <ArrowRight className="h-3 w-3" />
                </Link>
              </div>
            ))}

            {data.priorityAlerts.slice(0, 4).map((alert) => (
              <Link
                key={alert.id}
                to={portalPath(alert.link_path)}
                className="block rounded-md border border-slate-200 bg-white p-3 transition-colors hover:border-teal-500"
              >
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={`font-semibold ${
                      alert.severity === 'critical'
                        ? 'text-red-600'
                        : alert.severity === 'warning'
                        ? 'text-amber-600'
                        : 'text-teal-700'
                    }`}
                  >
                    {alert.severity.toUpperCase()}
                  </span>
                </div>
                <div className="mt-0.5 text-sm font-medium text-slate-900">{alert.title}</div>
                <p className="mt-0.5 text-xs text-slate-600">{alert.message}</p>
              </Link>
            ))}

            {data.confirmedShortages.length === 0 && data.priorityAlerts.length === 0 && (
              <p className="py-8 text-center text-xs text-slate-500">
                No critical alerts or shortages detected at this facility.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Recent Inventory Activity Table */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Recent Inventory Activity
          </h2>
          <Link to={portalPath('/inventory')} className="text-xs font-medium text-teal-700 hover:underline">
            View All Batches
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-2.5">Timestamp</th>
                <th className="px-5 py-2.5">Resource</th>
                <th className="px-5 py-2.5">Batch</th>
                <th className="px-5 py-2.5">Action</th>
                <th className="px-5 py-2.5 text-right">Delta</th>
                <th className="px-5 py-2.5">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.recentHistory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-6 text-center text-xs text-slate-500">
                    No inventory modifications recorded yet.
                  </td>
                </tr>
              ) : (
                data.recentHistory.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {h.created_at.slice(0, 16)}
                    </td>
                    <td className="px-5 py-2.5 font-medium text-slate-900">{h.resource_name}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-600">{h.batch_number}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-700">{h.action_type}</td>
                    <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums">
                      {h.delta_total !== 0 ? (
                        <span className={h.delta_total > 0 ? 'text-emerald-700' : 'text-red-600'}>
                          {h.delta_total > 0 ? `+${h.delta_total}` : h.delta_total} total
                        </span>
                      ) : (
                        <span className="text-slate-600">
                          {h.delta_reserved !== 0 ? `${h.delta_reserved > 0 ? '+' : ''}${h.delta_reserved} res` : 'updated'}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-2.5 text-xs text-slate-600">{h.note}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
