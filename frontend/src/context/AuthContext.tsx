import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TwinSocketEvent } from '../../../shared/types.ts';
import {
  apiRequest,
  AppEnvironment,
  getAuthToken,
  setActiveEnvironment,
  setAuthToken,
} from '../lib/api.ts';

export type { TwinSocketEvent };

export interface AuthUser {
  id: number;
  email: string;
  full_name?: string;
  fullName?: string;
  role_title?: string;
  roleTitle?: string;
}

export interface AuthOrganization {
  id: number;
  name: string;
  org_type?: 'hospital' | 'blood_bank';
  orgType?: 'hospital' | 'blood_bank';
  city: string;
  state: string;
  verification_status?: string;
  verificationStatus?: string;
  sharing_level?: string;
  sharingLevel?: string;
  last_inventory_sync_at?: string;
}

const DEMO_ORG_STORAGE_KEY = 'hsc_demo_selected_org';

interface AuthContextValue {
  user: AuthUser | null;
  organization: AuthOrganization | null;
  officialOrganization: AuthOrganization | null;
  loading: boolean;
  demoLoading: boolean;
  isDemo: boolean;
  demoSessionId: string | null;
  wsConnected: boolean;
  lastTwinEvent: TwinSocketEvent | null;
  setEnvironmentMode: (env: AppEnvironment) => void;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  startDemo: (orgEmail?: string) => Promise<void>;
  ensureDemoSession: () => Promise<void>;
  switchDemoOrg: (orgEmail: string) => Promise<void>;
  resetDemo: () => Promise<void>;
  exitDemo: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL || '').replace(/\/$/, '');

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [activeEnv, setActiveEnv] = useState<AppEnvironment>('official');

  const [officialUser, setOfficialUser] = useState<AuthUser | null>(null);
  const [officialOrganization, setOfficialOrganization] = useState<AuthOrganization | null>(null);
  const [loading, setLoading] = useState(true);

  const [demoUser, setDemoUser] = useState<AuthUser | null>(null);
  const [demoOrganization, setDemoOrganization] = useState<AuthOrganization | null>(null);
  const [demoSessionId, setDemoSessionId] = useState<string | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);

  const [wsConnected, setWsConnected] = useState(false);
  const [lastTwinEvent, setLastTwinEvent] = useState<TwinSocketEvent | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const demoInitPromiseRef = useRef<Promise<void> | null>(null);

  const setEnvironmentMode = useCallback((env: AppEnvironment) => {
    setActiveEnvironment(env);
    setActiveEnv(env);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const data = await apiRequest<{ user: AuthUser; organization: AuthOrganization }>('/api/auth/me', {
        env: 'official',
      });
      setOfficialUser(data.user);
      setOfficialOrganization(data.organization);
    } catch {
      setOfficialUser(null);
      setOfficialOrganization(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const activeUser = activeEnv === 'demo' ? demoUser : officialUser;
  const activeOrganization = activeEnv === 'demo' ? demoOrganization : officialOrganization;

  // Connect real-time Digital Twin WebSocket scoped to the active environment & session
  useEffect(() => {
    const canConnect =
      activeEnv === 'demo'
        ? Boolean(demoOrganization && demoSessionId && getAuthToken('demo'))
        : Boolean(officialOrganization);

    if (!canConnect) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setWsConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getAuthToken(activeEnv);
      const qs = token ? `?token=${encodeURIComponent(token)}` : '';
      const wsBase = WS_BASE_URL || `${proto}//${window.location.host}`;
      const ws = new WebSocket(`${wsBase}/ws/digital-twin${qs}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!cancelled) setWsConnected(true);
      };
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as TwinSocketEvent;
          if (!cancelled) setLastTwinEvent(parsed);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (!cancelled) {
          setWsConnected(false);
          reconnectTimer = window.setTimeout(connect, 4000);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [activeEnv, officialOrganization?.id, demoOrganization?.id, demoSessionId]);

  const login = async (email: string, password: string) => {
    const data = await apiRequest<{ token: string; user: AuthUser; organization: AuthOrganization }>('/api/auth/login', {
      env: 'official',
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setAuthToken(data.token, 'official');
    setOfficialUser(data.user);
    setOfficialOrganization(data.organization);
    setEnvironmentMode('official');
  };

  const logout = async () => {
    try {
      await apiRequest('/api/auth/logout', { env: 'official', method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null, 'official');
    setOfficialUser(null);
    setOfficialOrganization(null);
  };

  const startDemo = useCallback(
    async (orgEmail?: string) => {
      const targetEmail = orgEmail || sessionStorage.getItem(DEMO_ORG_STORAGE_KEY) || 'ops@metrogeneral.org';
      setDemoLoading(true);
      try {
        const data = await apiRequest<{
          token: string;
          sessionId: string;
          user: AuthUser;
          organization: AuthOrganization;
        }>('/api/demo/session', {
          env: 'demo',
          method: 'POST',
          body: JSON.stringify({ orgEmail: targetEmail }),
        });
        setAuthToken(data.token, 'demo');
        setDemoSessionId(data.sessionId);
        setDemoUser(data.user);
        setDemoOrganization(data.organization);
        sessionStorage.setItem(DEMO_ORG_STORAGE_KEY, data.user.email);
        setEnvironmentMode('demo');
      } finally {
        setDemoLoading(false);
      }
    },
    [setEnvironmentMode]
  );

  // Idempotent initializer for full page reloads on /demo/* (safe under React StrictMode double-effects)
  const ensureDemoSession = useCallback(async () => {
    setEnvironmentMode('demo');
    if (getAuthToken('demo') && demoSessionId && demoOrganization) {
      return;
    }
    if (demoInitPromiseRef.current) {
      return demoInitPromiseRef.current;
    }
    const promise = startDemo().finally(() => {
      demoInitPromiseRef.current = null;
    });
    demoInitPromiseRef.current = promise;
    return promise;
  }, [demoOrganization, demoSessionId, setEnvironmentMode, startDemo]);

  const switchDemoOrg = async (orgEmail: string) => {
    const data = await apiRequest<{
      token: string;
      sessionId: string;
      user: AuthUser;
      organization: AuthOrganization;
    }>('/api/demo/switch', {
      env: 'demo',
      method: 'POST',
      body: JSON.stringify({ orgEmail }),
    });
    setAuthToken(data.token, 'demo');
    setDemoSessionId(data.sessionId);
    setDemoUser(data.user);
    setDemoOrganization(data.organization);
    sessionStorage.setItem(DEMO_ORG_STORAGE_KEY, data.user.email);
  };

  const resetDemo = async () => {
    const currentEmail = demoUser?.email || sessionStorage.getItem(DEMO_ORG_STORAGE_KEY) || 'ops@metrogeneral.org';
    const data = await apiRequest<{
      token: string;
      sessionId: string;
      user: AuthUser;
      organization: AuthOrganization;
    }>('/api/demo/reset', {
      env: 'demo',
      method: 'POST',
      body: JSON.stringify({ orgEmail: currentEmail }),
    });
    setAuthToken(data.token, 'demo');
    setDemoSessionId(data.sessionId);
    setDemoUser(data.user);
    setDemoOrganization(data.organization);
    sessionStorage.setItem(DEMO_ORG_STORAGE_KEY, data.user.email);
  };

  const exitDemo = async () => {
    try {
      await apiRequest('/api/demo/exit', { env: 'demo', method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null, 'demo');
    setDemoSessionId(null);
    setDemoUser(null);
    setDemoOrganization(null);
    sessionStorage.removeItem(DEMO_ORG_STORAGE_KEY);
    setEnvironmentMode('official');
  };

  return (
    <AuthContext.Provider
      value={{
        user: activeUser,
        organization: activeOrganization,
        officialOrganization,
        loading,
        demoLoading,
        isDemo: activeEnv === 'demo',
        demoSessionId,
        wsConnected,
        lastTwinEvent,
        setEnvironmentMode,
        login,
        logout,
        refreshSession,
        startDemo,
        ensureDemoSession,
        switchDemoOrg,
        resetDemo,
        exitDemo,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function usePortalPath() {
  const { isDemo } = useAuth();
  return useCallback(
    (path: string) => {
      const normalized = path.startsWith('/') ? path : `/${path}`;
      if (!isDemo) return normalized;
      return normalized.startsWith('/demo/') ? normalized : `/demo${normalized}`;
    },
    [isDemo]
  );
}
