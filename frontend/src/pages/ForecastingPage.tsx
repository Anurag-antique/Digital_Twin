import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Download, FileSpreadsheet, ShieldAlert, TrendingUp } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { usePortalPath } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { DataProvenanceTag } from '../components/DataProvenanceTag.tsx';

interface ForecastResource {
  resourceId: number;
  resourceName: string;
  unit: string;
  category: string;
  isBloodProduct: boolean;
  dataPointsUsed: number;
  minRequiredDays: number;
  sufficientData: boolean;
  isSyntheticSource: boolean;
  modelName: string;
  maeScore: number;
  currentUsableStock: number;
  safetyStock: number;
  horizons: Array<{
    horizonHours: 24 | 48 | 72;
    predictedDemand: number;
    uncertaintyLow: number;
    uncertaintyHigh: number;
    stockoutRisk: 'low' | 'moderate' | 'high' | 'critical';
    projectedGap: number;
  }>;
  preventiveRecommendation: {
    recommended: boolean;
    suggestedQuantity: number;
    urgency: 'low' | 'medium' | 'high' | 'critical';
    reason: string;
  };
  historySeries: Array<{ date: string; quantityUsed: number; isSynthetic: boolean }>;
}

interface ExpiryAlert {
  batch_id: number;
  batch_number: string;
  available_quantity: number;
  expiry_date: string;
  resource_name: string;
  unit: string;
  days_remaining: number;
}

interface ForecastingResponse {
  consent: {
    consented: number;
    consented_at: string | null;
    withdrawn_at: string | null;
    min_history_days_required: number;
  };
  consented: boolean;
  message?: string;
  forecasts: ForecastResource[];
  expiryAlerts: ExpiryAlert[];
  historySummary: Array<{
    resource_id: number;
    resource_name: string;
    days_count: number;
    first_date: string;
    last_date: string;
    has_synthetic: number;
  }>;
}

