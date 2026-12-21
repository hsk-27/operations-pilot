import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { Role } from '../types/api';
import { LoadingState } from './StateViews';

export function ProtectedRoute({
  children,
  allowedRoles,
}: {
  children: ReactNode;
  allowedRoles?: Role[];
}) {
  const { user, loading, hasRole } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16">
        <LoadingState label="Checking session..." />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (allowedRoles && !hasRole(...allowedRoles)) {
    return (
      <div className="mx-auto max-w-xl py-16">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto h-8 w-8 text-amber-600" />
          <h2 className="mt-3 text-base font-semibold text-slate-900">403 — Access Restricted</h2>
          <p className="mt-1 text-sm text-slate-700">
            Your current role (<span className="font-mono font-semibold">{user.role}</span>) does
            not have permission to view this section.
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
