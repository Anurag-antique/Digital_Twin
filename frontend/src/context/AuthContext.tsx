import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TwinSocketEvent } from '../../../shared/types.ts';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';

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

interface AuthContextValue {
  user: AuthUser | null;
  organization: AuthOrganization | null;
  loading: boolean;
  wsConnected: boolean;
  lastTwinEvent: TwinSocketEvent | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL || '').replace(/\/$/, '');

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [organization, setOrganization] = useState<AuthOrganization | null>(null);
  const [loading, setLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [lastTwinEvent, setLastTwinEvent] = useState<TwinSocketEvent | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const data = await apiRequest<{ user: AuthUser; organization: AuthOrganization }>('/api/auth/me');
      setUser(data.user);
      setOrganization(data.organization);
    } catch {
      setUser(null);
      setOrganization(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  // Connect real-time Digital Twin WebSocket when authenticated
  useEffect(() => {
    if (!organization) {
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
      const token = getAuthToken();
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
  }, [organization?.id]);

  const login = async (email: string, password: string) => {
    const data = await apiRequest<{ token: string; user: AuthUser; organization: AuthOrganization }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setAuthToken(data.token);
    setUser(data.user);
    setOrganization(data.organization);
  };

  const logout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setOrganization(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        organization,
        loading,
        wsConnected,
        lastTwinEvent,
        login,
        logout,
        refreshSession,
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
