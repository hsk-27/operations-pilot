import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { AuditLogEntry, AuditLogsListResponse, Pagination } from '../types/api';
import { Badge } from '../components/Badge';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';

const ACTION_OPTIONS = [
  '',
  'ORDER_CREATED',
  'ORDER_STATUS_UPDATED',
  'STOCK_ADJUSTED',
  'PRODUCT_CREATED',
  'DOCUMENT_EXTRACTED',
  'USER_REGISTERED',
  'REFRESH_TOKEN_REUSE_DETECTED',
];

const ENTITY_OPTIONS = ['', 'Order', 'Product', 'DocumentExtraction', 'User'];

export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);

  const [actionFilter, setActionFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
      });
      if (actionFilter) params.set('action', actionFilter);
      if (entityFilter) params.set('entityType', entityFilter);
      if (actorFilter) params.set('actorEmail', actorFilter);

      const res = await apiFetch<AuditLogsListResponse>(`/api/audit-logs?${params.toString()}`);
      setLogs(res.items);
      setPagination(res.pagination);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'Failed to load audit logs.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, actionFilter, entityFilter, actorFilter]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setActorFilter(actorInput.trim());
  }

  function actionTone(action: string): 'emerald' | 'blue' | 'amber' | 'indigo' | 'red' | 'slate' {
    if (action === 'ORDER_CREATED') return 'emerald';
    if (action === 'ORDER_STATUS_UPDATED') return 'blue';
    if (action === 'STOCK_ADJUSTED') return 'amber';
    if (action === 'PRODUCT_CREATED') return 'blue';
    if (action === 'DOCUMENT_EXTRACTED') return 'indigo';
    if (action === 'REFRESH_TOKEN_REUSE_DETECTED') return 'red';
    return 'slate';
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Audit Log</h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Immutable record of orders, stock mutations, SKU creation, extractions, and registrations.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchLogs()}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Filters */}
      <form
        onSubmit={handleFilterSubmit}
        className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3"
      >
        <select
          value={actionFilter}
          onChange={(e) => {
            setPage(1);
            setActionFilter(e.target.value);
          }}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
        >
          {ACTION_OPTIONS.map((opt) => (
            <option key={opt || 'all-actions'} value={opt}>
              {opt || 'All actions'}
            </option>
          ))}
        </select>

        <select
          value={entityFilter}
          onChange={(e) => {
            setPage(1);
            setEntityFilter(e.target.value);
          }}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
        >
          {ENTITY_OPTIONS.map((opt) => (
            <option key={opt || 'all-entities'} value={opt}>
              {opt || 'All entities'}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={actorInput}
          onChange={(e) => setActorInput(e.target.value)}
          placeholder="Filter actor email..."
          className="min-w-[180px] flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
        />

        <button
          type="submit"
          className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
        >
          Apply
        </button>

        {actionFilter || entityFilter || actorFilter ? (
          <button
            type="button"
            onClick={() => {
              setActionFilter('');
              setEntityFilter('');
              setActorInput('');
              setActorFilter('');
              setPage(1);
            }}
            className="text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            Clear
          </button>
        ) : null}
      </form>

      {error ? (
        <ErrorBanner code={error.code} message={error.message} />
      ) : loading ? (
        <LoadingState label="Loading audit log entries..." />
      ) : logs.length === 0 ? (
        <EmptyState
          title="No matching audit events"
          description="Try clearing your filters or perform an inventory/order action."
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-8 px-2 py-2.5" aria-label="Expand" />
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Entity</th>
                  <th className="px-4 py-2.5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((entry) => {
                  const isExpanded = expandedId === entry.id;
                  return (
                    <tr key={entry.id} className="align-top hover:bg-slate-50/80">
                      <td className="px-2 py-2.5">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-label={isExpanded ? 'Collapse metadata' : 'Expand metadata'}
                          onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                          className="rounded p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-900"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-500">
                        {formatDateTime(entry.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-800">{entry.actorEmail}</td>
                      <td className="px-4 py-2.5">
                        <Badge tone={actionTone(entry.action)}>{entry.action}</Badge>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">
                        {entry.entityType}
                        <span className="ml-1.5 text-slate-400">
                          {entry.entityId.slice(0, 8)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                        {isExpanded ? (
                          <pre className="max-w-md overflow-auto rounded bg-slate-100 p-2">
                            {JSON.stringify(entry.metadata, null, 2)}
                          </pre>
                        ) : (
                          <span className="block max-w-sm truncate">
                            {JSON.stringify(entry.metadata)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {pagination && pagination.totalPages > 1 ? (
            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} events)
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-100 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-100 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
