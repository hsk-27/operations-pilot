import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { InventoryPage } from '../pages/InventoryPage';
import { clearAuthTokens } from '../lib/api';

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

const SAMPLE_PRODUCT = {
  id: 'prod-1',
  sku: 'VALVE-HYD-01',
  name: 'Hydraulic Valve',
  description: 'High pressure valve',
  unitPriceCents: 12500,
  stock: 4,
  lowStockThreshold: 10,
  version: 2,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe('InventoryPage RBAC, Stock Adjustment & Checkout', () => {
  beforeEach(() => {
    clearAuthTokens(false);
    vi.restoreAllMocks();
  });

  function setupAuthedFetch(
    role: 'VIEWER' | 'OPERATOR',
    extraHandler?: (url: string, init?: RequestInit) => Response | null,
  ) {
    document.cookie = 'opspilot_csrf=test-csrf; path=/';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (extraHandler) {
        const handled = extraHandler(url, init);
        if (handled) return handled;
      }
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse({
          user: {
            id: 'u-1',
            email: `${role.toLowerCase()}@opspilot.local`,
            name: role,
            role,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          accessToken: 'tok-1',
          csrfToken: 'test-csrf',
        });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: 'u-1',
            email: `${role.toLowerCase()}@opspilot.local`,
            name: role,
            role,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        });
      }
      if (url.includes('/api/products')) {
        return jsonResponse({
          items: [SAMPLE_PRODUCT],
          pagination: { page: 1, pageSize: 8, total: 1, totalPages: 1 },
          summary: {
            totalSkus: 1,
            lowStockCount: 1,
            outOfStockCount: 0,
            totalValueCents: 50000,
          },
        });
      }
      if (url.includes('/api/orders')) {
        return jsonResponse({
          items: [],
          pagination: { page: 1, pageSize: 8, total: 0, totalPages: 1 },
        });
      }
      return jsonResponse({}, 404);
    });
  }

  it('hides stock adjustment and New SKU controls for VIEWER role', async () => {
    setupAuthedFetch('VIEWER');
    render(
      <MemoryRouter>
        <AuthProvider>
          <InventoryPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('VALVE-HYD-01')).toBeInTheDocument();
    expect(screen.getByText(/read-only stock view/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new sku/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^stock$/i })).not.toBeInTheDocument();
  });

  it('allows OPERATOR to adjust stock and handles idempotent replay + 409 checkout errors', async () => {
    const user = userEvent.setup();
    let orderAttempts = 0;

    setupAuthedFetch('OPERATOR', (url, init) => {
      if (url.endsWith('/api/products/prod-1/stock') && init?.method === 'PATCH') {
        return jsonResponse({ product: { ...SAMPLE_PRODUCT, stock: 14, version: 3 } });
      }
      if (url.endsWith('/api/orders') && init?.method === 'POST') {
        orderAttempts += 1;
        if (orderAttempts === 1) {
          return jsonResponse(
            {
              error: {
                code: 'INSUFFICIENT_STOCK',
                message: 'Insufficient stock for one or more requested items',
                details: {
                  shortages: [
                    { productId: 'prod-1', sku: 'VALVE-HYD-01', requested: 10, available: 4 },
                  ],
                },
              },
            },
            409,
          );
        }
        return jsonResponse(
          {
            order: {
              id: 'ord-1',
              orderNumber: 'OP-20261223-TEST01',
              userId: 'u-1',
              status: 'CONFIRMED',
              totalCents: 12500,
              notes: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              items: [],
            },
          },
          201,
          orderAttempts === 3 ? { 'Idempotency-Replayed': 'true' } : undefined,
        );
      }
      return null;
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <InventoryPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('VALVE-HYD-01')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^stock$/i }));
    await user.type(screen.getByPlaceholderText(/received shipment/i), 'Dock receipt #44');
    await user.click(screen.getByRole('button', { name: /apply adjustment/i }));
    expect(await screen.findByText(/updated valve-hyd-01 stock to 14/i)).toBeInTheDocument();

    // Add SKU to cart and exercise 409 error -> success -> idempotent replay.
    await user.click(screen.getByRole('button', { name: /^add$/i }));
    await user.click(screen.getByRole('button', { name: /place order/i }));
    expect(await screen.findByText(/INSUFFICIENT_STOCK/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /place order/i }));
    await waitFor(() => {
      expect(screen.getByText(/OP-20261223-TEST01/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /place order/i }));
    expect(await screen.findByText(/replayed/i)).toBeInTheDocument();
  });
});
