import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowLeftRight,
  Bell,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Globe2,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Scale,
  Search,
  Settings,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

interface NotificationItem {
  id: number;
  category: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  link_path: string;
  is_read: number;
  created_at: string;
}

interface SearchResults {
  batches: Array<{ id: number; batch_number: string; available_quantity: number; resource_name: string; unit: string }>;
  requests: Array<{ id: number; urgency: string; status: string; required_quantity: number; resource_name: string }>;
  networkSurplus: Array<{ id: number; declared_quantity: number; resource_name: string; unit: string; org_name: string }>;
}

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/inventory', label: 'Inventory', icon: Package },
  { to: '/requests', label: 'Resource Requests', icon: ClipboardList },
  { to: '/exchange', label: 'Resource Exchange', icon: ArrowLeftRight },
  { to: '/procurement', label: 'Smart Procurement', icon: Scale },
  { to: '/forecasting', label: 'Forecasting & Risk', icon: TrendingUp },
  { to: '/digital-twin', label: 'Digital Twin Network', icon: Globe2 },
  { to: '/transfers', label: 'Transfers & Tracking', icon: Activity },
  { to: '/settings', label: 'Settings & Privacy', icon: Settings },
];

const ROUTE_TITLES: Record<string, string> = {
  '/dashboard': 'Hospital Dashboard',
  '/inventory': 'Inventory Management',
  '/requests': 'Resource Requests',
  '/exchange': 'Resource Exchange',
  '/procurement': 'Smart Procurement',
  '/forecasting': 'Forecasting & Risk Monitoring',
  '/digital-twin': 'Digital Twin Network',
  '/transfers': 'Transfers & Shipment Tracking',
  '/settings': 'Settings & Data Privacy',
};

