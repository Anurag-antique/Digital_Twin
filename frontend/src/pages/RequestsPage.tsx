import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Plus, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { usePortalPath } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';

interface CatalogResource {
  id: number;
  name: string;
  unit: string;
  category: string;
  storage_type: string;
}

interface ResourceRequestItem {
  id: number;
  resource_id: number;
  resource_name: string;
  unit: string;
  required_quantity: number;
  fulfilled_quantity: number;
  urgency: 'low' | 'medium' | 'high' | 'critical';
  required_deadline: string;
  min_remaining_shelf_life_days: number;
  storage_requirement: string;
  additional_instructions: string;
  expected_daily_consumption: number;
  status: string;
  share_with_network: number;
  created_at: string;
}

export function RequestsPage() {
  const navigate = useNavigate();
  const portalPath = usePortalPath();
  const [requests, setRequests] = useState<ResourceRequestItem[]>([]);
  const [catalog, setCatalog] = useState<CatalogResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all');

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<ResourceRequestItem | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ResourceRequestItem | null>(null);

  const [form, setForm] = useState({
    resourceId: '',
    requiredQuantity: '20',
    urgency: 'high' as 'low' | 'medium' | 'high' | 'critical',
    requiredDeadline: new Date(Date.now() + 36 * 3600000).toISOString().slice(0, 16),
    minRemainingShelfLifeDays: '7',
    expectedDailyConsumption: '6',
    additionalInstructions: '',
    shareWithNetwork: true,
  });

  const loadData = async () => {
    try {
      const [reqRes, catRes] = await Promise.all([
        apiRequest<{ requests: ResourceRequestItem[] }>('/api/requests'),
        apiRequest<{ resources: CatalogResource[] }>('/api/catalog'),
      ]);
      setRequests(reqRes.requests);
      setCatalog(catRes.resources);
      if (!form.resourceId && catRes.resources.length > 0) {
        setForm((p) => ({ ...p, resourceId: String(catRes.resources[0].id) }));
      }
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const filtered = requests.filter((r) => {
    const isClosed = ['Fulfilled', 'Cancelled', 'Expired'].includes(r.status);
    if (statusFilter === 'open') return !isClosed;
    if (statusFilter === 'closed') return isClosed;
    return true;
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      if (editing) {
        await apiRequest(`/api/requests/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            requiredQuantity: Number(form.requiredQuantity),
            urgency: form.urgency,
            requiredDeadline: new Date(form.requiredDeadline).toISOString(),
            minRemainingShelfLifeDays: Number(form.minRemainingShelfLifeDays),
            expectedDailyConsumption: Number(form.expectedDailyConsumption),
            additionalInstructions: form.additionalInstructions,
            shareWithNetwork: form.shareWithNetwork,
          }),
        });
        setFeedback({ type: 'success', text: `Request #${editing.id} updated.` });
      } else {
        await apiRequest('/api/requests', {
          method: 'POST',
          body: JSON.stringify({
            resourceId: Number(form.resourceId),
            requiredQuantity: Number(form.requiredQuantity),
            urgency: form.urgency,
            requiredDeadline: new Date(form.requiredDeadline).toISOString(),
            minRemainingShelfLifeDays: Number(form.minRemainingShelfLifeDays),
            expectedDailyConsumption: Number(form.expectedDailyConsumption),
            additionalInstructions: form.additionalInstructions,
            shareWithNetwork: form.shareWithNetwork,
          }),
        });
        setFeedback({ type: 'success', text: 'Manual resource request created and ready for matching.' });
      }
      setShowModal(false);
      setEditing(null);
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const handleCancelRequest = async () => {
    if (!cancelTarget) return;
    try {
      await apiRequest(`/api/requests/${cancelTarget.id}/cancel`, { method: 'POST' });
      setCancelTarget(null);
      setFeedback({ type: 'success', text: `Request #${cancelTarget.id} cancelled.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
      setCancelTarget(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Resource Requests</h1>
          <p className="mt-1 text-xs text-slate-500">
            Create, edit, and track hospital supply requests independently of forecasting consent.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setShowModal(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          <span>Create Request</span>
        </button>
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

      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md bg-slate-100 p-1 w-fit">
        {(['all', 'open', 'closed'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStatusFilter(tab)}
            className={`rounded px-3 py-1.5 text-xs font-medium capitalize ${
              statusFilter === tab ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab === 'all' ? 'All Requests' : tab === 'open' ? 'Active / Open' : 'Fulfilled / Cancelled'}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-slate-200 bg-white">
        {/* Mobile Card View (<768px) */}
        <div className="divide-y divide-slate-100 md:hidden">
          {loading ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">Loading resource requests...</div>
          ) : filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">No resource requests found.</div>
          ) : (
            filtered.map((r) => {
              const isClosed = ['Fulfilled', 'Cancelled', 'Expired'].includes(r.status);
              return (
                <div key={`mr-${r.id}`} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">
                        <span className="mr-1.5 font-mono text-xs text-slate-400">#{r.id}</span>
                        {r.resource_name}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        Est. {r.expected_daily_consumption} {r.unit}/day ·{' '}
                        {r.share_with_network ? 'Shared' : 'Private'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold uppercase ${
                        r.urgency === 'critical'
                          ? 'bg-red-50 text-red-700'
                          : r.urgency === 'high'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {r.urgency}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded bg-slate-50 p-2.5 text-xs">
                    <div>
                      <span className="text-slate-500">Fulfilled: </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {r.fulfilled_quantity} / {r.required_quantity} {r.unit}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Status: </span>
                      <span className="font-medium text-slate-800">{r.status}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Deadline: </span>
                      <span className="font-mono text-slate-700">{r.required_deadline.slice(0, 16).replace('T', ' ')}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Min Shelf: </span>
                      <span className="font-mono text-slate-700">{r.min_remaining_shelf_life_days}d</span>
                    </div>
                  </div>

                  {!isClosed && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => navigate(portalPath(`/exchange?requestId=${r.id}`))}
                        className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100"
                      >
                        <span>Find Match</span>
                        <ArrowRight className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate(portalPath(`/procurement?requestId=${r.id}`))}
                        className="rounded border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Compare
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(r);
                          setForm({
                            resourceId: String(r.resource_id),
                            requiredQuantity: String(r.required_quantity),
                            urgency: r.urgency,
                            requiredDeadline: r.required_deadline.slice(0, 16),
                            minRemainingShelfLifeDays: String(r.min_remaining_shelf_life_days),
                            expectedDailyConsumption: String(r.expected_daily_consumption),
                            additionalInstructions: r.additional_instructions,
                            shareWithNetwork: r.share_with_network === 1,
                          });
                          setShowModal(true);
                        }}
                        className="rounded border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setCancelTarget(r)}
                        className="ml-auto inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Cancel</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View (>=768px) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">ID &amp; Resource</th>
                <th className="px-4 py-3">Urgency</th>
                <th className="px-4 py-3 text-right">Fulfilled / Required</th>
                <th className="px-4 py-3">Min Shelf Life</th>
                <th className="px-4 py-3">Deadline</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading resource requests...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                    No resource requests found.
                  </td>
                </tr>
              ) : (
                filtered.map((r) => {
                  const isClosed = ['Fulfilled', 'Cancelled', 'Expired'].includes(r.status);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">
                          <span className="font-mono text-xs text-slate-400 mr-1.5">#{r.id}</span>
                          {r.resource_name}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          Est. {r.expected_daily_consumption} {r.unit}/day ·{' '}
                          {r.share_with_network ? 'Shared with verified network' : 'Private matching only'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold uppercase">
                        <span
                          className={
                            r.urgency === 'critical'
                              ? 'text-red-600'
                              : r.urgency === 'high'
                              ? 'text-amber-600'
                              : 'text-slate-700'
                          }
                        >
                          {r.urgency}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {r.fulfilled_quantity} / {r.required_quantity} {r.unit}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {r.min_remaining_shelf_life_days}d
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {r.required_deadline.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-800">{r.status}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          {!isClosed && (
                            <>
                              <button
                                type="button"
                                onClick={() => navigate(portalPath(`/exchange?requestId=${r.id}`))}
                                className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-100 whitespace-nowrap"
                              >
                                <span>Find Match</span>
                                <ArrowRight className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => navigate(portalPath(`/procurement?requestId=${r.id}`))}
                                className="rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                Compare
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditing(r);
                                  setForm({
                                    resourceId: String(r.resource_id),
                                    requiredQuantity: String(r.required_quantity),
                                    urgency: r.urgency,
                                    requiredDeadline: r.required_deadline.slice(0, 16),
                                    minRemainingShelfLifeDays: String(r.min_remaining_shelf_life_days),
                                    expectedDailyConsumption: String(r.expected_daily_consumption),
                                    additionalInstructions: r.additional_instructions,
                                    shareWithNetwork: r.share_with_network === 1,
                                  });
                                  setShowModal(true);
                                }}
                                className="text-xs font-medium text-slate-600 hover:text-slate-900"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => setCancelTarget(r)}
                                className="text-red-600 hover:text-red-700"
                                title="Cancel Request"
                              >
                                <XCircle className="h-4 w-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">
              {editing ? `Edit Request #${editing.id}` : 'Create Resource Request'}
            </h2>
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700">Medical Resource</label>
                  <select
                    value={form.resourceId}
                    onChange={(e) => setForm({ ...form, resourceId: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  >
                    {catalog.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.unit}) · {c.storage_type}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Required Quantity</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.requiredQuantity}
                    onChange={(e) => setForm({ ...form, requiredQuantity: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Urgency Level</label>
                  <select
                    value={form.urgency}
                    onChange={(e) => setForm({ ...form, urgency: e.target.value as typeof form.urgency })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Required Delivery Deadline</label>
                  <input
                    type="datetime-local"
                    required
                    value={form.requiredDeadline}
                    onChange={(e) => setForm({ ...form, requiredDeadline: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Min Remaining Shelf Life (Days)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.minRemainingShelfLifeDays}
                    onChange={(e) => setForm({ ...form, minRemainingShelfLifeDays: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Declared Expected Daily Consumption (used for Consumption-Before-Expiry validation)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  required
                  value={form.expectedDailyConsumption}
                  onChange={(e) => setForm({ ...form, expectedDailyConsumption: e.target.value })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Handling &amp; Clinical Instructions</label>
                <textarea
                  rows={2}
                  value={form.additionalInstructions}
                  onChange={(e) => setForm({ ...form, additionalInstructions: e.target.value })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={form.shareWithNetwork}
                  onChange={(e) => setForm({ ...form, shareWithNetwork: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-teal-700"
                />
                <span>Display request summary on Digital Twin Network (if organization sharing allows)</span>
              </label>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
                >
                  {editing ? 'Save Changes' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Cancel Resource Request"
        description={`Cancel request #${cancelTarget?.id} for ${cancelTarget?.resource_name}?`}
        confirmLabel="Cancel Request"
        variant="warning"
        onConfirm={handleCancelRequest}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
}
