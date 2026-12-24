import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch, apiFetchWithHeaders } from '../lib/api';
import { formatCents, formatDateTime, generateIdempotencyKey } from '../lib/format';
import type {
  InventorySummary,
  Order,
  OrderStatus,
  OrdersListResponse,
  Pagination,
  Product,
  ProductsListResponse,
} from '../types/api';
import { OrderStatusBadge, StockBadge } from '../components/Badge';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';

interface ErrorState {
  code?: string;
  message: string;
  details?: unknown;
}

const IDEMPOTENCY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;

export function InventoryPage() {
  const { hasRole } = useAuth();
  const canManage = hasRole('ADMIN', 'OPERATOR');

  // Inventory list state
  const [products, setProducts] = useState<Product[]>([]);
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [allProductsForCart, setAllProductsForCart] = useState<Product[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ErrorState | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Recent orders state
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersPagination, setOrdersPagination] = useState<Pagination | null>(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const [orderStatusFilter, setOrderStatusFilter] = useState<'' | OrderStatus>('');
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState<ErrorState | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);

  // Stock adjustment panel
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('10');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [adjustError, setAdjustError] = useState<ErrorState | null>(null);

  // Create SKU panel
  const [showCreateSku, setShowCreateSku] = useState(false);
  const [newSku, setNewSku] = useState('');
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newPrice, setNewPrice] = useState('45.00');
  const [newStock, setNewStock] = useState('25');
  const [newThreshold, setNewThreshold] = useState('10');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<ErrorState | null>(null);

  // Multi-SKU Checkout state
  const [cart, setCart] = useState<Array<{ productId: string; quantity: number }>>([]);
  const [orderNotes, setOrderNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<ErrorState | null>(null);
  const [checkoutSuccess, setCheckoutSuccess] = useState<{
    orderNumber: string;
    totalCents: number;
    replayed: boolean;
  } | null>(null);
  const [copiedOrderNum, setCopiedOrderNum] = useState(false);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '8',
      });
      if (searchQuery) params.set('search', searchQuery);
      if (lowStockOnly) params.set('lowStockOnly', 'true');

      const paged = await apiFetch<ProductsListResponse>(`/api/products?${params.toString()}`);
      setProducts(paged.items);
      setPagination(paged.pagination);
      setSummary(paged.summary);
    } catch (err) {
      if (err instanceof ApiError) {
        setLoadError({ code: err.code, message: err.message, details: err.details });
      } else {
        setLoadError({ message: 'Failed to load inventory.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, searchQuery, lowStockOnly]);

  // Separate catalog fetch so search/pagination only executes a single API call.
  const fetchCatalog = useCallback(async () => {
    try {
      const catalog = await apiFetch<ProductsListResponse>('/api/products?page=1&pageSize=100');
      setAllProductsForCart(catalog.items);
    } catch {
      // Errors surface via the primary SKU table banner.
    }
  }, []);

  const fetchOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError(null);
    try {
      const params = new URLSearchParams({
        page: String(ordersPage),
        pageSize: '8',
      });
      if (orderStatusFilter) params.set('status', orderStatusFilter);

      const res = await apiFetch<OrdersListResponse>(`/api/orders?${params.toString()}`);
      setOrders(res.items);
      setOrdersPagination(res.pagination);
    } catch (err) {
      if (err instanceof ApiError) {
        setOrdersError({ code: err.code, message: err.message });
      } else {
        setOrdersError({ message: 'Failed to load orders.' });
      }
    } finally {
      setOrdersLoading(false);
    }
  }, [ordersPage, orderStatusFilter]);

  useEffect(() => {
    void fetchProducts();
  }, [fetchProducts]);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  useEffect(() => {
    void fetchOrders();
  }, [fetchOrders]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearchQuery(searchInput.trim());
  }

  function addToCart(product: Product) {
    setCheckoutSuccess(null);
    setCheckoutError(null);
    setCart((prev) => {
      const existing = prev.find((item) => item.productId === product.id);
      if (existing) {
        return prev.map((item) =>
          item.productId === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item,
        );
      }
      return [...prev, { productId: product.id, quantity: 1 }];
    });
  }

  function updateCartQty(productId: string, qty: number) {
    if (!Number.isFinite(qty) || qty < 1) return;
    setCart((prev) =>
      prev.map((item) =>
        item.productId === productId ? { ...item, quantity: Math.floor(qty) } : item,
      ),
    );
  }

  function removeFromCart(productId: string) {
    setCart((prev) => prev.filter((item) => item.productId !== productId));
  }

  const cartProductsById = new Map(allProductsForCart.map((p) => [p.id, p]));
  const estimatedTotalCents = cart.reduce((sum, item) => {
    const product = cartProductsById.get(item.productId);
    return sum + (product ? product.unitPriceCents * item.quantity : 0);
  }, 0);

  const trimmedIdempotencyKey = idempotencyKey.trim();
  const idempotencyKeyInvalid =
    trimmedIdempotencyKey.length > 0 && !IDEMPOTENCY_REGEX.test(trimmedIdempotencyKey);

  async function handleCheckout(e: FormEvent) {
    e.preventDefault();
    if (cart.length === 0 || idempotencyKeyInvalid) return;

    setCheckoutBusy(true);
    setCheckoutError(null);
    setCheckoutSuccess(null);
    setCopiedOrderNum(false);
    try {
      const { data, headers } = await apiFetchWithHeaders<{ order: Order }>('/api/orders', {
        method: 'POST',
        headers: trimmedIdempotencyKey ? { 'Idempotency-Key': trimmedIdempotencyKey } : undefined,
        body: JSON.stringify({
          items: cart,
          ...(orderNotes.trim() ? { notes: orderNotes.trim() } : {}),
        }),
      });

      const replayed = headers.get('Idempotency-Replayed') === 'true';
      setCheckoutSuccess({
        orderNumber: data.order.orderNumber,
        totalCents: data.order.totalCents,
        replayed,
      });
      await Promise.all([fetchProducts(), fetchCatalog(), fetchOrders()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setCheckoutError({ code: err.code, message: err.message, details: err.details });
      } else {
        setCheckoutError({ message: 'Checkout request failed.' });
      }
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleStockAdjustment(e: FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;

    const delta = Number(adjustDelta);
    if (!Number.isInteger(delta) || delta === 0) {
      setAdjustError({ code: 'VALIDATION_ERROR', message: 'Delta must be a non-zero integer.' });
      return;
    }

    setAdjustBusy(true);
    setAdjustError(null);
    setActionNotice(null);
    try {
      const res = await apiFetch<{ product: Product }>(`/api/products/${adjustTarget.id}/stock`, {
        method: 'PATCH',
        body: JSON.stringify({ delta, reason: adjustReason.trim() }),
      });
      setActionNotice(
        `Updated ${res.product.sku} stock to ${res.product.stock} (${delta > 0 ? `+${delta}` : delta}).`,
      );
      setAdjustTarget(null);
      setAdjustReason('');
      setAdjustDelta('10');
      await Promise.all([fetchProducts(), fetchCatalog()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setAdjustError({ code: err.code, message: err.message, details: err.details });
      } else {
        setAdjustError({ message: 'Failed to adjust stock.' });
      }
    } finally {
      setAdjustBusy(false);
    }
  }

  async function handleCreateSku(e: FormEvent) {
    e.preventDefault();
    setCreateBusy(true);
    setCreateError(null);
    setActionNotice(null);
    try {
      const parsedPrice = Number(newPrice);
      const parsedStock = Number(newStock);
      const parsedThreshold = Number(newThreshold);
      if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
        setCreateError({ code: 'VALIDATION_ERROR', message: 'Unit price must be greater than 0.' });
        return;
      }
      if (!Number.isInteger(parsedStock) || parsedStock < 0) {
        setCreateError({ code: 'VALIDATION_ERROR', message: 'Initial stock must be an integer >= 0.' });
        return;
      }
      if (!Number.isInteger(parsedThreshold) || parsedThreshold < 0) {
        setCreateError({ code: 'VALIDATION_ERROR', message: 'Low-stock threshold must be an integer >= 0.' });
        return;
      }

      const res = await apiFetch<{ product: Product }>('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          sku: newSku.trim().toUpperCase(),
          name: newName.trim(),
          ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
          unitPriceCents: Math.round(parsedPrice * 100),
          stock: parsedStock,
          lowStockThreshold: parsedThreshold,
        }),
      });
      setActionNotice(`Created SKU ${res.product.sku} with ${res.product.stock} unit(s) in stock.`);
      setShowCreateSku(false);
      setNewSku('');
      setNewName('');
      setNewDescription('');
      await Promise.all([fetchProducts(), fetchCatalog()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setCreateError({ code: err.code, message: err.message, details: err.details });
      } else {
        setCreateError({ message: 'Failed to create SKU.' });
      }
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleOrderStatusChange(order: Order, nextStatus: 'FULFILLED' | 'CANCELLED') {
    setUpdatingOrderId(order.id);
    setOrdersError(null);
    setActionNotice(null);
    try {
      await apiFetch<{ order: Order }>(`/api/orders/${order.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          reason:
            nextStatus === 'CANCELLED'
              ? 'Cancelled from operations console'
              : 'Fulfilled from operations console',
        }),
      });
      setActionNotice(
        nextStatus === 'CANCELLED'
          ? `Order ${order.orderNumber} cancelled and stock restored atomically.`
          : `Order ${order.orderNumber} marked as FULFILLED.`,
      );
      await Promise.all([fetchOrders(), fetchProducts(), fetchCatalog()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setOrdersError({ code: err.code, message: err.message });
      } else {
        setOrdersError({ message: 'Failed to update order status.' });
      }
    } finally {
      setUpdatingOrderId(null);
    }
  }

  async function copyOrderNumber(orderNumber: string) {
    try {
      await navigator.clipboard.writeText(orderNumber);
      setCopiedOrderNum(true);
      setTimeout(() => setCopiedOrderNum(false), 1800);
    } catch {
      // Clipboard API unavailable (e.g. non-HTTPS context).
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Inventory &amp; Checkout
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Sorted-SKU row-locked checkout with idempotency keys and role-guarded stock controls.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void fetchProducts();
              void fetchCatalog();
              void fetchOrders();
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {canManage ? (
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setShowCreateSku((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              New SKU
            </button>
          ) : (
            <span className="rounded-md bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-600">
              Read-only stock view (VIEWER)
            </span>
          )}
        </div>
      </div>

      {actionNotice ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {actionNotice}
          </span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="font-medium text-emerald-800 hover:text-emerald-950"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Total SKUs', value: summary ? String(summary.totalSkus) : '—' },
          {
            label: 'Low Stock SKUs',
            value: summary ? String(summary.lowStockCount) : '—',
            tone: summary && summary.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900',
          },
          {
            label: 'Out of Stock',
            value: summary ? String(summary.outOfStockCount) : '—',
            tone: summary && summary.outOfStockCount > 0 ? 'text-red-700' : 'text-slate-900',
          },
          {
            label: 'Inventory Value',
            value: summary ? formatCents(summary.totalValueCents) : '—',
          },
        ].map((stat) => (
          <div
            key={stat.label}
            className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white px-3 py-3 sm:px-4"
          >
            <div className="truncate text-xs font-medium text-slate-500">{stat.label}</div>
            <div
              className={`mt-1 truncate text-base font-semibold tabular-nums sm:text-xl ${stat.tone ?? 'text-slate-900'}`}
            >
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      {/* Create SKU Panel */}
      {showCreateSku && canManage ? (
        <form
          onSubmit={(e) => void handleCreateSku(e)}
          className="space-y-3 rounded-lg border border-slate-300 bg-white p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Create New Inventory SKU</h2>
            <button
              type="button"
              onClick={() => setShowCreateSku(false)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
          {createError ? (
            <ErrorBanner
              code={createError.code}
              message={createError.message}
              details={createError.details}
            />
          ) : null}
          <div className="grid gap-3 sm:grid-cols-6">
            <input
              required
              placeholder="SKU (e.g. PUMP-09)"
              value={newSku}
              onChange={(e) => setNewSku(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs uppercase"
            />
            <input
              required
              placeholder="Product name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs sm:col-span-2"
            />
            <input
              required
              type="number"
              step="0.01"
              min="0.01"
              placeholder="Unit Price ($)"
              value={newPrice}
              onChange={(e) => setNewPrice(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <input
              required
              type="number"
              min="0"
              placeholder="Stock"
              value={newStock}
              onChange={(e) => setNewStock(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <input
              required
              type="number"
              min="0"
              placeholder="Min threshold"
              value={newThreshold}
              onChange={(e) => setNewThreshold(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              placeholder="Optional description"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              className="min-w-[240px] flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={createBusy}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {createBusy ? 'Creating...' : 'Create SKU'}
            </button>
          </div>
        </form>
      ) : null}

      <div className="grid min-w-0 gap-6 xl:grid-cols-3">
        {/* SKU Table (2/3 width on xl) */}
        <div className="min-w-0 space-y-3 xl:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <form
              onSubmit={handleSearchSubmit}
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search SKU or name..."
                  className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-8 text-sm text-slate-900 outline-none focus:border-slate-900"
                />
                {searchInput || searchQuery ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchInput('');
                      setSearchQuery('');
                      setPage(1);
                    }}
                    className="absolute right-2 top-2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <button
                type="submit"
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Search
              </button>
            </form>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => {
                  setPage(1);
                  setLowStockOnly(e.target.checked);
                }}
                className="rounded border-slate-300"
              />
              Low stock only
            </label>
          </div>

          {loadError ? (
            <ErrorBanner
              code={loadError.code}
              message={loadError.message}
              details={loadError.details}
            />
          ) : null}

          {loading ? (
            <LoadingState label="Loading inventory SKUs..." />
          ) : products.length === 0 ? (
            <EmptyState
              title="No matching SKUs"
              description="Try adjusting your search query or disabling the low-stock filter."
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">SKU / Item</th>
                      <th className="px-4 py-2.5 text-right">Price</th>
                      <th className="px-4 py-2.5 text-right">Stock</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {products.map((product) => (
                      <tr key={product.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {product.sku}
                          </div>
                          <div className="text-xs text-slate-600">{product.name}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-800">
                          {formatCents(product.unitPriceCents)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-900">
                          <span className="font-semibold">{product.stock}</span>
                          <span className="text-slate-400"> / {product.lowStockThreshold}</span>
                        </td>
                        <td className="px-4 py-3">
                          <StockBadge stock={product.stock} threshold={product.lowStockThreshold} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {canManage ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjustTarget(product);
                                  setAdjustError(null);
                                  setAdjustDelta('10');
                                  setAdjustReason('');
                                }}
                                title="Adjust stock"
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                Stock
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => addToCart(product)}
                              title={
                                product.stock === 0
                                  ? 'Out of stock — checkout will return 409 INSUFFICIENT_STOCK'
                                  : 'Add to checkout cart'
                              }
                              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                                product.stock === 0
                                  ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                  : 'bg-slate-900 text-white hover:bg-slate-800'
                              }`}
                            >
                              <Plus className="h-3 w-3" />
                              {product.stock === 0 ? 'Add (0)' : 'Add'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {pagination && pagination.totalPages > 1 ? (
                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
                  <span>
                    Page {pagination.page} of {pagination.totalPages} ({pagination.total} SKUs)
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

          {/* Stock adjustment inline panel */}
          {adjustTarget && canManage ? (
            <form
              onSubmit={(e) => void handleStockAdjustment(e)}
              className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/50 p-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Adjust Stock: <span className="font-mono">{adjustTarget.sku}</span>
                  </h3>
                  <p className="text-xs text-slate-600">
                    Current stock: <strong>{adjustTarget.stock}</strong> (version{' '}
                    {adjustTarget.version})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="text-xs text-slate-600 hover:text-slate-900"
                >
                  Cancel
                </button>
              </div>
              {adjustError ? (
                <ErrorBanner
                  code={adjustError.code}
                  message={adjustError.message}
                  details={adjustError.details}
                />
              ) : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Delta (+ restock / - deduct)
                  </label>
                  <input
                    type="number"
                    required
                    value={adjustDelta}
                    onChange={(e) => setAdjustDelta(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">Reason</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    placeholder="e.g. Received shipment PO-2026-8841"
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={adjustBusy}
                  className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {adjustBusy ? 'Applying...' : 'Apply Adjustment'}
                </button>
              </div>
            </form>
          ) : null}
        </div>

        {/* Multi-SKU Checkout Card (1/3 width on xl) */}
        <form
          onSubmit={(e) => void handleCheckout(e)}
          className="flex h-fit min-w-0 flex-col rounded-lg border border-slate-200 bg-white p-4"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <ShoppingCart className="h-4 w-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-900">Multi-SKU Order Checkout</h2>
          </div>

          <div className="mt-3 space-y-3">
            {checkoutError ? (
              <ErrorBanner
                title="Checkout rejected"
                code={checkoutError.code}
                message={checkoutError.message}
                details={checkoutError.details}
                onDismiss={() => setCheckoutError(null)}
              />
            ) : null}

            {checkoutSuccess ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span>
                    {checkoutSuccess.replayed ? 'Replayed Idempotent Order' : 'Order Confirmed'}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono">
                    {checkoutSuccess.orderNumber} · {formatCents(checkoutSuccess.totalCents)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyOrderNumber(checkoutSuccess.orderNumber)}
                    title="Copy order number"
                    className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[11px] text-emerald-800 hover:bg-emerald-100"
                  >
                    {copiedOrderNum ? (
                      <>
                        <Check className="h-3 w-3" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCart([]);
                      setOrderNotes('');
                      setIdempotencyKey(generateIdempotencyKey());
                      setCheckoutSuccess(null);
                    }}
                    className="rounded border border-emerald-300 bg-white px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                  >
                    New Order
                  </button>
                  <button
                    type="submit"
                    className="rounded border border-emerald-300 bg-emerald-100 px-2 py-1 text-[11px] font-medium text-emerald-900 hover:bg-emerald-200"
                  >
                    Test Replay (same key)
                  </button>
                </div>
              </div>
            ) : null}

            {cart.length === 0 ? (
              <div className="rounded-md border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                Click <strong>+ Add</strong> on any SKU row to build a checkout order.
              </div>
            ) : (
              <div className="space-y-2">
                {cart.map((item) => {
                  const product = cartProductsById.get(item.productId);
                  const lineTotal = product ? product.unitPriceCents * item.quantity : 0;
                  const exceedsStock = product ? item.quantity > product.stock : false;
                  return (
                    <div
                      key={item.productId}
                      className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 ${
                        exceedsStock ? 'border-amber-300 bg-amber-50/70' : 'border-slate-200'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs font-semibold text-slate-900">
                          {product?.sku ?? item.productId.slice(0, 8)}
                        </div>
                        <div className="truncate text-[11px] text-slate-500">
                          {product
                            ? `${formatCents(product.unitPriceCents)} · ${product.stock} avail · ${formatCents(lineTotal)}`
                            : ''}
                        </div>
                        {exceedsStock && product ? (
                          <div className="mt-0.5 text-[11px] font-medium text-amber-800">
                            Exceeds stock ({product.stock} avail) — server will return 409
                          </div>
                        ) : null}
                      </div>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        value={item.quantity}
                        onChange={(e) => updateCartQty(item.productId, Number(e.target.value))}
                        className="w-16 rounded border border-slate-300 px-1.5 py-1 text-right font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.productId)}
                        title="Remove line item"
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="idem-key" className="text-xs font-medium text-slate-700">
                  Idempotency-Key
                </label>
                <button
                  type="button"
                  onClick={() => setIdempotencyKey(generateIdempotencyKey())}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-900"
                >
                  Regenerate
                </button>
              </div>
              <input
                id="idem-key"
                type="text"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                className={`mt-1 w-full rounded-md border px-2.5 py-1.5 font-mono text-xs text-slate-800 ${
                  idempotencyKeyInvalid ? 'border-red-400 bg-red-50' : 'border-slate-300'
                }`}
              />
              {idempotencyKeyInvalid ? (
                <p className="mt-1 text-[11px] text-red-700">
                  Must be 8–128 chars using letters, digits, <code>.</code>, <code>_</code>,{' '}
                  <code>:</code>, or <code>-</code>.
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="order-notes" className="text-xs font-medium text-slate-700">
                Order notes (optional)
              </label>
              <input
                id="order-notes"
                type="text"
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                placeholder="Work order or bay destination"
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
              <span className="font-medium text-slate-600">Estimated Total</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatCents(estimatedTotalCents)}
              </span>
            </div>

            <button
              type="submit"
              disabled={cart.length === 0 || checkoutBusy || idempotencyKeyInvalid}
              className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {checkoutBusy ? 'Submitting atomic checkout...' : 'Place Order'}
            </button>
          </div>
        </form>
      </div>

      {/* Recent Orders */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Orders</h2>
            <p className="text-xs text-slate-500">
              {canManage
                ? 'Showing all workspace orders. Cancelling a PENDING/CONFIRMED order restores stock atomically.'
                : 'Scoped to your own orders (VIEWER IDOR protection).'}
            </p>
          </div>
          <select
            value={orderStatusFilter}
            onChange={(e) => {
              setOrdersPage(1);
              setOrderStatusFilter(e.target.value as '' | OrderStatus);
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="FULFILLED">FULFILLED</option>
            <option value="CANCELLED">CANCELLED</option>
          </select>
        </div>

        {ordersError ? (
          <ErrorBanner code={ordersError.code} message={ordersError.message} />
        ) : null}

        {ordersLoading ? (
          <LoadingState label="Loading recent orders..." />
        ) : orders.length === 0 ? (
          <EmptyState
            title="No matching orders"
            description="Orders placed through the checkout form will appear here."
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="w-8 px-2 py-2.5" aria-label="Details" />
                    <th className="px-4 py-2.5">Order #</th>
                    <th className="px-4 py-2.5">Requested By</th>
                    <th className="px-4 py-2.5">Items</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                    <th className="px-4 py-2.5">Created</th>
                    {canManage ? <th className="px-4 py-2.5 text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map((order) => {
                    const canFulfill = order.status === 'CONFIRMED';
                    const canCancel = order.status === 'PENDING' || order.status === 'CONFIRMED';
                    const isUpdating = updatingOrderId === order.id;
                    const isExpanded = expandedOrderId === order.id;

                    return (
                      <Fragment key={order.id}>
                        <tr className="hover:bg-slate-50/70">
                          <td className="px-2 py-2.5">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-label={isExpanded ? 'Collapse order details' : 'Expand order details'}
                              onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                              className="rounded p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-900"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                            {order.orderNumber}
                          </td>
                          <td className="px-4 py-2.5 text-slate-600">{order.user.email}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-700">
                            {order.items.map((i) => `${i.skuSnapshot} ×${i.quantity}`).join(', ')}
                          </td>
                          <td className="px-4 py-2.5">
                            <OrderStatusBadge status={order.status} />
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                            {formatCents(order.totalCents)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">
                            {formatDateTime(order.createdAt)}
                          </td>
                          {canManage ? (
                            <td className="whitespace-nowrap px-4 py-2.5 text-right">
                              {canFulfill || canCancel ? (
                                <div className="inline-flex items-center gap-1.5">
                                  {canFulfill ? (
                                    <button
                                      type="button"
                                      disabled={isUpdating}
                                      onClick={() => void handleOrderStatusChange(order, 'FULFILLED')}
                                      className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                                    >
                                      Fulfill
                                    </button>
                                  ) : null}
                                  {canCancel ? (
                                    <button
                                      type="button"
                                      disabled={isUpdating}
                                      onClick={() => void handleOrderStatusChange(order, 'CANCELLED')}
                                      className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                                    >
                                      Cancel
                                    </button>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-[11px] text-slate-400">Final</span>
                              )}
                            </td>
                          ) : null}
                        </tr>
                        {isExpanded ? (
                          <tr key={`${order.id}-detail`} className="bg-slate-50/80">
                            <td colSpan={canManage ? 8 : 7} className="px-6 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                                <span>
                                  Requested by <strong>{order.user.name}</strong> ({order.user.role})
                                </span>
                                <span className="font-mono text-slate-500">ID: {order.id}</span>
                              </div>
                              {order.notes ? (
                                <p className="mt-1 text-xs text-slate-700">
                                  <span className="font-medium">Notes:</span> {order.notes}
                                </p>
                              ) : null}
                              <div className="mt-2 overflow-hidden rounded border border-slate-200 bg-white">
                                <table className="min-w-full divide-y divide-slate-100 text-[11px]">
                                  <thead className="bg-slate-50 text-left font-semibold text-slate-500">
                                    <tr>
                                      <th className="px-3 py-1.5">SKU</th>
                                      <th className="px-3 py-1.5">Item</th>
                                      <th className="px-3 py-1.5 text-right">Qty</th>
                                      <th className="px-3 py-1.5 text-right">Unit Price</th>
                                      <th className="px-3 py-1.5 text-right">Line Total</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {order.items.map((item) => (
                                      <tr key={item.id}>
                                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                          {item.skuSnapshot}
                                        </td>
                                        <td className="px-3 py-1.5 text-slate-700">
                                          {item.nameSnapshot}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono">
                                          {item.quantity}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono">
                                          {formatCents(item.unitPriceCents)}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono font-medium">
                                          {formatCents(item.lineTotalCents)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {ordersPagination && ordersPagination.totalPages > 1 ? (
              <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
                <span>
                  Page {ordersPagination.page} of {ordersPagination.totalPages} (
                  {ordersPagination.total} orders)
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={ordersPagination.page <= 1}
                    onClick={() => setOrdersPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={ordersPagination.page >= ordersPagination.totalPages}
                    onClick={() => setOrdersPage((p) => p + 1)}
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
