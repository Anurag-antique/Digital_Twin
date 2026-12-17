import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { PortalLayout } from './components/PortalLayout.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { DemoEntryPage } from './pages/DemoEntryPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { RequestsPage } from './pages/RequestsPage.tsx';
import { ExchangePage } from './pages/ExchangePage.tsx';
import { ProcurementPage } from './pages/ProcurementPage.tsx';
import { ForecastingPage } from './pages/ForecastingPage.tsx';
import { DigitalTwinPage } from './pages/DigitalTwinPage.tsx';
import { TransfersPage } from './pages/TransfersPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';

function AuthRedirect() {
  const [searchParams] = useSearchParams();
  if (searchParams.get('mode') === 'register') {
    return <Navigate to="/register" replace />;
  }
  return <Navigate to="/login" replace />;
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { officialOrganization, loading, setEnvironmentMode } = useAuth();

  useEffect(() => {
    setEnvironmentMode('official');
  }, [setEnvironmentMode]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Verifying workspace session...
      </div>
    );
  }
  if (!officialOrganization) {
    return <Navigate to="/login" replace />;
  }
  return <PortalLayout>{children}</PortalLayout>;
}

function DemoProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isDemo, organization, demoSessionId, ensureDemoSession } = useAuth();
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    ensureDemoSession().catch((err) => {
      if (active) {
        setInitError((err as Error).message || 'Unable to initialize demonstration session.');
      }
    });
    return () => {
      active = false;
    };
  }, [ensureDemoSession]);

  if (initError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-center">
        <p className="text-sm font-medium text-red-700">{initError}</p>
        <a
          href="/demo"
          className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
        >
          Return to Demo Selection
        </a>
      </div>
    );
  }

  if (!isDemo || !organization || !demoSessionId) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Initializing isolated demonstration session...
      </div>
    );
  }

  return <PortalLayout>{children}</PortalLayout>;
}

const PORTAL_ROUTES = [
  { path: 'dashboard', element: <DashboardPage /> },
  { path: 'inventory', element: <InventoryPage /> },
  { path: 'requests', element: <RequestsPage /> },
  { path: 'exchange', element: <ExchangePage /> },
  { path: 'procurement', element: <ProcurementPage /> },
  { path: 'forecasting', element: <ForecastingPage /> },
  { path: 'digital-twin', element: <DigitalTwinPage /> },
  { path: 'transfers', element: <TransfersPage /> },
  { path: 'settings', element: <SettingsPage /> },
];

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/auth" element={<AuthRedirect />} />
          <Route path="/demo" element={<DemoEntryPage />} />

          {PORTAL_ROUTES.map((r) => (
            <Route key={r.path} path={`/${r.path}`} element={<ProtectedRoute>{r.element}</ProtectedRoute>} />
          ))}

          {PORTAL_ROUTES.map((r) => (
            <Route
              key={`demo-${r.path}`}
              path={`/demo/${r.path}`}
              element={<DemoProtectedRoute>{r.element}</DemoProtectedRoute>}
            />
          ))}

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
