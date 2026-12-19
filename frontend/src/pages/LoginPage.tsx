import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Building2, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export function LoginPage() {
  const { officialOrganization, login, setEnvironmentMode } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [verificationMode, setVerificationMode] = useState<'automatic' | 'administrative' | 'unavailable'>('automatic');

  useEffect(() => {
    setEnvironmentMode('official');
    fetch('/api/public/auth-config')
      .then((r) => r.json())
      .then((d: { verificationMode?: 'automatic' | 'administrative' | 'unavailable' }) => {
        if (d.verificationMode) setVerificationMode(d.verificationMode);
      })
      .catch(() => {});
  }, [setEnvironmentMode]);

  useEffect(() => {
    if (officialOrganization) {
      navigate('/dashboard');
    }
  }, [officialOrganization, navigate]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setError('Please enter your authorized facility email and password.');
      return;
    }

    setSubmitting(true);
    try {
      await login(cleanEmail, password);
      navigate('/dashboard');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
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
            Healthcare Supply Chain Digital Twin
          </span>
          <Link
            to="/register"
            className="text-sm font-medium text-teal-700 transition-colors hover:text-teal-800"
          >
            Register Organization
          </Link>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="grid w-full max-w-4xl grid-cols-1 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:grid-cols-12">
          <div className="flex flex-col justify-between bg-slate-900 p-8 text-slate-200 lg:col-span-5">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full bg-teal-900/60 px-3 py-1 text-xs font-medium text-teal-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Authorized Facility Access</span>
              </div>
              <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white">
                Organization Sign In
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-slate-300">
                Access your verified hospital or blood bank workspace to manage batch inventory, coordinate regional resource requests, and monitor cold-chain transfers.
              </p>
            </div>

            <div className="mt-8 space-y-3 border-t border-slate-800 pt-6 text-xs text-slate-400">
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" />
                <span>All workspaces are strictly isolated at the organization level with zero patient PII.</span>
              </div>
              <div className="flex items-start gap-2.5">
                <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" />
                <span>
                  {verificationMode === 'automatic'
                    ? 'Newly registered facilities are automatically verified and can sign in immediately.'
                    : 'New facilities require administrative verification prior to initial sign-in.'}
                </span>
              </div>
            </div>
          </div>

          <div className="p-8 lg:col-span-7 lg:p-10">
            <h2 className="font-display text-xl font-semibold text-slate-900">
              Sign in to your facility account
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Enter your authorized facility credentials to continue.
            </p>

            {error && (
              <div
                className="mt-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
                role="alert"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleLogin} className="mt-6 space-y-5">
              <div>
                <label htmlFor="login-email" className="block text-xs font-medium text-slate-700">
                  Authorized Facility Email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  placeholder="coordinator@facility.org"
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
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  placeholder="Enter your password"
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

            <div className="mt-8 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
              Need to onboard a new healthcare facility?{' '}
              <Link to="/register" className="font-medium text-teal-700 hover:text-teal-800">
                Register your organization
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
