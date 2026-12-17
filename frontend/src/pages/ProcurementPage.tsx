import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowRight, CheckCircle2, Droplets, Scale } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { usePortalPath } from '../context/AuthContext.tsx';

interface OpenRequest {
  id: number;
  resource_name: string;
  unit: string;
  is_blood_product: number;
  required_quantity: number;
  fulfilled_quantity: number;
  urgency: string;
}

interface ProcurementComparison {
  requestId: number;
  resourceName: string;
  unit: string;
  isBloodProduct: boolean;
  neededQty: number;
  existingUsableInventory: number;
  dailyConsumption: number;
  consumptionSource: 'forecast' | 'hospital_declared_estimate';
  quoteSourceLabel: string;
  redistribution: {
    availableQty: number;
    unitCost?: number;
    processingCostPerUnit?: number;
    purchaseCost?: number;
    transportCost: number;
    deliveryHours: number | null;
    remainingShelfLifeDays: number | null;
    expectedConsumptionBeforeExpiry: number;
  };
  freshProcurement: {
    unitCost: number;
    transportCost: number;
    totalCost: number;
    deliveryHours: number;
    shelfLifeDays: number;
  } | null;
  potentialExpiryLoss: number;
  netFinancialBenefit: number;
  recommendation: string;
  rationale: string;
}