export function ForecastingPage() {
  const navigate = useNavigate();
  const portalPath = usePortalPath();
  const [data, setData] = useState<ForecastingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const [uploadRows, setUploadRows] = useState<Array<Record<string, unknown>>>([]);
  const [showUpload, setShowUpload] = useState(false);

  const loadData = async () => {
    try {
      const res = await apiRequest<ForecastingResponse>('/api/forecasting');
      setData(res);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const toggleConsent = async (consented: boolean) => {
    setFeedback(null);
    try {
      await apiRequest('/api/forecasting/consent', {
        method: 'POST',
        body: JSON.stringify({
          consented,
          notes: consented
            ? 'Hospital granted explicit consent for local demand forecasting.'
            : 'Hospital withdrew forecasting consent; predictions purged.',
        }),
      });
      setConfirmWithdraw(false);
      setFeedback({
        type: 'success',
        text: consented
          ? 'Forecasting consent enabled. Evaluating hospital-specific historical usage...'
          : 'Forecasting consent withdrawn. Future predictions stopped and existing forecasts cleared.',
      });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]]);
    setUploadRows(rows);
  };

  const submitHistoryUpload = async () => {
    try {
      const res = await apiRequest<{ upserted: number; errors: Array<{ row: number; error: string }> }>(
        '/api/forecasting/upload-history',
        {
          method: 'POST',
          body: JSON.stringify({ rows: uploadRows }),
        }
      );
      setShowUpload(false);
      setUploadRows([]);
      setFeedback({
        type: 'success',
        text: `Uploaded ${res.upserted} hospital consumption record(s)${res.errors.length ? ` (${res.errors.length} skipped)` : ''}.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const downloadSampleHistory = () => {
    const lines = ['resource_name,usage_date,quantity_used'];
    for (let d = 16; d >= 1; d--) {
      const dt = new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
      lines.push(`Meropenem 1g IV Vial,${dt},${Math.round(8 + Math.sin(d) * 2)}`);
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample_consumption_history.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const createPreventiveRequest = async (f: ForecastResource) => {
    try {
      await apiRequest('/api/requests', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: f.resourceId,
          requiredQuantity: Math.max(1, f.preventiveRecommendation.suggestedQuantity),
          urgency: f.preventiveRecommendation.urgency,
          requiredDeadline: new Date(Date.now() + 48 * 3600000).toISOString(),
          minRemainingShelfLifeDays: 14,
          expectedDailyConsumption: f.horizons[0]?.predictedDemand || 5,
          additionalInstructions: `Preventive replenishment from consented 72h forecast (${f.modelName}).`,
          shareWithNetwork: true,
        }),
      });
      setFeedback({
        type: 'success',
        text: `Preventive request created for ${f.preventiveRecommendation.suggestedQuantity} ${f.unit} of ${f.resourceName}.`,
      });
      navigate(portalPath('/requests'));
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  if (loading || !data) {
    return <div className="p-6 text-sm text-slate-500">Loading forecasting and risk monitoring...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Forecasting &amp; Risk Monitoring
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Predictions run strictly on this hospital&apos;s own historical consumption after explicit consent and sufficiency checks (min {data.consent.min_history_days_required} days). Never uses peer data or generative AI numbers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowUpload(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Upload Usage History (CSV/Excel)</span>
          </button>

          {data.consented ? (
            <button
              type="button"
              onClick={() => setConfirmWithdraw(true)}
              className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-100"
            >
              Withdraw Forecasting Consent
            </button>
          ) : (
            <button
              type="button"
              onClick={() => toggleConsent(true)}
              className="rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800"
            >
              Grant Forecasting Consent
            </button>
          )}
        </div>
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

      {/* Consent Gate Banner */}
      {!data.consented ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-5">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Forecasting Disabled Pending Hospital Consent
              </h2>
              <p className="mt-1 text-sm text-slate-700">
                {data.message} Manual resource requests, resource exchange, and batch-level expiry alerts remain fully operational without forecasting consent.
              </p>
              <button
                type="button"
                onClick={() => toggleConsent(true)}
                className="mt-3 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                Enable Hospital-Specific Forecasting
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {data.forecasts.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
              No historical consumption logs found for this facility yet. Upload at least 14 days of CSV/Excel usage data to compute 24h–72h forecasts.
            </div>
          ) : (
            data.forecasts.map((f) => (
              <div key={f.resourceId} className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-teal-700" />
                      <h2 className="font-display text-lg font-bold text-slate-900">{f.resourceName}</h2>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>{f.modelName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{f.dataPointsUsed} days analyzed</span>
                      {f.sufficientData && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">Chronological MAE: {f.maeScore}</span>
                        </>
                      )}
                      {f.isSyntheticSource && (
                        <>
                          <span aria-hidden="true">·</span>
                          <DataProvenanceTag kind="synthetic" detail="Synthetic Historical Baseline" />
                        </>
                      )}
                    </div>
                  </div>

                  <div className="text-right text-xs">
                    <div className="text-slate-500">Usable Stock / Safety Stock</div>
                    <div className="font-mono text-base font-semibold text-slate-900">
                      {f.currentUsableStock} / {f.safetyStock} {f.unit}
                    </div>
                  </div>
                </div>

                {!f.sufficientData ? (
                  <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
                    <strong>Insufficient Historical Data:</strong> {f.preventiveRecommendation.reason} Predictions are withheld rather than fabricated.
                  </div>
                ) : (
                  <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="h-56 lg:col-span-6">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={f.historySeries.slice(-21)} margin={{ top: 5, right: 10, left: -15, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={(v) => String(v).slice(5)} />
                          <YAxis tick={{ fontSize: 10, fill: '#64748b' }} />
                          <Tooltip />
                          <Area
                            type="monotone"
                            dataKey="quantityUsed"
                            name={`Daily Usage (${f.unit})`}
                            stroke="#0f766e"
                            fill="#ccfbf1"
                            strokeWidth={2}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="space-y-4 lg:col-span-6">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {f.horizons.map((h) => (
                          <div key={h.horizonHours} className="rounded-md border border-slate-200 p-3">
                            <div className="text-xs font-medium text-slate-500">{h.horizonHours}h Forecast</div>
                            <div className="mt-1 font-mono text-lg font-bold text-slate-900">
                              {h.predictedDemand} {f.unit}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                              CI [{h.uncertaintyLow}–{h.uncertaintyHigh}]
                            </div>
                            <div
                              className={`mt-1.5 text-xs font-semibold uppercase ${
                                h.stockoutRisk === 'critical'
                                  ? 'text-red-600'
                                  : h.stockoutRisk === 'high'
                                  ? 'text-amber-600'
                                  : 'text-emerald-700'
                              }`}
                            >
                              {h.stockoutRisk} risk
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-slate-900">Preventive Assessment: </span>
                            <span className="text-slate-700">{f.preventiveRecommendation.reason}</span>
                          </div>
                          {f.preventiveRecommendation.recommended && (
                            <button
                              type="button"
                              onClick={() => createPreventiveRequest(f)}
                              className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
                            >
                              Create Preventive Request ({f.preventiveRecommendation.suggestedQuantity} {f.unit})
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Independent Batch-Level Expiry Alerts (Always active regardless of forecasting consent) */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Batch-Level Expiry Alerts (Independent of Forecasting)
            </h2>
          </div>
          <span className="font-mono text-xs text-slate-500">{data.expiryAlerts.length} batch(es) within 14 days</span>
        </div>
        {/* Mobile Card View (<768px) */}
        <div className="divide-y divide-slate-100 md:hidden">
          {data.expiryAlerts.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              No batches expiring within the next 14 days.
            </div>
          ) : (
            data.expiryAlerts.map((a) => (
              <div key={`ma-${a.batch_id}`} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="truncate font-medium text-slate-900">{a.resource_name}</div>
                  <div className="mt-0.5 font-mono text-xs text-slate-500">
                    {a.batch_number} · {a.available_quantity} {a.unit} · Exp {a.expiry_date}
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded px-2 py-0.5 font-mono text-xs font-semibold ${
                    a.days_remaining <= 4 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'
                  }`}
                >
                  {a.days_remaining}d
                </span>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table View (>=768px) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Resource</th>
                <th className="px-4 py-2.5">Batch #</th>
                <th className="px-4 py-2.5 text-right">Available</th>
                <th className="px-4 py-2.5">Expiry Date</th>
                <th className="px-4 py-2.5 text-right">Days Remaining</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.expiryAlerts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-500">
                    No batches expiring within the next 14 days.
                  </td>
                </tr>
              ) : (
                data.expiryAlerts.map((a) => (
                  <tr key={a.batch_id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{a.resource_name}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{a.batch_number}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {a.available_quantity} {a.unit}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs">{a.expiry_date}</td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono font-semibold ${
                        a.days_remaining <= 4 ? 'text-red-600' : 'text-amber-600'
                      }`}
                    >
                      {a.days_remaining}d
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Upload Consumption History Modal */}
      {showUpload && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-slate-900">Upload Historical Usage</h2>
              <button
                type="button"
                onClick={downloadSampleHistory}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Sample CSV</span>
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Columns: `resource_name`, `usage_date` (YYYY-MM-DD), `quantity_used`. Data remains strictly private to your hospital.
            </p>
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={handleFileChange}
              className="mt-4 block w-full text-xs text-slate-600 file:mr-4 file:rounded-md file:border-0 file:bg-teal-50 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-teal-700"
            />
            {uploadRows.length > 0 && (
              <p className="mt-3 text-xs font-medium text-emerald-700">
                Parsed {uploadRows.length} historical rows ready to import.
              </p>
            )}
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowUpload(false)}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploadRows.length === 0}
                onClick={submitHistoryUpload}
                className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
              >
                Import History
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmWithdraw}
        title="Withdraw Forecasting Consent"
        description="Withdrawing consent immediately stops demand forecasting and clears existing forecast predictions for your hospital. Manual requests and expiry alerts remain active."
        confirmLabel="Withdraw Consent"
        variant="warning"
        onConfirm={() => toggleConsent(false)}
        onCancel={() => setConfirmWithdraw(false)}
      />
    </div>
  );
}
