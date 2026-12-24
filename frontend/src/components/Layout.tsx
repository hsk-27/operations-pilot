import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Boxes,
  FileScan,
  LogOut,
  MessageSquareText,
  ScrollText,
  ExternalLink,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { API_BASE, getApiDocsUrl } from '../lib/api';
import type { HealthResponse } from '../types/api';
import { RoleBadge } from './Badge';

export function Layout() {
  const { user, logout, hasRole } = useAuth();
  const navigate = useNavigate();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    async function checkHealth() {
      try {
        const res = await fetch(`${API_BASE}/health`);
        const data = (await res.json()) as HealthResponse;
        if (active) setHealth(data);
      } catch {
        if (active) setHealth(null);
      }
    }
    void checkHealth();
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }

  const navItems = [
    { to: '/inventory', label: 'Inventory & Checkout', icon: Boxes, visible: true },
    { to: '/extractions', label: 'Document Extraction', icon: FileScan, visible: true },
    { to: '/assistant', label: 'Ops Assistant', icon: MessageSquareText, visible: true },
    {
      to: '/audit-logs',
      label: 'Audit Log',
      icon: ScrollText,
      visible: hasRole('ADMIN', 'OPERATOR'),
    },
  ].filter((item) => item.visible);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 md:gap-6">
            <NavLink to="/inventory" className="flex min-w-0 items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 text-xs font-bold tracking-tight text-white">
                OP
              </div>
              <span className="truncate text-sm font-semibold tracking-tight text-slate-900">
                Operations Pilot
              </span>
            </NavLink>

            <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {health ? (
              <span
                title={`Database: ${health.database} · AI mode: ${health.mockAiMode ? 'mock' : 'live'}`}
                className={`hidden items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset lg:inline-flex ${
                  health.database === 'up'
                    ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                    : 'bg-red-50 text-red-700 ring-red-200'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    health.database === 'up' ? 'bg-emerald-500' : 'bg-red-500'
                  }`}
                />
                {health.mockAiMode ? 'Mock AI' : 'Live Gemini'}
              </span>
            ) : null}

            <a
              href={getApiDocsUrl()}
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 sm:inline-flex"
            >
              API Docs
              <ExternalLink className="h-3 w-3" />
            </a>

            {user ? (
              <div className="flex items-center gap-1.5 border-l border-slate-200 pl-2 sm:gap-2.5 sm:pl-3">
                <div className="hidden text-right sm:block">
                  <div className="text-xs font-semibold leading-tight text-slate-900">
                    {user.name}
                  </div>
                  <div className="text-[11px] leading-tight text-slate-500">{user.email}</div>
                </div>
                <RoleBadge role={user.role} />
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  title="Sign out"
                  aria-label="Sign out"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:px-2.5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {loggingOut ? 'Signing out...' : 'Logout'}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        </div>

        <nav
          aria-label="Mobile navigation"
          className="no-scrollbar flex gap-1 overflow-x-auto border-t border-slate-100 px-3 py-1.5 md:hidden"
        >
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  isActive ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`
              }
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
