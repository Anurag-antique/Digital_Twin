import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, Eye, FileSpreadsheet, History, Plus, RefreshCw, Search, Share2, Trash2, Edit3 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';

interface CatalogResource {
  id: number;
  name: string;
  category: string;
  unit: string;
  is_blood_product: number;
  storage_type: string;
  default_unit_cost: number;
}

interface InventoryBatch {
  id: number;
  resource_id: number;
  resource_name: string;
  category: string;
  unit: string;
  is_blood_product: number;
  blood_group: string | null;
  component: string | null;
  batch_number: string;
  total_quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  safety_stock: number;
  transferable_quantity: number;
  declared_surplus_qty: number;
  surplus_active: number;
  manufacturing_date: string;
  expiry_date: string;
  storage_requirement: string;
  unit_cost: number;
  is_outdated: number;
  last_updated_at: string;
}

interface HistoryEntry {
  id: number;
  action_type: string;
  delta_total: number;
  delta_reserved: number;
  delta_transferable: number;
  note: string;
  actor_name: string | null;
  created_at: string;
}

interface SurplusListing {
  id: number;
  batch_id: number;
  resource_id: number;
  resource_name: string;
  category: string;
  unit: string;
  batch_number: string;
  total_quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  safety_stock: number;
  declared_quantity: number;
  min_remaining_shelf_life_days: number;
  note: string;
  is_active: number;
  withdrawn_at: string | null;
  expiry_date: string;
  storage_requirement: string;
  declared_at: string;
  updated_at: string;
  maxSafeQty: number;
  statusLabel: 'Active' | 'Withdrawn' | 'Depleted';
  canRelist: boolean;
  pendingTransferCount: number;
  pendingTransferQty: number;
  approvedTransferCount: number;
  approvedTransferQty: number;
  reservedTransferCount: number;
  reservedTransferQty: number;
  dispatchedOrCompletedCount: number;
  dispatchedOrCompletedQty: number;
}

