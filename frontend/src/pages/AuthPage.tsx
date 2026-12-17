import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Building2, CheckCircle2, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

interface DemoAccount {
  email: string;
  orgName: string;
  orgType: string;
  city: string;
}

export function AuthPage() {
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'register' ? 'register' : 'login';
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const { login, organization } = useAuth();
  const navigate = useNavigate();

  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [email, setEmail] = useState('ops@metrogeneral.org');
  const [password, setPassword] = useState('DemoHospital#2026');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Registration state
  const [regForm, setRegForm] = useState({
    orgName: '',
    orgType: 'hospital' as 'hospital' | 'blood_bank',
    registrationIdentifier: '',
    city: '',
    state: 'MA',
    address: '',
    latitude: '42.3601',
    longitude: '-71.0589',
    contactPerson: '',
    contactPhone: '',
    fullName: '',
    email: '',
    password: '',
  });
  const [regSuccess, setRegSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (organization) {
      navigate('/dashboard');
    }
  }, [organization, navigate]);

  useEffect(() => {
    apiRequest<{ accounts: DemoAccount[] }>('/api/public/demo-accounts')
      .then((data) => setDemoAccounts(data.accounts))
      .catch(() => {});
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
      navigate('/dashboard');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickDemoLogin = async (demoEmail: string) => {
    setError('');
    setEmail(demoEmail);
    setPassword('DemoHospital#2026');
    setSubmitting(true);
    try {
      await login(demoEmail, 'DemoHospital#2026');
      navigate('/dashboard');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setRegSuccess(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ organizationId: number; verificationStatus: string; message: string }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(regForm),
        }
      );
      setRegSuccess(
        `${res.message} (Organization ID #${res.organizationId} · Status: ${res.verificationStatus}).`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6 flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900">
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Overview</span>
          </Link>
          <span className="font-display text-sm font-semibold text-slate-900">
            Unified Hospital &amp; Blood Bank Portal
          </span>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Main Auth Card */}
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                }}
                className={`flex-1 rounded px-3 py-2 text-sm font-medium transition-colors ${
                  mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Organization Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError('');
                }}
                className={`flex-1 rounded px-3 py-2 text-sm font-medium transition-colors ${
                  mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Register Hospital / Blood Bank
              </button>
            </div>

            {error && (
              <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
                {error}
              </div>
            )}

            {regSuccess && (
              <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Registration Pending Verification</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed">{regSuccess}</p>
              </div>
            )}

            {mode === 'login' ? (
              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700">
                    Authorized Facility Email
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    placeholder="ops@hospital.org"
                  />
                </div>
                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700">
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-md bg-teal-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                >
                  {submitting ? 'Authenticating...' : 'Sign In to Workspace'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister} className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">Organization Name</label>
                  <input
                    type="text"
                    required
                    value={regForm.orgName}
                    onChange={(e) => setRegForm({ ...regForm, orgName: e.target.value })}
                    placeholder="e.g., Beacon Hill Medical Center"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Facility Type</label>
                  <select
                    value={regForm.orgType}
                    onChange={(e) => setRegForm({ ...regForm, orgType: e.target.value as 'hospital' | 'blood_bank' })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  >
                    <option value="hospital">Hospital</option>
                    <option value="blood_bank">Blood Bank</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Registration Identifier</label>
                  <input
                    type="text"
                    required
                    value={regForm.registrationIdentifier}
                    onChange={(e) => setRegForm({ ...regForm, registrationIdentifier: e.target.value })}
                    placeholder="REG-MA-HOSP-9001"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">City</label>
                  <input
                    type="text"
                    required
                    value={regForm.city}
                    onChange={(e) => setRegForm({ ...regForm, city: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">State</label>
                  <input
                    type="text"
                    required
                    value={regForm.state}
                    onChange={(e) => setRegForm({ ...regForm, state: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">Street Address</label>
                  <input
                    type="text"
                    required
                    value={regForm.address}
                    onChange={(e) => setRegForm({ ...regForm, address: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={regForm.latitude}
                    onChange={(e) => setRegForm({ ...regForm, latitude: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={regForm.longitude}
                    onChange={(e) => setRegForm({ ...regForm, longitude: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Primary Contact Person</label>
                  <input
                    type="text"
                    required
                    value={regForm.contactPerson}
                    onChange={(e) => setRegForm({ ...regForm, contactPerson: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Contact Phone</label>
                  <input
                    type="text"
                    required
                    value={regForm.contactPhone}
                    onChange={(e) => setRegForm({ ...regForm, contactPhone: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Account Coordinator Name</label>
                  <input
                    type="text"
                    required
                    value={regForm.fullName}
                    onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Official Login Email</label>
                  <input
                    type="email"
                    required
                    value={regForm.email}
                    onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">Password (min 8 characters)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={regForm.password}
                    onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-md bg-teal-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                  >
                    {submitting ? 'Submitting Registration...' : 'Submit Organization Registration'}
                  </button>
                  <p className="mt-2 text-xs text-slate-500">
                    Controlled Activation: Newly registered facilities remain unverified until activated via the restricted backend maintenance mechanism.
                  </p>
                </div>
              </form>
            )}
          </div>

          {/* Pre-Verified Synthetic Demo Organizations */}
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-5">
            <div className="flex items-center gap-2 text-slate-900">
              <Building2 className="h-5 w-5 text-teal-700" />
              <h2 className="font-display text-base font-semibold">
                Pre-Verified Synthetic Organizations
              </h2>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Select any pre-verified demonstration hospital or blood bank below to test cross-hospital requests, matching, dual approvals, and shipment tracking.
            </p>
            <div className="mt-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
              Demo Password: <span className="font-semibold text-slate-900">DemoHospital#2026</span>
            </div>

            <div className="mt-4 space-y-2.5">
              {demoAccounts.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleQuickDemoLogin(acc.email)}
                  className="flex w-full items-center justify-between rounded-md border border-slate-200 px-3.5 py-2.5 text-left transition-colors hover:border-teal-600 hover:bg-teal-50/40 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900">{acc.orgName}</div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {acc.orgType === 'blood_bank' ? 'Blood Bank' : 'Hospital'} · {acc.city} · {acc.email}
                    </div>
                  </div>
                  <span className="ml-3 shrink-0 text-xs font-medium text-teal-700">Sign In</span>
                </button>
              ))}
            </div>

            <div className="mt-5 flex items-start gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                All organizations share equal platform privileges. Each account is strictly isolated to its own private workspace and authorized shared transfers.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
