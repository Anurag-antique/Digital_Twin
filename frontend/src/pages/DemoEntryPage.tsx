import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, Droplets, FlaskConical, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

interface DemoOrganization {
  email: string;
  orgName: string;
  orgType: 'hospital' | 'blood_bank';
  city: string;
}

export function DemoEntryPage() {
  const { startDemo } = useAuth();
  const navigate = useNavigate();

  const [organizations, setOrganizations] = useState<DemoOrganization[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [launchingEmail, setLaunchingEmail] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<{ organizations?: DemoOrganization[]; accounts?: DemoOrganization[] }>('/api/demo/organizations', {
      env: 'demo',
    })
      .then((data) => {
        setOrganizations(data.organizations || data.accounts || []);
      })
      .catch((err) => {
        setError((err as Error).message || 'Unable to load demonstration organizations.');
      })
      .finally(() => setLoadingList(false));
  }, []);

  const handleLaunch = async (orgEmail: string) => {
    setError('');
    setLaunchingEmail(orgEmail);
    try {
      await startDemo(orgEmail);
      navigate('/demo/dashboard');
    } catch (err) {
      setError((err as Error).message || 'Unable to launch demonstration session.');
    } finally {
      setLaunchingEmail(null);
    }
  };

  const hospitals = organizations.filter((o) => o.orgType === 'hospital');
  const bloodBanks = organizations.filter((o) => o.orgType === 'blood_bank');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Home</span>
          </Link>
          <span className="hidden font-display text-sm font-semibold text-slate-900 sm:inline">
            Interactive Demonstration Environment
          </span>
          <Link
            to="/login"
            className="text-sm font-medium text-teal-700 transition-colors hover:text-teal-800"
          >
            Official Sign In
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10">
        {/* Synthetic Environment Notice */}
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-3xl">
              <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-800">
                <FlaskConical className="h-4 w-4" />
                <span>Isolated Synthetic Sandbox</span>
              </div>
              <h1 className="mt-2 font-display text-2xl font-bold text-slate-900 sm:text-3xl">
                Explore the Healthcare Supply Chain Digital Twin
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                Select any pre-verified synthetic hospital or blood bank below for instant one-click access. You can switch between organizations inside the demo to test cross-facility requests, surplus matching, dual approvals, and cold-chain shipment tracking.
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3 border-t border-amber-200/80 pt-4 text-xs text-amber-900 sm:grid-cols-3">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>Synthetic Data Only:</strong> All organizations, inventory batches, forecasts, and telemetry in this environment are synthetic.
              </span>
            </div>
            <div className="flex items-start gap-2">
              <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>Temporary &amp; Resettable:</strong> All modifications are temporary and automatically reset on a full browser page reload.
              </span>
            </div>
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>Zero Production Impact:</strong> Demonstration activities are strictly isolated and do not affect real healthcare organizations.
              </span>
            </div>
          </div>
        </div>

        {error && (
          <div
            className="mt-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            role="alert"
          >
            {error}
          </div>
        )}

        {loadingList ? (
          <div className="mt-10 rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Loading synthetic demonstration facilities...
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
            {/* Synthetic Hospitals */}
            <section className="lg:col-span-7">
              <div className="mb-3 flex items-center gap-2">
                <Building2 className="h-5 w-5 text-teal-700" />
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Synthetic Hospitals ({hospitals.length})
                </h2>
              </div>
              <div className="space-y-3">
                {hospitals.map((org) => (
                  <div
                    key={org.email}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-teal-500"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{org.orgName}</span>
                        <span className="rounded bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
                          Hospital
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        {org.city} · {org.email}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={launchingEmail !== null}
                      onClick={() => handleLaunch(org.email)}
                      className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                    >
                      <span>{launchingEmail === org.email ? 'Launching...' : 'Launch Demo'}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Synthetic Blood Banks */}
            <section className="lg:col-span-5">
              <div className="mb-3 flex items-center gap-2">
                <Droplets className="h-5 w-5 text-rose-700" />
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Synthetic Blood Banks ({bloodBanks.length})
                </h2>
              </div>
              <div className="space-y-3">
                {bloodBanks.map((org) => (
                  <div
                    key={org.email}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-rose-400"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{org.orgName}</span>
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                          Blood Bank
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        {org.city} · {org.email}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={launchingEmail !== null}
                      onClick={() => handleLaunch(org.email)}
                      className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                    >
                      <span>{launchingEmail === org.email ? 'Launching...' : 'Launch Demo'}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
