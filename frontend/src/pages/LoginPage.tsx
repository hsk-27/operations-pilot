import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { ErrorBanner } from '../components/StateViews';

const DEMO_ACCOUNTS = [
  { role: 'ADMIN', email: 'admin@opspilot.local', password: 'AdminPass123!' },
  { role: 'OPERATOR', email: 'operator@opspilot.local', password: 'OperatorPass123!' },
  { role: 'VIEWER', email: 'viewer@opspilot.local', password: 'ViewerPass123!' },
] as const;

export function LoginPage() {
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const rawFrom = (location.state as { from?: string } | null)?.from;
  const from = rawFrom && rawFrom.startsWith('/') && !rawFrom.startsWith('//') ? rawFrom : '/inventory';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);

  if (!loading && user) {
    return <Navigate to={from} replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email.trim(), password);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'Unable to reach the server. Please try again.' });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
            OP
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight text-slate-900">
              Operations Pilot
            </h1>
            <p className="text-xs text-slate-500">Inventory, checkout &amp; AI operations console</p>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">Sign in</h2>
          <p className="mt-1 text-sm text-slate-500">
            Access your workspace using your Operations Pilot credentials.
          </p>

          {error ? (
            <div className="mt-4">
              <ErrorBanner title="Sign in failed" code={error.code} message={error.message} />
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="email" className="block text-xs font-medium text-slate-700">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@opspilot.local"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-medium text-slate-700">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          <p className="mt-4 text-center text-xs text-slate-600">
            Need a VIEWER account?{' '}
            <Link to="/register" className="font-medium text-slate-900 underline">
              Create an account
            </Link>
          </p>
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Seeded Demo Accounts
          </div>
          <div className="mt-2 space-y-1.5">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.email}
                type="button"
                onClick={() => {
                  setEmail(acct.email);
                  setPassword(acct.password);
                }}
                className="flex w-full items-center justify-between rounded border border-slate-200 px-2.5 py-1.5 text-left text-xs hover:bg-slate-50"
              >
                <span className="font-mono text-slate-700">{acct.email}</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                  {acct.role}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
