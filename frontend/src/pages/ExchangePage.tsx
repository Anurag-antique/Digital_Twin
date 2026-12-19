import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Info, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { usePortalPath } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';

interface SurplusItem {
  declaration_id: number;
  batch_id: number;
  resource_id: number;
  declared_quantity: number;
  resource_name: string;
  category: string;
  unit: string;
  is_blood_product: number;
  storage_type: string;
  expiry_date: string;
  unit_cost: number;
  supplying_org_id: number;
  supplying_org_name: string;
  org_type: string;
  city: string;
  state: string;
  note: string;
}

interface MatchCandidate {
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
}

interface MatchResult {
  requestId: number | null;
  resourceId: number;
  resourceName: string;
  requestedQuantity: number;
  totalAllocatable: number;
  shortfallRemaining: number;
  eligibleMatches: MatchCandidate[];
  rejectedCandidates: MatchCandidate[];
}

export function ExchangePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const portalPath = usePortalPath();
  const initialRequestId = searchParams.get('requestId');

  const [surplusList, setSurplusList] = useState<SurplusItem[]>([]);
  const [openRequests, setOpenRequests] = useState<Array<{ id: number; resource_id: number; resource_name: string; required_quantity: number; fulfilled_quantity: number; urgency: string; unit: string }>>([]);
  const [catalog, setCatalog] = useState<Array<{ id: number; name: string; unit: string }>>([]);

  const [selectedRequestId, setSelectedRequestId] = useState<string>(initialRequestId || '');
  const [adHocResourceId, setAdHocResourceId] = useState<string>('');
  const [adHocQty, setAdHocQty] = useState<string>('20');
  const [adHocMinShelf, setAdHocMinShelf] = useState<string>('7');
  const [adHocConsumption, setAdHocConsumption] = useState<string>('6');

  const [matchResult, setMatchResult] = useState<MatchResult | null>(null);
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [confirmTransferCandidate, setConfirmTransferCandidate] = useState<MatchCandidate | null>(null);
  const [transferQty, setTransferQty] = useState<number>(0);

  const loadBase = async () => {
    try {
      const [surRes, reqRes, catRes] = await Promise.all([
        apiRequest<{ surplus: SurplusItem[] }>('/api/exchange/surplus'),
        apiRequest<{ requests: Array<{ id: number; resource_id: number; resource_name: string; required_quantity: number; fulfilled_quantity: number; urgency: string; status: string; unit: string }> }>('/api/requests'),
        apiRequest<{ resources: Array<{ id: number; name: string; unit: string }> }>('/api/catalog'),
      ]);
      setSurplusList(surRes.surplus);
      const activeReqs = reqRes.requests.filter((r) => !['Fulfilled', 'Cancelled', 'Expired'].includes(r.status));
      setOpenRequests(activeReqs);
      setCatalog(catRes.resources);
      if (!adHocResourceId && catRes.resources[0]) {
        setAdHocResourceId(String(catRes.resources[0].id));
      }
      if (initialRequestId) {
        runMatchForRequest(initialRequestId);
      }
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  useEffect(() => {
    loadBase();
  }, []);

  const runMatchForRequest = async (reqId: string) => {
    if (!reqId) return;
    setMatchingBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<MatchResult>('/api/exchange/match', {
        method: 'POST',
        body: JSON.stringify({ requestId: Number(reqId) }),
      });
      setMatchResult(res);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setMatchingBusy(false);
    }
  };

  const runAdHocMatch = async () => {
    if (!adHocResourceId) return;
    setMatchingBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<MatchResult>('/api/exchange/match', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: Number(adHocResourceId),
          neededQty: Number(adHocQty),
          minShelfLifeDays: Number(adHocMinShelf),
          expectedDailyConsumption: Number(adHocConsumption),
          hoursUntilDeadline: 48,
          urgency: 'high',
        }),
      });
      setMatchResult(res);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleInitiateTransfer = async () => {
    if (!confirmTransferCandidate) return;
    try {
      const res = await apiRequest<{ transferId: number }>('/api/transfers', {
        method: 'POST',
        body: JSON.stringify({
          requestId: matchResult?.requestId || (selectedRequestId ? Number(selectedRequestId) : null),
          supplyingOrgId: confirmTransferCandidate.supplyingOrgId,
          batchId: confirmTransferCandidate.batchId,
          quantity: transferQty,
          transportCost: confirmTransferCandidate.transportCost,
        }),
      });
      setConfirmTransferCandidate(null);
      setFeedback({
        type: 'success',
        text: `Transfer #${res.transferId} initiated! Awaiting supplier approval before stock reservation & dispatch.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
      setConfirmTransferCandidate(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Resource Exchange</h1>
        <p className="mt-1 text-xs text-slate-500">
          Displays only explicitly declared surplus from verified organizations. Supplier safety stock, private inventory, and consumption records remain protected.
        </p>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-md border px-4 py-3 text-sm ${
            feedback.type === 'error'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          <span>{feedback.text}</span>
          {feedback.type === 'success' && (
            <button
              type="button"
              onClick={() => navigate(portalPath('/transfers'))}
              className="ml-4 font-semibold underline whitespace-nowrap"
            >
              Open Transfers
            </button>
          )}
        </div>
      )}

      {/* Intelligent Matching Engine Controls */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Match Against Open Resource Request
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Runs constraint checks, multi-supplier split allocation, and Consumption-Before-Expiry validation.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <select
              value={selectedRequestId}
              onChange={(e) => setSelectedRequestId(e.target.value)}
              className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select an active request...</option>
              {openRequests.map((r) => (
                <option key={r.id} value={r.id}>
                  #{r.id} · {r.resource_name} ({r.required_quantity - r.fulfilled_quantity} {r.unit} needed · {r.urgency})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!selectedRequestId || matchingBusy}
              onClick={() => runMatchForRequest(selectedRequestId)}
              className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
            >
              {matchingBusy ? 'Matching...' : 'Run Matching Engine'}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Ad-Hoc Surplus Compatibility Search
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2">
              <label className="block text-[11px] font-medium text-slate-600">Resource</label>
              <select
                value={adHocResourceId}
                onChange={(e) => setAdHocResourceId(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {catalog.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600">Qty Needed</label>
              <input
                type="number"
                min={1}
                value={adHocQty}
                onChange={(e) => setAdHocQty(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600">Min Shelf (d)</label>
              <input
                type="number"
                min={1}
                value={adHocMinShelf}
                onChange={(e) => setAdHocMinShelf(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span>Daily consumption:</span>
              <input
                type="number"
                min={1}
                value={adHocConsumption}
                onChange={(e) => setAdHocConsumption(e.target.value)}
                className="w-16 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
              />
            </div>
            <button
              type="button"
              disabled={matchingBusy}
              onClick={runAdHocMatch}
              className="rounded-md border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              Evaluate Network
            </button>
          </div>
        </div>
      </div>

      {/* Matching Engine Output */}
      {matchResult && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Matching Results · {matchResult.resourceName}
              </h2>
              <p className="text-xs text-slate-500">
                Requested: <strong className="font-mono">{matchResult.requestedQuantity}</strong> · Allocatable across eligible suppliers:{' '}
                <strong className="font-mono text-teal-700">{matchResult.totalAllocatable}</strong> · Remaining shortfall:{' '}
                <strong className="font-mono text-amber-700">{matchResult.shortfallRemaining}</strong>
              </p>
            </div>
            {matchResult.requestId && (
              <button
                type="button"
                onClick={() => navigate(portalPath(`/procurement?requestId=${matchResult.requestId}`))}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <span>Compare with Fresh Procurement</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Eligible Ranked Suppliers */}
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Eligible Supplier Recommendations ({matchResult.eligibleMatches.length})
            </h3>
            {matchResult.eligibleMatches.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                No eligible surplus satisfied all mandatory safety, shelf-life, and consumption-before-expiry constraints.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
                {matchResult.eligibleMatches.map((m) => (
                  <div key={m.batchId} className="rounded-md border border-slate-200 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                          <span className="font-semibold text-slate-900">{m.supplyingOrgName}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {m.city}, {m.state} · Batch {m.batchNumber}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono text-sm font-bold text-teal-700">Score {m.score}</div>
                        <div className="text-[11px] text-slate-500">
                          {m.distanceKm} km · ETA {m.estimatedDeliveryHours}h
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2 rounded bg-slate-50 p-2.5 text-xs sm:grid-cols-3">
                      <div>
                        <div className="text-slate-500">Recommended</div>
                        <div className="font-mono font-semibold text-slate-900">
                          {m.allocatedQuantity} / {m.confirmedTransferableQty} {m.unit}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Shelf Life</div>
                        <div className="font-mono font-semibold text-slate-900">{m.remainingShelfLifeDays}d</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Est. Transport</div>
                        <div className="font-mono font-semibold text-slate-900">${m.transportCost.toFixed(2)}</div>
                      </div>
                    </div>

                    <ul className="mt-3 space-y-1 text-xs text-slate-600">
                      {m.explanations.map((exp, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600" />
                          <span>{exp}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="mt-4 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmTransferCandidate(m);
                          setTransferQty(m.allocatedQuantity > 0 ? m.allocatedQuantity : Math.min(m.confirmedTransferableQty, 10));
                        }}
                        className="rounded-md bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
                      >
                        Request Transfer ({m.allocatedQuantity > 0 ? m.allocatedQuantity : m.confirmedTransferableQty} {m.unit})
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Rejected Candidates with Transparent Reasons */}
          {matchResult.rejectedCandidates.length > 0 && (
            <div className="border-t border-slate-100 pt-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Rejected Surplus Candidates ({matchResult.rejectedCandidates.length})
              </h3>
              <div className="mt-2 space-y-2">
                {matchResult.rejectedCandidates.map((r) => (
                  <div key={r.batchId} className="flex items-start gap-2.5 rounded-md border border-red-100 bg-red-50/50 p-3 text-xs">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <div>
                      <span className="font-semibold text-slate-900">{r.supplyingOrgName}</span> (Batch {r.batchNumber} · {r.remainingShelfLifeDays}d shelf life)
                      <div className="mt-0.5 text-red-700">{r.rejectionReason}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Publicly Authorized Network Surplus Directory */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Authorized Network Surplus Directory
          </h2>
          <p className="text-xs text-slate-500">
            Only explicitly declared transferable quantities are visible.
          </p>
        </div>
        {/* Mobile Card View (<768px) */}
        <div className="divide-y divide-slate-100 md:hidden">
          {surplusList.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              No authorized surplus currently shared by peer facilities.
            </div>
          ) : (
            surplusList.map((s) => (
              <div key={`msd-${s.declaration_id}`} className="space-y-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900">{s.resource_name}</div>
                    <div className="text-xs text-slate-500">
                      {s.supplying_org_name} · {s.city}, {s.state}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-semibold text-teal-700">
                    {s.declared_quantity} {s.unit}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>
                    Exp <span className="font-mono text-slate-700">{s.expiry_date}</span> · {s.storage_type}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAdHocResourceId(String(s.resource_id));
                      setAdHocQty(String(Math.min(20, s.declared_quantity)));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    Check Compatibility
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table View (>=768px) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Organization</th>
                <th className="px-4 py-2.5">Resource</th>
                <th className="px-4 py-2.5 text-right">Transferable Surplus</th>
                <th className="px-4 py-2.5">Expiry</th>
                <th className="px-4 py-2.5">Storage</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {surplusList.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-500">
                    No authorized surplus currently shared by peer facilities.
                  </td>
                </tr>
              ) : (
                surplusList.map((s) => (
                  <tr key={s.declaration_id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{s.supplying_org_name}</div>
                      <div className="text-xs text-slate-500">
                        {s.city}, {s.state}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-800">{s.resource_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-teal-700 tabular-nums">
                      {s.declared_quantity} {s.unit}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{s.expiry_date}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{s.storage_type}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setAdHocResourceId(String(s.resource_id));
                          setAdHocQty(String(Math.min(20, s.declared_quantity)));
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="text-xs font-medium text-teal-700 hover:underline"
                      >
                        Check Compatibility
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmTransferCandidate)}
        title="Initiate Dual-Approved Transfer Request"
        description={`Request ${transferQty} ${confirmTransferCandidate?.unit} of ${confirmTransferCandidate?.resourceName} from ${confirmTransferCandidate?.supplyingOrgName}? Your receiving approval will be recorded and the supplying hospital must independently approve before stock reservation.`}
        confirmLabel="Initiate Transfer"
        onConfirm={handleInitiateTransfer}
        onCancel={() => setConfirmTransferCandidate(null)}
      />
    </div>
  );
}