export function InventoryPage() {
  const { lastTwinEvent } = useAuth();
  const [activeTab, setActiveTab] = useState<'inventory' | 'surplus'>('inventory');
  const [batches, setBatches] = useState<InventoryBatch[]>([]);
  const [surplusListings, setSurplusListings] = useState<SurplusListing[]>([]);
  const [catalog, setCatalog] = useState<CatalogResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters, sorting, pagination
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'blood_product' | 'medicine'>('all');
  const [sortBy, setSortBy] = useState<'expiry_asc' | 'qty_desc' | 'name_asc'>('expiry_asc');
  const [page, setPage] = useState(1);
  const pageSize = 8;

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingBatch, setEditingBatch] = useState<InventoryBatch | null>(null);
  const [surplusBatch, setSurplusBatch] = useState<InventoryBatch | null>(null);
  const [historyBatch, setHistoryBatch] = useState<InventoryBatch | null>(null);
  const [historyLogs, setHistoryLogs] = useState<HistoryEntry[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<InventoryBatch | null>(null);

  // Surplus Listings management modals
  const [editingListing, setEditingListing] = useState<SurplusListing | null>(null);
  const [listingModalMode, setListingModalMode] = useState<'edit' | 'relist'>('edit');
  const [listingForm, setListingForm] = useState({
    declaredQuantity: '0',
    minRemainingShelfLifeDays: '5',
    note: '',
  });
  const [listingPendingConfirm, setListingPendingConfirm] = useState<{
    affectedPendingCount: number;
    affectedPendingQty: number;
    message: string;
  } | null>(null);
  const [listingBusy, setListingBusy] = useState(false);
  const [withdrawTarget, setWithdrawTarget] = useState<SurplusListing | null>(null);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [detailsListing, setDetailsListing] = useState<SurplusListing | null>(null);

  // Bulk Upload state
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<Array<Record<string, unknown>>>([]);
  const [bulkResult, setBulkResult] = useState<{ insertedCount: number; errors: Array<{ row: number; error: string }> } | null>(null);

  // Add / Edit form
  const [form, setForm] = useState({
    resourceId: '',
    batchNumber: '',
    totalQuantity: '50',
    safetyStock: '15',
    manufacturingDate: new Date().toISOString().slice(0, 10),
    expiryDate: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
    unitCost: '',
  });

  // Surplus declaration form
  const [surplusForm, setSurplusForm] = useState({
    declaredQuantity: '0',
    minRemainingShelfLifeDays: '5',
    note: '',
  });

  const loadData = async () => {
    try {
      const [invRes, catRes, surplusRes] = await Promise.all([
        apiRequest<{ batches: InventoryBatch[] }>('/api/inventory'),
        apiRequest<{ resources: CatalogResource[] }>('/api/catalog'),
        apiRequest<{ listings: SurplusListing[] }>('/api/inventory/surplus-listings'),
      ]);
      setBatches(invRes.batches);
      setCatalog(catRes.resources);
      setSurplusListings(surplusRes.listings);
      if (!form.resourceId && catRes.resources.length > 0) {
        setForm((prev) => ({ ...prev, resourceId: String(catRes.resources[0].id) }));
      }
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [lastTwinEvent]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = batches.filter((b) => {
      if (categoryFilter !== 'all' && b.category !== categoryFilter) return false;
      if (q && !b.resource_name.toLowerCase().includes(q) && !b.batch_number.toLowerCase().includes(q)) return false;
      return true;
    });
    list.sort((a, b) => {
      if (sortBy === 'qty_desc') return b.available_quantity - a.available_quantity;
      if (sortBy === 'name_asc') return a.resource_name.localeCompare(b.resource_name);
      return new Date(a.expiry_date).getTime() - new Date(b.expiry_date).getTime();
    });
    return list;
  }, [batches, search, categoryFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = filtered.slice((page - 1) * pageSize, page * pageSize);

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: Number(form.resourceId),
          batchNumber: form.batchNumber,
          totalQuantity: Number(form.totalQuantity),
          safetyStock: Number(form.safetyStock),
          manufacturingDate: form.manufacturingDate,
          expiryDate: form.expiryDate,
          unitCost: form.unitCost ? Number(form.unitCost) : undefined,
        }),
      });
      setShowAddModal(false);
      setForm((p) => ({ ...p, batchNumber: '' }));
      setFeedback({ type: 'success', text: 'Batch added to hospital inventory. Surplus remains undeclared until explicitly set.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const handleUpdateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBatch) return;
    setFeedback(null);
    try {
      await apiRequest(`/api/inventory/${editingBatch.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          totalQuantity: Number(form.totalQuantity),
          safetyStock: Number(form.safetyStock),
          expiryDate: form.expiryDate,
        }),
      });
      setEditingBatch(null);
      setFeedback({ type: 'success', text: `Batch ${editingBatch.batch_number} updated and timestamp refreshed.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const handleDeclareSurplus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!surplusBatch) return;
    setFeedback(null);
    try {
      await apiRequest(`/api/inventory/${surplusBatch.id}/surplus`, {
        method: 'POST',
        body: JSON.stringify({
          declaredQuantity: Number(surplusForm.declaredQuantity),
          minRemainingShelfLifeDays: Number(surplusForm.minRemainingShelfLifeDays),
          note: surplusForm.note,
        }),
      });
      setSurplusBatch(null);
      setFeedback({ type: 'success', text: `Explicit surplus declaration saved for ${surplusBatch.batch_number}.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const openListingModal = (listing: SurplusListing, mode: 'edit' | 'relist') => {
    setListingModalMode(mode);
    setEditingListing(listing);
    setListingPendingConfirm(null);
    setListingForm({
      declaredQuantity:
        mode === 'relist'
          ? String(Math.max(1, Math.min(listing.maxSafeQty, listing.declared_quantity || listing.maxSafeQty)))
          : String(listing.declared_quantity),
      minRemainingShelfLifeDays: String(listing.min_remaining_shelf_life_days || 5),
      note: listing.note || '',
    });
  };

  const handleSaveListing = async (e: React.FormEvent, confirmPending = false) => {
    e.preventDefault();
    if (!editingListing || listingBusy) return;
    setFeedback(null);
    setListingBusy(true);
    try {
      const endpoint =
        listingModalMode === 'relist'
          ? `/api/inventory/surplus-listings/${editingListing.id}/relist`
          : `/api/inventory/surplus-listings/${editingListing.id}`;
      await apiRequest(endpoint, {
        method: listingModalMode === 'relist' ? 'POST' : 'PUT',
        body: JSON.stringify({
          declaredQuantity: Number(listingForm.declaredQuantity),
          minRemainingShelfLifeDays: Number(listingForm.minRemainingShelfLifeDays),
          note: listingForm.note,
          confirmAffectingPending: confirmPending,
        }),
      });
      setEditingListing(null);
      setListingPendingConfirm(null);
      setFeedback({
        type: 'success',
        text:
          listingModalMode === 'relist'
            ? `Surplus listing for ${editingListing.batch_number} re-listed.`
            : `Surplus listing for ${editingListing.batch_number} updated.`,
      });
      await loadData();
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes('pending transfer request')) {
        setListingPendingConfirm({
          affectedPendingCount: editingListing.pendingTransferCount,
          affectedPendingQty: editingListing.pendingTransferQty,
          message: msg,
        });
      } else {
        setFeedback({ type: 'error', text: msg });
      }
    } finally {
      setListingBusy(false);
    }
  };

  const handleConfirmWithdraw = async () => {
    if (!withdrawTarget || withdrawBusy) return;
    setFeedback(null);
    setWithdrawBusy(true);
    try {
      await apiRequest(`/api/inventory/surplus-listings/${withdrawTarget.id}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({ confirmAffectingPending: true }),
      });
      setFeedback({
        type: 'success',
        text: `Surplus listing for ${withdrawTarget.batch_number} withdrawn. Inventory batch and history were preserved.`,
      });
      setWithdrawTarget(null);
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
      setWithdrawTarget(null);
    } finally {
      setWithdrawBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/inventory/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setFeedback({ type: 'success', text: `Batch ${deleteTarget.batch_number} deleted.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
      setDeleteTarget(null);
    }
  };

  const openHistory = async (batch: InventoryBatch) => {
    setHistoryBatch(batch);
    try {
      const res = await apiRequest<{ history: HistoryEntry[] }>(`/api/inventory/${batch.id}/history`);
      setHistoryLogs(res.history);
    } catch {
      setHistoryLogs([]);
    }
  };

  const handleFileParse = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBulkResult(null);
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
    setBulkPreview(rows);
  };

  const handleBulkSubmit = async () => {
    if (bulkPreview.length === 0) return;
    try {
      const res = await apiRequest<{ insertedCount: number; errors: Array<{ row: number; error: string }> }>(
        '/api/inventory/bulk-upload',
        {
          method: 'POST',
          body: JSON.stringify({ rows: bulkPreview }),
        }
      );
      setBulkResult(res);
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const downloadSampleCsv = () => {
    const csv = [
      'resource_name,batch_number,total_quantity,safety_stock,manufacturing_date,expiry_date',
      `Meropenem 1g IV Vial,MERO-CSV-${Math.floor(Math.random() * 900 + 100)},120,30,${new Date().toISOString().slice(0, 10)},${new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10)}`,
      `Insulin Glargine 100 IU/mL,INS-CSV-${Math.floor(Math.random() * 900 + 100)},80,25,${new Date().toISOString().slice(0, 10)},${new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10)}`,
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample_inventory_upload.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Inventory Management</h1>
          <p className="mt-1 text-xs text-slate-500">
            Batch-level clinical inventory with safety-stock enforcement, expiry alerts, and explicit transferable surplus declarations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setBulkPreview([]);
              setBulkResult(null);
              setShowBulkModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>CSV / Excel Upload</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setForm({
                resourceId: catalog[0] ? String(catalog[0].id) : '',
                batchNumber: '',
                totalQuantity: '50',
                safetyStock: '15',
                manufacturingDate: new Date().toISOString().slice(0, 10),
                expiryDate: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
                unitCost: '',
              });
              setShowAddModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Add Batch</span>
          </button>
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

      {/* Simple Two-Tab Switcher */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
            activeTab === 'inventory'
              ? 'border-teal-700 text-teal-800'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          All Inventory
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('surplus')}
          className={`inline-flex items-center gap-2 border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
            activeTab === 'surplus'
              ? 'border-teal-700 text-teal-800'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <span>My Surplus Listings</span>
          {surplusListings.length > 0 && (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
              {surplusListings.length}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'inventory' ? (
        <>
          {/* Search & Filter Toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-3 md:flex-row md:items-center md:justify-between">
        <div className="relative w-full md:min-w-[220px] md:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Filter by resource name or batch number..."
            className="w-full rounded-md border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-teal-600 focus:outline-none md:py-1.5"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md bg-slate-100 p-1">
            {(['all', 'blood_product', 'medicine'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setCategoryFilter(cat);
                  setPage(1);
                }}
                className={`rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap md:py-1 ${
                  categoryFilter === cat ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat === 'all' ? 'All Items' : cat === 'blood_product' ? 'Blood Products' : 'Medicines'}
              </button>
            ))}
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-teal-600 focus:outline-none sm:w-auto md:py-1.5"
          >
            <option value="expiry_asc">Sort: Earliest Expiry</option>
            <option value="qty_desc">Sort: Highest Available</option>
            <option value="name_asc">Sort: Resource Name</option>
          </select>
        </div>
      </div>

      {/* Inventory Data Grid */}
      <div className="rounded-lg border border-slate-200 bg-white">
        {/* Mobile Card View (<768px) */}
        <div className="divide-y divide-slate-100 md:hidden">
          {loading ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">Loading inventory batches...</div>
          ) : paginated.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">No matching inventory batches found.</div>
          ) : (
            paginated.map((b) => {
              const daysLeft = Math.ceil((new Date(b.expiry_date).getTime() - Date.now()) / 86400000);
              const belowSafety = b.available_quantity < b.safety_stock;
              return (
                <div key={`m-${b.id}`} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">{b.resource_name}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        <span className="font-mono">{b.batch_number}</span> ·{' '}
                        {b.is_blood_product ? `${b.blood_group} ${b.component}` : 'Medicine'} · {b.storage_requirement}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                        daysLeft <= 3
                          ? 'bg-red-50 text-red-700'
                          : daysLeft <= 7
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {daysLeft}d left
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-md bg-slate-50 p-2.5 text-xs">
                    <div>
                      <span className="text-slate-500">Available: </span>
                      <span className={`font-mono font-semibold ${belowSafety ? 'text-red-600' : 'text-slate-900'}`}>
                        {b.available_quantity} {b.unit}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Total / Res: </span>
                      <span className="font-mono text-slate-700">
                        {b.total_quantity} / {b.reserved_quantity}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Safety: </span>
                      <span className="font-mono text-slate-700">{b.safety_stock}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Surplus: </span>
                      <span className={`font-mono font-semibold ${b.transferable_quantity > 0 ? 'text-teal-700' : 'text-slate-400'}`}>
                        {b.transferable_quantity}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="font-mono text-[11px] text-slate-500">Exp {b.expiry_date}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSurplusBatch(b);
                          setSurplusForm({
                            declaredQuantity: String(b.transferable_quantity),
                            minRemainingShelfLifeDays: '5',
                            note: '',
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-teal-700 hover:bg-teal-50"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        <span>Surplus</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBatch(b);
                          setForm({
                            resourceId: String(b.resource_id),
                            batchNumber: b.batch_number,
                            totalQuantity: String(b.total_quantity),
                            safetyStock: String(b.safety_stock),
                            manufacturingDate: b.manufacturing_date,
                            expiryDate: b.expiry_date,
                            unitCost: String(b.unit_cost),
                          });
                        }}
                        aria-label="Edit Batch"
                        className="rounded border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openHistory(b)}
                        aria-label="Modification History"
                        className="rounded border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                      >
                        <History className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(b)}
                        aria-label="Delete Batch"
                        className="rounded border border-red-200 p-1.5 text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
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
                <th className="px-4 py-3">Resource &amp; Storage</th>
                <th className="px-4 py-3">Batch #</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Reserved</th>
                <th className="px-4 py-3 text-right">Available</th>
                <th className="px-4 py-3 text-right">Safety Stock</th>
                <th className="px-4 py-3 text-right">Declared Surplus</th>
                <th className="px-4 py-3">Expiry &amp; Freshness</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading inventory batches...
                  </td>
                </tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">
                    No matching inventory batches found.
                  </td>
                </tr>
              ) : (
                paginated.map((b) => {
                  const daysLeft = Math.ceil((new Date(b.expiry_date).getTime() - Date.now()) / 86400000);
                  const belowSafety = b.available_quantity < b.safety_stock;
                  return (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{b.resource_name}</div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {b.is_blood_product ? `${b.blood_group} ${b.component}` : 'Medicine'} · {b.storage_requirement}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">{b.batch_number}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{b.total_quantity}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">{b.reserved_quantity}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                          belowSafety ? 'text-red-600' : 'text-slate-900'
                        }`}
                      >
                        {b.available_quantity} {b.unit}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">{b.safety_stock}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {b.transferable_quantity > 0 ? (
                          <span className="font-semibold text-teal-700">{b.transferable_quantity}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div
                          className={`font-mono ${
                            daysLeft <= 3 ? 'font-semibold text-red-600' : daysLeft <= 7 ? 'font-semibold text-amber-600' : 'text-slate-700'
                          }`}
                        >
                          {b.expiry_date} ({daysLeft}d)
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {b.is_outdated === 1 ? (
                            <span className="font-medium text-amber-700">Outdated (&gt;72h)</span>
                          ) : (
                            <span>Updated {b.last_updated_at.slice(0, 10)}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setSurplusBatch(b);
                              setSurplusForm({
                                declaredQuantity: String(b.transferable_quantity),
                                minRemainingShelfLifeDays: '5',
                                note: '',
                              });
                            }}
                            title="Declare Transferable Surplus"
                            className="rounded border border-slate-200 px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50 whitespace-nowrap"
                          >
                            <Share2 className="inline h-3.5 w-3.5 mr-1" />
                            Surplus
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBatch(b);
                              setForm({
                                resourceId: String(b.resource_id),
                                batchNumber: b.batch_number,
                                totalQuantity: String(b.total_quantity),
                                safetyStock: String(b.safety_stock),
                                manufacturingDate: b.manufacturing_date,
                                expiryDate: b.expiry_date,
                                unitCost: String(b.unit_cost),
                              });
                            }}
                            title="Edit Batch"
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openHistory(b)}
                            title="Modification History"
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(b)}
                            title="Delete Batch"
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-500">
          <span>
            Showing {paginated.length} of {filtered.length} batches
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
            >
              Previous
            </button>
            <span className="font-mono">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
        </>
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white">
          {/* Mobile Surplus Listings (<768px) */}
          <div className="divide-y divide-slate-100 md:hidden">
            {surplusListings.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-slate-500">
                No surplus listings declared yet. Use the Surplus button on any batch under All Inventory to declare transferable surplus.
              </div>
            ) : (
              surplusListings.map((item) => (
                <div key={`ms-${item.id}`} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{item.resource_name}</div>
                      <div className="mt-0.5 font-mono text-xs text-slate-500">
                        {item.batch_number} · Exp {item.expiry_date}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 text-xs font-medium ${
                        item.statusLabel === 'Active'
                          ? 'bg-emerald-50 text-emerald-700'
                          : item.statusLabel === 'Withdrawn'
                          ? 'bg-slate-100 text-slate-600'
                          : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {item.statusLabel}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-4 rounded bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="text-slate-500">Declared: </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {item.declared_quantity} {item.unit}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Available: </span>
                      <span className="font-mono text-slate-700">
                        {item.available_quantity} {item.unit}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setDetailsListing(item)}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>View</span>
                    </button>
                    {item.is_active === 1 && (
                      <button
                        type="button"
                        onClick={() => openListingModal(item, 'edit')}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                    )}
                    {item.is_active === 1 && item.declared_quantity > 0 && (
                      <button
                        type="button"
                        onClick={() => setWithdrawTarget(item)}
                        className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        Withdraw
                      </button>
                    )}
                    {item.canRelist && (
                      <button
                        type="button"
                        onClick={() => openListingModal(item, 'relist')}
                        className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Re-list</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop Surplus Table (>=768px) */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Resource</th>
                  <th className="px-4 py-3">Batch ID</th>
                  <th className="px-4 py-3 text-right">Declared Qty</th>
                  <th className="px-4 py-3 text-right">Available Qty</th>
                  <th className="px-4 py-3">Expiry Date</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {surplusListings.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                      No surplus listings declared yet. Use the Share icon on any batch under All Inventory to declare transferable surplus.
                    </td>
                  </tr>
                ) : (
                  surplusListings.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">{item.resource_name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{item.batch_number}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                        {item.declared_quantity} {item.unit}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                        {item.available_quantity} {item.unit}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{item.expiry_date}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                            item.statusLabel === 'Active'
                              ? 'bg-emerald-50 text-emerald-700'
                              : item.statusLabel === 'Withdrawn'
                              ? 'bg-slate-100 text-slate-600'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {item.statusLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailsListing(item)}
                            title="View Details"
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </button>
                          {item.is_active === 1 && (
                            <button
                              type="button"
                              onClick={() => openListingModal(item, 'edit')}
                              title="Edit Surplus"
                              className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                          )}
                          {item.is_active === 1 && item.declared_quantity > 0 && (
                            <button
                              type="button"
                              onClick={() => setWithdrawTarget(item)}
                              title="Withdraw Surplus"
                              className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                            >
                              Withdraw
                            </button>
                          )}
                          {item.canRelist && (
                            <button
                              type="button"
                              onClick={() => openListingModal(item, 'relist')}
                              title="Re-list Surplus"
                              className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2 py-1 text-xs font-medium text-teal-800 hover:bg-teal-100"
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>Re-list</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add / Edit Batch Modal */}
      {(showAddModal || editingBatch) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">
              {editingBatch ? `Edit Batch ${editingBatch.batch_number}` : 'Add New Inventory Batch'}
            </h2>
            <form onSubmit={editingBatch ? handleUpdateBatch : handleCreateBatch} className="mt-4 space-y-4">
              {!editingBatch && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Medical Resource</label>
                    <select
                      value={form.resourceId}
                      onChange={(e) => setForm({ ...form, resourceId: e.target.value })}
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    >
                      {catalog.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Batch Number</label>
                    <input
                      type="text"
                      required
                      value={form.batchNumber}
                      onChange={(e) => setForm({ ...form, batchNumber: e.target.value })}
                      placeholder="e.g., MERO-2026-B1"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Total Quantity</label>
                  <input
                    type="number"
                    min={editingBatch ? editingBatch.reserved_quantity : 0}
                    required
                    value={form.totalQuantity}
                    onChange={(e) => setForm({ ...form, totalQuantity: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Minimum Safety Stock</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={form.safetyStock}
                    onChange={(e) => setForm({ ...form, safetyStock: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {!editingBatch && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Manufacturing Date</label>
                    <input
                      type="date"
                      required
                      value={form.manufacturingDate}
                      onChange={(e) => setForm({ ...form, manufacturingDate: e.target.value })}
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                )}
                <div className={editingBatch ? 'sm:col-span-2' : ''}>
                  <label className="block text-xs font-medium text-slate-700">Expiry Date</label>
                  <input
                    type="date"
                    required
                    value={form.expiryDate}
                    onChange={(e) => setForm({ ...form, expiryDate: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddModal(false);
                    setEditingBatch(null);
                  }}
                  className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
                >
                  {editingBatch ? 'Save Changes' : 'Create Batch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Explicit Surplus Declaration Modal */}
      {surplusBatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Declare Transferable Surplus
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {surplusBatch.resource_name} · Batch {surplusBatch.batch_number}
            </p>
            <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              Available: <strong className="font-mono">{surplusBatch.available_quantity}</strong> · Safety Stock:{' '}
              <strong className="font-mono">{surplusBatch.safety_stock}</strong> · Max Safe Surplus:{' '}
              <strong className="font-mono text-teal-700">
                {Math.max(0, surplusBatch.available_quantity - surplusBatch.safety_stock)}
              </strong>{' '}
              {surplusBatch.unit}
            </div>
            <form onSubmit={handleDeclareSurplus} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Explicitly Transferable Quantity (0 withdraws surplus)
                </label>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, surplusBatch.available_quantity - surplusBatch.safety_stock)}
                  required
                  value={surplusForm.declaredQuantity}
                  onChange={(e) => setSurplusForm({ ...surplusForm, declaredQuantity: e.target.value })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Notes</label>
                <input
                  type="text"
                  value={surplusForm.note}
                  onChange={(e) => setSurplusForm({ ...surplusForm, note: e.target.value })}
                  placeholder="Optional handling or expiry note"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setSurplusBatch(null)}
                  className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
                >
                  Save Surplus Declaration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk CSV / Excel Upload Modal */}
      {showBulkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-slate-900">Bulk CSV / Excel Inventory Upload</h2>
              <button
                type="button"
                onClick={downloadSampleCsv}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download Sample CSV</span>
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Upload `.csv`, `.xlsx`, or `.xls` with columns: `resource_name`, `batch_number`, `total_quantity`, `safety_stock`, `manufacturing_date`, `expiry_date`.
            </p>

            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={handleFileParse}
              className="mt-4 block w-full text-xs text-slate-600 file:mr-4 file:rounded-md file:border-0 file:bg-teal-50 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-teal-700 hover:file:bg-teal-100"
            />

            {bulkPreview.length > 0 && (
              <div className="mt-4 max-h-52 overflow-auto rounded border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Resource</th>
                      <th className="px-3 py-2">Batch</th>
                      <th className="px-3 py-2">Total</th>
                      <th className="px-3 py-2">Safety</th>
                      <th className="px-3 py-2">Expiry</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bulkPreview.slice(0, 10).map((row, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-1.5">{String(row.resource_name || row.resourceName || '')}</td>
                        <td className="px-3 py-1.5 font-mono">{String(row.batch_number || row.batchNumber || '')}</td>
                        <td className="px-3 py-1.5 font-mono">{String(row.total_quantity ?? row.totalQuantity ?? '')}</td>
                        <td className="px-3 py-1.5 font-mono">{String(row.safety_stock ?? row.safetyStock ?? 0)}</td>
                        <td className="px-3 py-1.5 font-mono">{String(row.expiry_date || row.expiryDate || '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {bulkResult && (
              <div className="mt-4 rounded border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="font-semibold text-emerald-700">Imported {bulkResult.insertedCount} batch(es).</div>
                {bulkResult.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 text-red-600">
                    {bulkResult.errors.map((e, i) => (
                      <li key={i}>
                        Row {e.row}: {e.error}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Close
              </button>
              <button
                type="button"
                disabled={bulkPreview.length === 0}
                onClick={handleBulkSubmit}
                className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
              >
                Validate &amp; Import ({bulkPreview.length} rows)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modification History Modal */}
      {historyBatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Batch History · {historyBatch.batch_number}
            </h2>
            <p className="text-xs text-slate-500">{historyBatch.resource_name}</p>
            <div className="mt-4 max-h-72 space-y-2 overflow-y-auto">
              {historyLogs.map((h) => (
                <div key={h.id} className="rounded border border-slate-200 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{h.action_type}</span>
                    <span className="font-mono text-slate-500">{h.created_at}</span>
                  </div>
                  <p className="mt-1 text-slate-600">{h.note}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setHistoryBatch(null)}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Inventory Batch"
        description={`Are you sure you want to delete batch ${deleteTarget?.batch_number} (${deleteTarget?.resource_name})? This cannot be undone.`}
        confirmLabel="Delete Batch"
        variant="danger"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Edit / Re-list Surplus Modal */}
      {editingListing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">
              {listingModalMode === 'relist' ? 'Re-list Surplus' : 'Edit Surplus Listing'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {editingListing.resource_name} · Batch <span className="font-mono">{editingListing.batch_number}</span> · Expires{' '}
              <span className="font-mono">{editingListing.expiry_date}</span>
            </p>

            <form onSubmit={(e) => handleSaveListing(e, false)} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Offered Surplus Quantity (max {editingListing.maxSafeQty} {editingListing.unit})
                </label>
                <input
                  type="number"
                  min={listingModalMode === 'relist' ? 1 : editingListing.approvedTransferQty}
                  max={editingListing.maxSafeQty}
                  required
                  value={listingForm.declaredQuantity}
                  onChange={(e) => {
                    setListingForm({ ...listingForm, declaredQuantity: e.target.value });
                    setListingPendingConfirm(null);
                  }}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                {editingListing.approvedTransferQty > 0 && (
                  <p className="mt-1 text-[11px] text-amber-700">
                    Minimum {editingListing.approvedTransferQty} {editingListing.unit} protected for approved transfer(s).
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Minimum Remaining Shelf Life (Days)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={listingForm.minRemainingShelfLifeDays}
                  onChange={(e) => setListingForm({ ...listingForm, minRemainingShelfLifeDays: e.target.value })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Sharing Note</label>
                <input
                  type="text"
                  value={listingForm.note}
                  onChange={(e) => setListingForm({ ...listingForm, note: e.target.value })}
                  placeholder="Optional logistics or clinical note"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {listingPendingConfirm && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-semibold">Pending Transfer Requests Affected</p>
                  <p className="mt-1">{listingPendingConfirm.message}</p>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingListing(null);
                    setListingPendingConfirm(null);
                  }}
                  className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                {listingPendingConfirm ? (
                  <button
                    type="button"
                    disabled={listingBusy}
                    onClick={(e) => handleSaveListing(e, true)}
                    className="rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {listingBusy ? 'Updating...' : 'Confirm & Update'}
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={listingBusy}
                    className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                  >
                    {listingBusy ? 'Saving...' : listingModalMode === 'relist' ? 'Re-list Surplus' : 'Save Changes'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Surplus Details Modal */}
      {detailsListing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="font-display text-lg font-bold text-slate-900">Surplus Listing Details</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {detailsListing.resource_name} · Batch <span className="font-mono">{detailsListing.batch_number}</span>
            </p>

            <dl className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Status</dt>
                <dd className="font-semibold text-slate-900">{detailsListing.statusLabel}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Declared Surplus</dt>
                <dd className="font-mono text-slate-900">
                  {detailsListing.declared_quantity} {detailsListing.unit}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Available / Safety Stock</dt>
                <dd className="font-mono text-slate-900">
                  {detailsListing.available_quantity} / {detailsListing.safety_stock} {detailsListing.unit}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Expiry Date</dt>
                <dd className="font-mono text-slate-900">{detailsListing.expiry_date}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Min Remaining Shelf Life</dt>
                <dd className="font-mono text-slate-900">{detailsListing.min_remaining_shelf_life_days} days</dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Pending Transfers</dt>
                <dd className="font-mono text-slate-900">
                  {detailsListing.pendingTransferCount} ({detailsListing.pendingTransferQty} {detailsListing.unit})
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Approved (Unreserved)</dt>
                <dd className="font-mono text-slate-900">
                  {detailsListing.approvedTransferCount} ({detailsListing.approvedTransferQty} {detailsListing.unit})
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Reserved / Dispatched</dt>
                <dd className="font-mono text-slate-900">
                  {detailsListing.reservedTransferQty + detailsListing.dispatchedOrCompletedQty} {detailsListing.unit}
                </dd>
              </div>
              {detailsListing.note && (
                <div className="pt-1">
                  <dt className="text-slate-500">Note</dt>
                  <dd className="mt-0.5 text-slate-800">{detailsListing.note}</dd>
                </div>
              )}
            </dl>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setDetailsListing(null)}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Withdraw Surplus Confirmation */}
      <ConfirmDialog
        open={Boolean(withdrawTarget)}
        title="Withdraw Surplus Listing"
        description={
          withdrawTarget
            ? withdrawTarget.pendingTransferCount > 0
              ? `Withdrawing ${withdrawTarget.batch_number} (${withdrawTarget.resource_name}) will remove it from Resource Exchange and cancel ${withdrawTarget.pendingTransferCount} pending transfer request(s) (${withdrawTarget.pendingTransferQty} ${withdrawTarget.unit}), notifying affected recipients. Your inventory batch and audit history are preserved.`
              : `Withdrawing ${withdrawTarget.batch_number} (${withdrawTarget.resource_name}) will remove it from Resource Exchange. Your actual inventory batch and audit history remain preserved.`
            : ''
        }
        confirmLabel="Withdraw Surplus"
        variant="warning"
        busy={withdrawBusy}
        onConfirm={handleConfirmWithdraw}
        onCancel={() => setWithdrawTarget(null)}
      />
    </div>
  );
}
