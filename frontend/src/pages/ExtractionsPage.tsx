import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, ChevronRight, Copy, FileScan, UploadCloud } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { formatDateTime, formatDollars } from '../lib/format';
import type { DocumentExtraction, ExtractionsListResponse, Pagination } from '../types/api';
import { Badge } from '../components/Badge';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';

const SAMPLE_INVOICE = `Vendor: Meridian Precision Supply
Invoice #: INV-2026-9912
Terms: Net 30 | EXPEDITED freight requested
Line Items:
- ACTU-LIN-04  Linear Actuator 24V    Qty: 5   $129.00
- SENS-OPT-11  Photo Sensor PNP/NPN   Qty: 10  $67.50
Total Amount: $1320.00`;

export function ExtractionsPage() {
  const [text, setText] = useState(SAMPLE_INVOICE);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string; details?: unknown } | null>(
    null,
  );
  const [active, setActive] = useState<DocumentExtraction | null>(null);
  const [viewMode, setViewMode] = useState<'structured' | 'json' | 'source'>('structured');
  const [copiedJson, setCopiedJson] = useState(false);

  async function copyExtractionJson(ext: DocumentExtraction) {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            vendor: ext.vendor,
            invoiceNumber: ext.invoiceNumber,
            lineItems: ext.lineItems,
            totalAmount: ext.totalAmount,
            flags: ext.flags,
          },
          null,
          2,
        ),
      );
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1500);
    } catch {
      // Clipboard API unavailable.
    }
  }

  const [history, setHistory] = useState<DocumentExtraction[]>([]);
  const [historyPagination, setHistoryPagination] = useState<Pagination | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const MAX_FILE_BYTES = 5 * 1024 * 1024;

  function handleFileChange(file: File | null) {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.txt') && !lower.endsWith('.pdf')) {
      setError({
        code: 'BAD_REQUEST',
        message: 'Only .txt and .pdf files are supported for upload.',
      });
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError({
        code: 'BAD_REQUEST',
        message: 'File exceeds the 5 MB upload limit.',
      });
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await apiFetch<ExtractionsListResponse>(
        `/api/ai/extractions?page=${historyPage}&pageSize=10`,
      );
      setHistory(res.items);
      setHistoryPagination(res.pagination);
      setActive((prev) => prev ?? res.items[0] ?? null);
    } catch (err) {
      setHistoryError(err instanceof ApiError ? err.message : 'Failed to load extraction history.');
    } finally {
      setHistoryLoading(false);
    }
  }, [historyPage]);

  useEffect(() => {
    void fetchHistory();
  }, [fetchHistory]);

  async function handleExtract(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      let res: { extraction: DocumentExtraction };
      if (selectedFile) {
        const formData = new FormData();
        formData.append('file', selectedFile);
        res = await apiFetch<{ extraction: DocumentExtraction }>('/api/ai/extract-document', {
          method: 'POST',
          body: formData,
        });
      } else {
        res = await apiFetch<{ extraction: DocumentExtraction }>('/api/ai/extract-document', {
          method: 'POST',
          body: JSON.stringify({ text, fileName: 'pasted-document.txt' }),
        });
      }

      setActive(res.extraction);
      setSelectedFile(null);
      await fetchHistory();
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ code: err.code, message: err.message, details: err.details });
      } else {
        setError({ message: 'Extraction request failed.' });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Document Extraction
        </h1>
        <p className="mt-0.5 text-sm text-slate-600">
          Extract structured invoice &amp; PO JSON via <code className="font-mono">@google/genai</code>{' '}
          with strict runtime Zod validation and anomaly flags.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Input Form */}
        <form
          onSubmit={(e) => void handleExtract(e)}
          className="space-y-4 rounded-lg border border-slate-200 bg-white p-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Source Document</h2>
            <button
              type="button"
              onClick={() => {
                setSelectedFile(null);
                setText(SAMPLE_INVOICE);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Load sample PO
            </button>
          </div>

          {error ? (
            <ErrorBanner
              title="Extraction failed"
              code={error.code}
              message={error.message}
              details={error.details}
              onDismiss={() => setError(null)}
            />
          ) : null}

          <div className="flex items-center gap-2">
            <label className="flex flex-1 cursor-pointer items-center justify-between gap-3 rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 hover:bg-slate-100">
              <span className="inline-flex items-center gap-2 truncate">
                <UploadCloud className="h-4 w-4 shrink-0 text-slate-500" />
                {selectedFile
                  ? `Selected: ${selectedFile.name} (${Math.ceil(selectedFile.size / 1024)} KB)`
                  : 'Upload .txt or .pdf file (optional, max 5 MB)'}
              </span>
              <input
                type="file"
                accept=".txt,.pdf,text/plain,application/pdf"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  handleFileChange(file);
                  e.target.value = '';
                }}
              />
            </label>
            {selectedFile ? (
              <button
                type="button"
                onClick={() => handleFileChange(null)}
                className="rounded-md border border-red-200 bg-white px-2.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
              >
                Clear
              </button>
            ) : null}
          </div>

          <div>
            <label htmlFor="doc-text" className="block text-xs font-medium text-slate-700">
              Or paste invoice / purchase-order text
            </label>
            <textarea
              id="doc-text"
              rows={9}
              disabled={Boolean(selectedFile)}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste raw invoice or PO text..."
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
            />
            {selectedFile ? (
              <p className="mt-1 text-[11px] text-slate-500">
                Using uploaded file — clear it above to edit pasted text.
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={submitting || (!selectedFile && text.trim().length < 10)}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <FileScan className="h-4 w-4" />
            {submitting ? 'Extracting & validating...' : 'Extract Structured Data'}
          </button>
        </form>

        {/* Active Result Inspector */}
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Validated Output</h2>
            {active ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {active.isMock ? <Badge tone="amber">Mock Mode</Badge> : <Badge tone="emerald">Live Gemini</Badge>}
                <button
                  type="button"
                  onClick={() => void copyExtractionJson(active)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  {copiedJson ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy JSON
                    </>
                  )}
                </button>
                <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-medium">
                  {(
                    [
                      ['structured', 'Fields'],
                      ['json', 'JSON'],
                      ['source', 'Source'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setViewMode(key)}
                      className={`rounded px-2 py-0.5 transition-colors ${
                        viewMode === key
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {!active ? (
            <EmptyState
              title="No extraction selected"
              description="Submit an invoice or select a previous run from the history table below."
            />
          ) : viewMode === 'json' ? (
            <pre className="max-h-96 overflow-auto rounded-md border border-slate-200 bg-slate-950 p-3 font-mono text-xs text-slate-100">
              {JSON.stringify(
                {
                  vendor: active.vendor,
                  invoiceNumber: active.invoiceNumber,
                  lineItems: active.lineItems,
                  totalAmount: active.totalAmount,
                  flags: active.flags,
                },
                null,
                2,
              )}
            </pre>
          ) : viewMode === 'source' ? (
            <div className="space-y-2">
              <div className="text-[11px] text-slate-500">
                File: <span className="font-mono">{active.fileName ?? 'inline text'}</span> · By{' '}
                {active.createdBy.email} · {formatDateTime(active.createdAt)}
              </div>
              <pre className="max-h-80 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800 whitespace-pre-wrap">
                {active.sourceText}
              </pre>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-md bg-slate-50 p-3 text-xs">
                <div className="min-w-0">
                  <div className="text-slate-500">Vendor</div>
                  <div className="mt-0.5 font-semibold text-slate-900">
                    {active.vendor ?? (
                      <span className="font-normal italic text-amber-700">Not detected</span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Invoice / PO #</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900">
                    {active.invoiceNumber ?? (
                      <span className="font-sans font-normal italic text-amber-700">
                        Not detected
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Total Amount</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {active.totalAmount === null ? (
                      <span className="font-sans text-xs font-normal italic text-amber-700">
                        Not detected
                      </span>
                    ) : (
                      formatDollars(active.totalAmount)
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Model</div>
                  <div className="mt-0.5 font-mono text-slate-700">{active.modelName}</div>
                </div>
                <div className="col-span-2 border-t border-slate-200 pt-2 text-[11px] text-slate-500">
                  Uploaded by <span className="font-medium text-slate-700">{active.createdBy.email}</span>
                  {' · '}
                  <span className="font-mono">{active.fileName ?? 'inline text'}</span>
                  {' · '}
                  {formatDateTime(active.createdAt)}
                </div>
              </div>

              {active.flags.length > 0 ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Anomaly Flags ({active.flags.length})
                  </div>
                  <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-xs text-amber-800">
                    {active.flags.map((flag) => (
                      <li key={flag} className="font-mono">
                        {flag}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="overflow-hidden rounded-md border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left font-semibold text-slate-500">
                    <tr>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Unit Price</th>
                      <th className="px-3 py-2 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {active.lineItems.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-3 py-4 text-center text-xs italic text-slate-500"
                        >
                          No identifiable line items detected (zero synthetic rows generated).
                        </td>
                      </tr>
                    ) : (
                      active.lineItems.map((item, idx) => (
                        <tr key={`${item.sku}-${idx}`}>
                          <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                            {item.sku}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{item.qty}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {formatDollars(item.unitPrice)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-medium tabular-nums">
                            {formatDollars(item.qty * item.unitPrice)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Extraction History */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Extraction History</h2>
        {historyError ? (
          <ErrorBanner message={historyError} />
        ) : historyLoading ? (
          <LoadingState label="Loading extraction history..." />
        ) : history.length === 0 ? (
          <EmptyState
            title="No saved extractions"
            description="Run your first document extraction to build the audit trail."
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Invoice #</th>
                    <th className="px-4 py-2.5">Vendor</th>
                    <th className="px-4 py-2.5">Lines</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                    <th className="px-4 py-2.5">Flags</th>
                    <th className="px-4 py-2.5">Extracted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setActive(item)}
                      className={`group cursor-pointer transition-colors hover:bg-slate-100/70 ${
                        active?.id === item.id ? 'bg-slate-100/80 shadow-[inset_3px_0_0_#0f172a]' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => setActive(item)}
                          className="inline-flex items-center gap-1 font-mono font-semibold text-slate-900 underline-offset-2 group-hover:underline focus:underline focus:outline-none"
                        >
                          {item.invoiceNumber ?? '—'}
                          <ChevronRight className="h-3 w-3 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-700" />
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{item.vendor ?? '—'}</td>
                      <td className="px-4 py-2.5 font-mono">{item.lineItems.length}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">
                        {item.totalAmount === null ? '—' : formatDollars(item.totalAmount)}
                      </td>
                      <td className="px-4 py-2.5">
                        {item.flags.length > 0 ? (
                          <Badge tone="amber">{item.flags.length} flag(s)</Badge>
                        ) : (
                          <Badge tone="emerald">Clean</Badge>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">
                        {formatDateTime(item.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {historyPagination && historyPagination.totalPages > 1 ? (
              <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
                <span>
                  Page {historyPagination.page} of {historyPagination.totalPages} (
                  {historyPagination.total} extractions)
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={historyPagination.page <= 1}
                    onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={historyPagination.page >= historyPagination.totalPages}
                    onClick={() => setHistoryPage((p) => p + 1)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
