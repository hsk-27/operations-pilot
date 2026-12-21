import { AlertCircle, Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

export function LoadingState({ label = 'Loading data...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-white py-12 text-sm text-slate-600">
      <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="mt-1 text-sm text-slate-500">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorBanner({
  title = 'Request failed',
  message,
  code,
  details,
  onDismiss,
}: {
  title?: string;
  message: string;
  code?: string;
  details?: unknown;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{title}</span>
          {code ? (
            <code className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-xs text-red-800">
              {code}
            </code>
          ) : null}
        </div>
        <p className="mt-0.5 text-red-800">{message}</p>
        {details !== undefined ? (
          <pre className="mt-2 max-h-40 overflow-auto rounded border border-red-200 bg-white/80 p-2 font-mono text-xs text-red-900">
            {JSON.stringify(details, null, 2)}
          </pre>
        ) : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="text-xs font-medium text-red-700 hover:text-red-900"
        >
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