export function PortalLayout({ children }: { children: React.ReactNode }) {
  const { user, organization, logout, wsConnected, lastTwinEvent } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const loadNotifications = async () => {
    try {
      const data = await apiRequest<{ notifications: NotificationItem[] }>('/api/notifications');
      setNotifications(data.notifications);
    } catch {
      // ignore transient
    }
  };

  useEffect(() => {
    loadNotifications();
  }, [location.pathname, lastTwinEvent]);

  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<SearchResults>(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`);
        setSearchResults(res);
        setSearchOpen(true);
      } catch {
        // ignore
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const unreadCount = notifications.filter((n) => n.is_read === 0).length;
  const currentTitle = ROUTE_TITLES[location.pathname] || 'Portal Workspace';
  const orgTypeLabel =
    (organization?.org_type || organization?.orgType) === 'blood_bank' ? 'Blood Bank' : 'Hospital';

  const markRead = async (id: number, linkPath: string) => {
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    } catch {
      // ignore
    }
    setNotifOpen(false);
    navigate(linkPath);
  };

  const markAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
    } catch {
      // ignore
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Dark Navy Control-Tower Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex flex-col bg-slate-900 text-slate-200 transition-all duration-200 lg:static ${
          collapsed ? 'w-[72px]' : 'w-64'
        } ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4">
          {!collapsed && (
            <Link to="/dashboard" className="font-display text-sm font-semibold tracking-tight text-white truncate">
              Healthcare Twin
            </Link>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="hidden h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white lg:flex"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Portal Navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`
                }
                title={collapsed ? item.label : undefined}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-3">
          {!collapsed && (
            <div className="mb-2 px-2 text-xs text-slate-400">
              <div className="truncate font-medium text-slate-200">{organization?.name}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-slate-400">
                <span>{orgTypeLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{wsConnected ? 'Twin Live' : 'Twin Polling'}</span>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-white whitespace-nowrap"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline">Unified Portal</span>
              <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
                /
              </span>
              <span className="truncate font-semibold text-slate-900">{currentTitle}</span>
            </nav>
          </div>

          {/* Authorized Global Search */}
          <div className="relative hidden w-full max-w-sm md:block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => searchResults && setSearchOpen(true)}
              placeholder="Search own batches, requests, shared surplus..."
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none"
              aria-label="Authorized global search"
            />
            {searchOpen && searchResults && searchQuery.trim() && (
              <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-md border border-slate-200 bg-white p-2 shadow-sm">
                <div className="flex items-center justify-between px-2 py-1 text-xs font-medium text-slate-500">
                  <span>Authorized Results</span>
                  <button
                    type="button"
                    onClick={() => setSearchOpen(false)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    Close
                  </button>
                </div>
                {searchResults.batches.length === 0 &&
                searchResults.requests.length === 0 &&
                searchResults.networkSurplus.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-slate-500">No authorized records match "{searchQuery}".</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {searchResults.batches.map((b) => (
                      <button
                        key={`b-${b.id}`}
                        type="button"
                        onClick={() => {
                          setSearchOpen(false);
                          navigate('/inventory');
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-slate-50"
                      >
                        <span className="font-medium text-slate-800">
                          Batch {b.batch_number} · {b.resource_name}
                        </span>
                        <span className="font-mono text-slate-500">
                          {b.available_quantity} {b.unit}
                        </span>
                      </button>
                    ))}
                    {searchResults.requests.map((r) => (
                      <button
                        key={`r-${r.id}`}
                        type="button"
                        onClick={() => {
                          setSearchOpen(false);
                          navigate('/requests');
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-slate-50"
                      >
                        <span className="font-medium text-slate-800">
                          Request #{r.id} · {r.resource_name}
                        </span>
                        <span className="text-slate-500">{r.status}</span>
                      </button>
                    ))}
                    {searchResults.networkSurplus.map((s) => (
                      <button
                        key={`s-${s.id}`}
                        type="button"
                        onClick={() => {
                          setSearchOpen(false);
                          navigate('/exchange');
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-slate-50"
                      >
                        <span className="font-medium text-teal-800">
                          Shared Surplus · {s.resource_name} ({s.org_name})
                        </span>
                        <span className="font-mono text-slate-500">
                          {s.declared_quantity} {s.unit}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Controls: Notifications & Profile */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                className="relative flex h-9 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-sm text-slate-700 hover:bg-slate-50"
                aria-label="Open notifications"
              >
                <Bell className="h-4 w-4 text-slate-600" />
                <span className="font-mono text-xs font-medium tabular-nums">
                  {unreadCount}
                </span>
              </button>

              {notifOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-80 rounded-md border border-slate-200 bg-white p-3 shadow-sm sm:w-96">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-sm font-semibold text-slate-900">Notifications</span>
                    <button
                      type="button"
                      onClick={markAllRead}
                      className="text-xs font-medium text-teal-700 hover:text-teal-800"
                    >
                      Mark all read
                    </button>
                  </div>
                  <div className="mt-2 max-h-80 space-y-2 overflow-y-auto">
                    {notifications.length === 0 ? (
                      <p className="py-4 text-center text-xs text-slate-500">No notifications yet.</p>
                    ) : (
                      notifications.slice(0, 12).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => markRead(n.id, n.link_path)}
                          className={`block w-full rounded-md border p-2.5 text-left transition-colors ${
                            n.is_read
                              ? 'border-slate-100 bg-white text-slate-600'
                              : 'border-slate-200 bg-slate-50 text-slate-900'
                          } hover:border-teal-300`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span
                              className={`font-semibold ${
                                n.severity === 'critical'
                                  ? 'text-red-600'
                                  : n.severity === 'warning'
                                  ? 'text-amber-600'
                                  : n.severity === 'success'
                                  ? 'text-emerald-700'
                                  : 'text-teal-700'
                              }`}
                            >
                              {n.severity.toUpperCase()}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {n.created_at.slice(0, 16)}
                            </span>
                          </div>
                          <div className="mt-1 text-xs font-medium">{n.title}</div>
                          <p className="mt-0.5 text-xs text-slate-500 line-clamp-2">{n.message}</p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                className="flex h-9 items-center gap-2 rounded-md border border-slate-200 bg-white px-3 text-left text-xs hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <span className="font-semibold text-slate-900 max-w-[140px] truncate">
                  {organization?.name}
                </span>
                <span className="hidden text-slate-400 sm:inline">·</span>
                <span className="hidden text-slate-500 sm:inline">{orgTypeLabel}</span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-64 rounded-md border border-slate-200 bg-white p-3 shadow-sm">
                  <div className="border-b border-slate-100 pb-2">
                    <div className="text-sm font-semibold text-slate-900">
                      {user?.fullName || user?.full_name}
                    </div>
                    <div className="text-xs text-slate-500">{user?.email}</div>
                    <div className="mt-1 text-xs text-teal-700">
                      {organization?.name} ({organization?.city}, {organization?.state})
                    </div>
                  </div>
                  <div className="mt-2 space-y-1">
                    <Link
                      to="/settings"
                      onClick={() => setProfileOpen(false)}
                      className="block rounded px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Settings & Privacy Controls
                    </Link>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="block w-full rounded px-2 py-1.5 text-left text-xs font-medium text-red-600 hover:bg-red-50"
                    >
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Subtle Synthetic/Demo Disclosure Banner */}
        <div className="border-b border-slate-200 bg-slate-100/70 px-4 py-1.5 text-xs text-slate-600 lg:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Synthetic Demonstration Environment · Pre-verified hospitals &amp; simulated vehicle GPS/temperature telemetry are clearly labeled.
            </span>
            <span className="font-mono text-slate-500">
              Org ID #{organization?.id} · {organization?.sharing_level || organization?.sharingLevel || 'matching_only'}
            </span>
          </div>
        </div>

        <main className="flex-1 p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
