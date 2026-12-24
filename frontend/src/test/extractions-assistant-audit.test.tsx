import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtractionsPage } from '../pages/ExtractionsPage';
import { AssistantPage } from '../pages/AssistantPage';
import { AuditLogsPage } from '../pages/AuditLogsPage';
import { clearAuthTokens } from '../lib/api';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Extractions, Ops Assistant SSE & Audit Chain Verification UI', () => {
  beforeEach(() => {
    clearAuthTokens(false);
    vi.restoreAllMocks();
  });

  it('displays null extraction fields honestly without fabricating financial data', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        items: [
          {
            id: 'ext-1',
            createdById: 'u-1',
            fileName: 'memo.txt',
            mimeType: 'text/plain',
            sourceText: 'Unstructured memo without invoice details.',
            vendor: null,
            invoiceNumber: null,
            lineItems: [],
            totalAmount: null,
            flags: ['VENDOR_MISSING', 'NO_LINE_ITEMS_FOUND'],
            modelName: 'mock-deterministic-v1',
            isMock: true,
            createdAt: new Date().toISOString(),
            createdBy: { id: 'u-1', name: 'Ops', email: 'ops@opspilot.local' },
          },
        ],
        pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 },
      }),
    );

    render(
      <MemoryRouter>
        <ExtractionsPage />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText('Not detected')).length).toBe(3);
    expect(screen.getByText(/zero synthetic rows generated/i)).toBeInTheDocument();
    expect(screen.getByText('Mock Mode')).toBeInTheDocument();
  });

  it('streams SSE events in AssistantPage and preserves literal underscores in GEMINI_MOCK_MODE', async () => {
    const user = userEvent.setup();
    const sseBody = [
      'event: tool_call\ndata: {"name":"getLowStockProducts","args":{"limit":15}}\n\n',
      'event: tool_result\ndata: {"name":"getLowStockProducts","summary":"Found 1 low-stock SKU(s)"}\n\n',
      'event: token\ndata: {"text":"Low stock: `LOW-01`.\\n_(Simulated response from GEMINI_MOCK_MODE)_"}\n\n',
      'event: done\ndata: {"toolCallsCount":1,"isMock":true}\n\n',
    ].join('');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new TextEncoder().encode(sseBody), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );

    render(
      <MemoryRouter>
        <AssistantPage />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /which skus are currently low on stock/i }));
    expect(await screen.findByText(/Found 1 low-stock SKU/i)).toBeInTheDocument();
    expect(screen.getAllByText('getLowStockProducts').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/GEMINI_MOCK_MODE/)).toBeInTheDocument();
    expect(screen.getByText('Mock Mode')).toBeInTheDocument();
  });

  it('verifies audit hash chain and renders both valid (200) and tampered (409) banners', async () => {
    const user = userEvent.setup();
    let verifyAttempt = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/audit-logs/verify')) {
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          return jsonResponse({
            valid: true,
            totalEvents: 12,
            headHash: 'abcdef1234567890abcdef1234567890',
          });
        }
        return jsonResponse(
          {
            valid: false,
            totalEvents: 12,
            headHash: 'abcdef1234567890abcdef1234567890',
            brokenAtSequence: '2',
            reason: 'Event hash mismatch at sequence 2 (content modified)',
          },
          409,
        );
      }
      return jsonResponse({
        items: [
          {
            id: 'aud-1',
            sequenceNumber: '12',
            actorId: 'u-1',
            actorEmail: 'admin@opspilot.local',
            action: 'ORDER_CREATED',
            entityType: 'Order',
            entityId: 'ord-12345678',
            metadata: { orderNumber: 'OP-123', totalCents: 5000 },
            prevHash: '1111111111111111',
            eventHash: '2222222222222222',
            createdAt: new Date().toISOString(),
          },
        ],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      });
    });

    render(
      <MemoryRouter>
        <AuditLogsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('ORDER_CREATED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /verify hash chain/i }));
    expect(await screen.findByText(/hash chain valid · 12 event\(s\) checked/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /verify hash chain/i }));
    expect(await screen.findByText(/event hash mismatch at sequence 2/i)).toBeInTheDocument();
  });
});
