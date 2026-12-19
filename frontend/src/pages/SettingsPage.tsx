import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, LogOut, Shield, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';

interface SettingsPayload {
  organization: {
    id: number;
    name: string;
    org_type: string;
    registration_identifier: string;
    city: string;
    state: string;
    address: string;
    contact_person: string;
    contact_phone: string;
    contact_email: string;
    verification_status: string;
    sharing_level: 'private' | 'matching_only' | 'network_shared';
    share_surplus_publicly: number;
    share_requests_publicly: number;
    notification_prefs_json: string;
  };
  consent: {
    consented: number;
    consented_at: string | null;
    withdrawn_at: string | null;
  };
  historyRecordCount: number;
}

interface AuditLogEntry {
  id: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  details_json: string;
  actor_name: string | null;
  created_at: string;
}

export function SettingsPage() {
  const { logout, exitDemo, isDemo, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [profileForm, setProfileForm] = useState({
    contactPerson: '',
    contactPhone: '',
    address: '',
    city: '',
    state: '',
  });

  const [privacyForm, setPrivacyForm] = useState({
    sharingLevel: 'matching_only' as 'private' | 'matching_only' | 'network_shared',
    shareSurplusPublicly: true,
    shareRequestsPublicly: true,
    notifShortages: true,
    notifExpiry: true,
    notifTransfers: true,
    notifColdChain: true,
  });

  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' });
  const [confirmPurgeHistory, setConfirmPurgeHistory] = useState(false);

  const loadSettings = async () => {
    try {
      const [sRes, aRes] = await Promise.all([
        apiRequest<SettingsPayload>('/api/settings'),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/audit-logs'),
      ]);
      setSettings(sRes);
      setAuditLogs(aRes.logs);
      const o = sRes.organization;
      setProfileForm({
        contactPerson: o.contact_person,
        contactPhone: o.contact_phone,
        address: o.address,
        city: o.city,
        state: o.state,
      });
      let nPrefs = { shortages: true, expiry: true, transfers: true, cold_chain: true };
      try {
        nPrefs = JSON.parse(o.notification_prefs_json);
      } catch {
        // default
      }
      setPrivacyForm({
        sharingLevel: o.sharing_level,
        shareSurplusPublicly: o.share_surplus_publicly === 1,
        shareRequestsPublicly: o.share_requests_publicly === 1,
        notifShortages: nPrefs.shortages !== false,
        notifExpiry: nPrefs.expiry !== false,
        notifTransfers: nPrefs.transfers !== false,
        notifColdChain: nPrefs.cold_chain !== false,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/settings/profile', {
        method: 'PUT',
        body: JSON.stringify(profileForm),
      });
      setFeedback({ type: 'success', text: 'Organization profile updated.' });
      await refreshSession();
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const savePrivacy = async () => {
    setFeedback(null);
    try {
      await apiRequest('/api/settings/privacy', {
        method: 'PUT',
        body: JSON.stringify({
          sharingLevel: privacyForm.sharingLevel,
          shareSurplusPublicly: privacyForm.shareSurplusPublicly,
          shareRequestsPublicly: privacyForm.shareRequestsPublicly,
          notificationPrefs: {
            shortages: privacyForm.notifShortages,
            expiry: privacyForm.notifExpiry,
            transfers: privacyForm.notifTransfers,
            cold_chain: privacyForm.notifColdChain,
          },
        }),
      });
      setFeedback({ type: 'success', text: 'Selective data-sharing and notification preferences saved.' });
      await refreshSession();
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/settings/password', {
        method: 'POST',
        body: JSON.stringify(pwForm),
      });
      setPwForm({ currentPassword: '', newPassword: '' });
      setFeedback({ type: 'success', text: 'Password updated securely.' });
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const toggleConsent = async (consented: boolean) => {
    try {
      await apiRequest('/api/forecasting/consent', {
        method: 'POST',
        body: JSON.stringify({ consented }),
      });
      setFeedback({
        type: 'success',
        text: consented ? 'Forecasting consent enabled.' : 'Forecasting consent withdrawn.',
      });
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  const purgeHistory = async () => {
    try {
      await apiRequest('/api/settings/historical-data', { method: 'DELETE' });
      setConfirmPurgeHistory(false);
      setFeedback({ type: 'success', text: 'Hospital historical consumption logs purged.' });
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    }
  };

  if (!settings) {
    return <div className="p-6 text-sm text-slate-500">Loading settings...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Settings &amp; Data Privacy</h1>
          <p className="mt-1 text-xs text-slate-500">
            Configure your 3-level selective sharing boundaries, forecasting consent, security credentials, and inspect immutable hospital audit logs.
          </p>
        </div>
        <button
          type="button"
          onClick={async () => {
            if (isDemo) {
              await exitDemo();
              navigate('/demo');
            } else {
              await logout();
              navigate('/');
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <LogOut className="h-4 w-4" />
          <span>{isDemo ? 'Exit Demo' : 'Sign Out'}</span>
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* 3-Tier Selective Data Sharing */}
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 lg:col-span-6">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-teal-700" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              3-Tier Information Visibility &amp; Privacy
            </h2>
          </div>

          <div className="space-y-2.5 text-xs">
            {(
              [
                {
                  id: 'private',
                  title: 'Level 1 · Private Hospital Information Only',
                  desc: 'All inventory, requests, and surplus remain completely hidden from matching and the Digital Twin map.',
                },
                {
                  id: 'matching_only',
                  title: 'Level 2 · Authorized Internal Matching-Engine Information',
                  desc: 'Matching engine can evaluate explicitly declared surplus without broadcasting full inventory.',
                },
                {
                  id: 'network_shared',
                  title: 'Level 3 · Explicitly Permitted Network Sharing',
                  desc: 'Declared surplus quantities and shared requests appear to verified peers on the Digital Twin and Resource Exchange.',
                },
              ] as const
            ).map((opt) => (
              <label
                key={opt.id}
                className={`block cursor-pointer rounded-md border p-3 ${
                  privacyForm.sharingLevel === opt.id
                    ? 'border-teal-700 bg-teal-50/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <input
                    type="radio"
                    name="sharingLevel"
                    checked={privacyForm.sharingLevel === opt.id}
                    onChange={() => setPrivacyForm({ ...privacyForm, sharingLevel: opt.id })}
                  />
                  <span>{opt.title}</span>
                </div>
                <p className="mt-1 pl-5 text-slate-600">{opt.desc}</p>
              </label>
            ))}
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3 text-xs text-slate-700">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={privacyForm.shareSurplusPublicly}
                onChange={(e) => setPrivacyForm({ ...privacyForm, shareSurplusPublicly: e.target.checked })}
              />
              <span>Allow declared transferable surplus to appear in Resource Exchange</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={privacyForm.shareRequestsPublicly}
                onChange={(e) => setPrivacyForm({ ...privacyForm, shareRequestsPublicly: e.target.checked })}
              />
              <span>Allow open requests (when marked shared) on Digital Twin Network</span>
            </label>
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3 text-xs text-slate-700">
            <div className="font-semibold text-slate-900">Notification Preferences</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={privacyForm.notifShortages}
                  onChange={(e) => setPrivacyForm({ ...privacyForm, notifShortages: e.target.checked })}
                />
                <span>Shortage Alerts</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={privacyForm.notifExpiry}
                  onChange={(e) => setPrivacyForm({ ...privacyForm, notifExpiry: e.target.checked })}
                />
                <span>Expiry Alerts</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={privacyForm.notifTransfers}
                  onChange={(e) => setPrivacyForm({ ...privacyForm, notifTransfers: e.target.checked })}
                />
                <span>Transfer Approvals</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={privacyForm.notifColdChain}
                  onChange={(e) => setPrivacyForm({ ...privacyForm, notifColdChain: e.target.checked })}
                />
                <span>Cold-Chain Alerts</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={savePrivacy}
            className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
          >
            Save Privacy &amp; Notification Settings
          </button>
        </div>

        {/* Hospital Profile + Forecasting Consent + Password */}
        <div className="space-y-6 lg:col-span-6">
          <form onSubmit={saveProfile} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Organization Profile ({settings.organization.registration_identifier})
            </h2>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <label className="block font-medium text-slate-700">Contact Person</label>
                <input
                  type="text"
                  value={profileForm.contactPerson}
                  onChange={(e) => setProfileForm({ ...profileForm, contactPerson: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Contact Phone</label>
                <input
                  type="text"
                  value={profileForm.contactPhone}
                  onChange={(e) => setProfileForm({ ...profileForm, contactPhone: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700">Address</label>
                <input
                  type="text"
                  value={profileForm.address}
                  onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              Update Facility Profile
            </button>
          </form>

          {/* Forecasting Consent & Historical Data Management */}
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Forecasting Consent &amp; Historical Data
            </h2>
            <div className="text-xs text-slate-600">
              Current consent status:{' '}
              <strong className={settings.consent.consented ? 'text-emerald-700' : 'text-amber-700'}>
                {settings.consent.consented ? 'Consented' : 'Withdrawn / Disabled'}
              </strong>{' '}
              · Stored hospital usage records:{' '}
              <strong className="font-mono">{settings.historyRecordCount}</strong>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => toggleConsent(!settings.consent.consented)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                {settings.consent.consented ? 'Withdraw Consent' : 'Grant Consent'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmPurgeHistory(true)}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Purge Historical Usage Data</span>
              </button>
            </div>
          </div>

          {/* Password Change */}
          <form onSubmit={changePassword} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-slate-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">Account Security</h2>
            </div>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <label className="block font-medium text-slate-700">Current Password</label>
                <input
                  type="password"
                  required
                  value={pwForm.currentPassword}
                  onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">New Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={pwForm.newPassword}
                  onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Update Password
            </button>
          </form>
        </div>
      </div>

      {/* Immutable Hospital Audit Logs */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Hospital Activity &amp; Audit Logs (Read-Only)
          </h2>
        </div>
        <div className="max-h-80 overflow-x-auto overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Entity</th>
                <th className="px-4 py-2.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-2 font-mono text-slate-500 whitespace-nowrap">{log.created_at}</td>
                  <td className="px-4 py-2 font-semibold text-slate-800">{log.action}</td>
                  <td className="px-4 py-2 text-slate-600">{log.actor_name || 'System'}</td>
                  <td className="px-4 py-2 font-mono text-slate-600">
                    {log.entity_type} {log.entity_id ? `#${log.entity_id}` : ''}
                  </td>
                  <td className="px-4 py-2 font-mono text-slate-500">{log.details_json}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={confirmPurgeHistory}
        title="Purge Historical Consumption Data"
        description="Delete all stored historical consumption records and generated forecasts for your hospital? This action cannot be undone."
        confirmLabel="Purge Data"
        variant="danger"
        onConfirm={purgeHistory}
        onCancel={() => setConfirmPurgeHistory(false)}
      />
    </div>
  );
}
