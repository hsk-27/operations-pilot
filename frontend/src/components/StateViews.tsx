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

function renderFormattedDetails(code: string | undefined, details: unknown): ReactNode {
  if (details === undefined || details === null) {
    return null;
  }

  // Format stock shortages cleanly instead of exposing internal UUID JSON.
  if (
    code === 'INSUFFICIENT_STOCK' &&
    typeof details === 'object' &&
    'shortages' in details &&
    Array.isArray((details as { shortages?: unknown }).shortages)
  ) {
    const shortages = (
      details as {
        shortages: Array<{ sku?: string; requested?: number; available?: number }>;
      }
    ).shortages;
    return (
      <ul className="mt-2 space-y-1 rounded border border-red-200 bg-white/80 px-3 py-2 text-xs text-red-900">
        {shortages.map((s, idx) => (
          <li key={`${s.sku ?? 'item'}-${idx}`} className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono font-semibold">{s.sku ?? 'SKU'}</span>
            <span>
              requested <strong>{s.requested ?? '?'}</strong>, available{' '}
              <strong>{s.available ?? 0}</strong>
            </span>
          </li>
        ))}
      </ul>
    );
  }

  // Format single-item stock adjustment conflict nicely.
  if (
    code === 'INSUFFICIENT_STOCK' &&
    typeof details === 'object' &&
    'sku' in details &&
    'currentStock' in details
  ) {
    const d = details as {
      sku?: string;
      currentStock?: number;
      delta?: number;
      resultingStock?: number;
    };
    return (
      <p className="mt-1.5 rounded border border-red-200 bg-white/80 px-2.5 py-1.5 text-xs text-red-900">
        <span className="font-mono font-semibold">{d.sku}</span>: current{' '}
        <strong>{d.currentStock}</strong>, adjustment <strong>{d.delta}</strong> would result in{' '}
        <strong>{d.resultingStock}</strong>.
      </p>
    );
  }

  // Format Zod validation issues cleanly as field-level bullets.
  if (Array.isArray(details) && details.every((item) => typeof item === 'object' && item !== null && 'message' in item)) {
    const issues = details as Array<{ path?: string; message: string }>;
    return (
      <ul className="mt-2 list-inside list-disc space-y-0.5 rounded border border-red-200 bg-white/80 px-3 py-2 text-xs text-red-900">
        {issues.map((issue, idx) => (
          <li key={`${issue.path ?? 'field'}-${idx}`}>
            {issue.path ? <code className="font-mono font-semibold">{issue.path}</code> : null}
            {issue.path ? ': ' : ''}
            {issue.message}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <pre className="mt-2 max-h-40 overflow-auto rounded border border-red-200 bg-white/80 p-2 font-mono text-xs text-red-900">
      {JSON.stringify(details, null, 2)}
    </pre>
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
        <p className="mt-0.5 break-words text-red-800">{message}</p>
        {renderFormattedDetails(code, details)}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 text-xs font-medium text-red-700 hover:text-red-900"
        >
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