export function ProcurementPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const portalPath = usePortalPath();
  const initialReqId = searchParams.get('requestId') || '';

  const [requests, setRequests] = useState<OpenRequest[]>([]);
  const [selectedRequestId, setSelectedRequestId] = useState(initialReqId);
  const [freshUnitCost, setFreshUnitCost] = useState('');
  const [freshTransportCost, setFreshTransportCost] = useState('65');
  const [freshDeliveryHours, setFreshDeliveryHours] = useState('36');
  const [freshShelfLifeDays, setFreshShelfLifeDays] = useState('180');

  const [comparison, setComparison] = useState<ProcurementComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<{ requests: Array<OpenRequest & { status: string }> }>('/api/requests')
      .then((res) => {
        const open = res.requests.filter((r) => !['Fulfilled', 'Cancelled', 'Expired'].includes(r.status));
        setRequests(open);
        if (!selectedRequestId && open[0]) {
          setSelectedRequestId(String(open[0].id));
        }
      })
      .catch(() => {});
  }, []);

  const runComparison = async () => {
    if (!selectedRequestId) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest<ProcurementComparison>('/api/procurement/compare', {
        method: 'POST',
        body: JSON.stringify({
          requestId: Number(selectedRequestId),
          freshUnitCost: freshUnitCost ? Number(freshUnitCost) : undefined,
          freshTransportCost: freshTransportCost ? Number(freshTransportCost) : undefined,
          freshDeliveryHours: freshDeliveryHours ? Number(freshDeliveryHours) : undefined,
          freshShelfLifeDays: freshShelfLifeDays ? Number(freshShelfLifeDays) : undefined,
          quoteSourceLabel: freshUnitCost
            ? 'Hospital-Entered Supplier Quotation'
            : 'Synthetic Reference Supplier Quotation (No Live Manufacturer API)',
        }),
      });
      setComparison(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialReqId) {
      runComparison();
    }
  }, [initialReqId]);

  const selectedReq = requests.find((r) => String(r.id) === selectedRequestId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Smart Procurement</h1>
        <p className="mt-1 text-xs text-slate-500">
          Compare fresh-stock supplier quotations against verified network redistribution with Consumption-Before-Expiry validation. Blood products follow dedicated medical transfer workflows rather than commercial merchandise comparisons.
        </p>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {/* Configuration Panel */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <label className="block text-xs font-medium text-slate-700">Target Resource Request</label>
            <select
              value={selectedRequestId}
              onChange={(e) => setSelectedRequestId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select open request...</option>
              {requests.map((r) => (
                <option key={r.id} value={r.id}>
                  #{r.id} · {r.resource_name} ({r.required_quantity - r.fulfilled_quantity} {r.unit})
                </option>
              ))}
            </select>
          </div>

          {!selectedReq?.is_blood_product && (
            <>
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Fresh Unit Quote ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={freshUnitCost}
                  onChange={(e) => setFreshUnitCost(e.target.value)}
                  placeholder="Synthetic auto"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Fresh Delivery (h)</label>
                <input
                  type="number"
                  value={freshDeliveryHours}
                  onChange={(e) => setFreshDeliveryHours(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Fresh Shelf (d)</label>
                <input
                  type="number"
                  value={freshShelfLifeDays}
                  onChange={(e) => setFreshShelfLifeDays(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </>
          )}

          <div className="flex items-end lg:col-span-2">
            <button
              type="button"
              disabled={!selectedRequestId || busy}
              onClick={runComparison}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Scale className="h-4 w-4" />
              <span>{busy ? 'Evaluating...' : 'Evaluate'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Evaluation Output */}
      {comparison && (
        <div className="space-y-6">
          {/* Recommendation Banner */}
          <div className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                  {comparison.isBloodProduct ? (
                    <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                      <Droplets className="h-3.5 w-3.5" />
                      Clinical Blood Product Transfer Workflow
                    </span>
                  ) : (
                    <span>{comparison.quoteSourceLabel}</span>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>
                    Consumption source:{' '}
                    {comparison.consumptionSource === 'forecast'
                      ? 'Consented Local 72h Forecast'
                      : 'Hospital-Declared Estimate'}
                  </span>
                </div>
                <h2 className="mt-2 font-display text-xl font-bold text-slate-900">
                  Recommendation: {comparison.recommendation}
                </h2>
                <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
                  {comparison.rationale}
                </p>
              </div>

              <button
                type="button"
                onClick={() => navigate(portalPath(`/exchange?requestId=${comparison.requestId}`))}
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
              >
                <span>Proceed to Exchange Matching</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Side-by-Side Comparison */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Redistribution Card */}
            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Network Redistribution Option
                </h3>
                <CheckCircle2 className="h-4 w-4 text-teal-700" />
              </div>

              <dl className="mt-4 space-y-2.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Matched Allocatable Qty</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {comparison.redistribution.availableQty} / {comparison.neededQty} {comparison.unit}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Delivery Lead Time</dt>
                  <dd className="font-mono text-slate-900">
                    {comparison.redistribution.deliveryHours !== null
                      ? `${comparison.redistribution.deliveryHours} hours`
                      : 'Unavailable'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Remaining Shelf Life</dt>
                  <dd className="font-mono text-slate-900">
                    {comparison.redistribution.remainingShelfLifeDays !== null
                      ? `${comparison.redistribution.remainingShelfLifeDays} days`
                      : 'N/A'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Transport Cost</dt>
                  <dd className="font-mono text-slate-900">
                    ${comparison.redistribution.transportCost.toFixed(2)}
                  </dd>
                </div>
                <div className="flex justify-between border-t border-slate-100 pt-2.5">
                  <dt className="text-slate-500">Existing Usable Stock</dt>
                  <dd className="font-mono text-slate-900">
                    {comparison.existingUsableInventory} {comparison.unit}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Expected Consumption Before Expiry</dt>
                  <dd className="font-mono font-semibold text-emerald-700">
                    {comparison.redistribution.expectedConsumptionBeforeExpiry} {comparison.unit}
                  </dd>
                </div>
                {!comparison.isBloodProduct && (
                  <>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Potential Expiry Loss</dt>
                      <dd className="font-mono font-semibold text-red-600">
                        ${comparison.potentialExpiryLoss.toFixed(2)}
                      </dd>
                    </div>
                    <div className="flex justify-between border-t border-slate-100 pt-2.5 font-semibold">
                      <dt className="text-slate-900">Net Financial Benefit</dt>
                      <dd
                        className={`font-mono ${
                          comparison.netFinancialBenefit >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {comparison.netFinancialBenefit >= 0 ? '+' : ''}${comparison.netFinancialBenefit.toFixed(2)}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            </div>

            {/* Fresh Stock Card OR Blood Clinical Stewardship Card */}
            {comparison.isBloodProduct ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
                  <AlertCircle className="h-4 w-4 text-red-700" />
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Blood Component Clinical Transfer Standard
                  </h3>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-slate-600">
                  Blood components ({comparison.resourceName}) are non-commercial clinical resources. Commercial discount optimization and retail procurement comparisons are intentionally disabled.
                </p>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">
                  Allocation decisions strictly evaluate ABO/Rh compatibility, remaining shelf life ({comparison.redistribution.remainingShelfLifeDays ?? 'N/A'} days), cold-chain transport suitability, and hospital daily utilization ({comparison.dailyConsumption} {comparison.unit}/day).
                </p>
              </div>
            ) : (
              comparison.freshProcurement && (
                <div className="rounded-lg border border-slate-200 bg-white p-5">
                  <div className="border-b border-slate-100 pb-3">
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      Fresh-Stock Procurement Baseline
                    </h3>
                  </div>
                  <dl className="mt-4 space-y-2.5 text-sm">
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Quoted Unit Cost</dt>
                      <dd className="font-mono text-slate-900">
                        ${comparison.freshProcurement.unitCost.toFixed(2)} / {comparison.unit}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Shipping &amp; Cold-Chain Freight</dt>
                      <dd className="font-mono text-slate-900">
                        ${comparison.freshProcurement.transportCost.toFixed(2)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Total Procurement Cost ({comparison.neededQty} {comparison.unit})</dt>
                      <dd className="font-mono font-semibold text-slate-900">
                        ${comparison.freshProcurement.totalCost.toFixed(2)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Supplier Lead Time</dt>
                      <dd className="font-mono text-slate-900">
                        {comparison.freshProcurement.deliveryHours} hours
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Fresh Batch Shelf Life</dt>
                      <dd className="font-mono text-slate-900">
                        {comparison.freshProcurement.shelfLifeDays} days
                      </dd>
                    </div>
                  </dl>
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
