import { prisma } from '../lib/prisma.js';
import { Prisma, Role } from '@prisma/client';
import { Type, type Content, type FunctionDeclaration } from '@google/genai';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { geminiGateway } from '../lib/gemini.js';
import { productRepository } from '../repositories/product.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { auditRepository } from '../repositories/audit.repository.js';
import { extractionRepository } from '../repositories/extraction.repository.js';
import {
  documentExtractionOutputSchema,
  getLowStockToolArgsSchema,
  getOrderStatusToolArgsSchema,
  getRecentAuditLogsToolArgsSchema,
  type DocumentExtractionOutput,
  type ListExtractionsQuery,
  type OpsAssistantRequest,
} from '../validators/ai.validator.js';
import type { AuthUser } from '../types/express.js';

const DOCUMENT_EXTRACTION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    vendor: { type: 'string', description: 'Vendor or supplier company name.' },
    invoiceNumber: { type: 'string', description: 'Invoice or purchase order reference number.' },
    lineItems: {
      type: 'array',
      description: 'Extracted line items from the document.',
      items: {
        type: 'object',
        properties: {
          sku: { type: 'string', description: 'SKU or item code.' },
          qty: { type: 'integer', description: 'Positive integer quantity.' },
          unitPrice: { type: 'number', description: 'Unit price in decimal dollars.' },
        },
        required: ['sku', 'qty', 'unitPrice'],
      },
    },
    totalAmount: { type: 'number', description: 'Total invoice amount in decimal dollars.' },
    flags: {
      type: 'array',
      description: 'Risk or anomaly flags (e.g., rush order, missing tax ID, total mismatch).',
      items: { type: 'string' },
    },
  },
  required: ['vendor', 'invoiceNumber', 'lineItems', 'totalAmount', 'flags'],
};

const EXTRACTION_SYSTEM_INSTRUCTION = `You are an operations invoice and purchase-order parser.
Extract structured data strictly matching the provided JSON schema.
Never invent line items not present in the source text.
Flag notable anomalies such as urgent/rush shipping, missing invoice numbers, unusual discounts, or arithmetic mismatches.`;

const ASSISTANT_SYSTEM_INSTRUCTION = `You are Operations Pilot Assistant, a concise, read-only warehouse operations assistant.
You may only inspect data through the allowlisted read-only tools provided.
Never claim to have modified inventory, orders, or audit logs.
Always cite concrete SKUs, order numbers, and exact quantities returned by the tools.
If a tool returns a FORBIDDEN error, explain that the user's current role does not permit viewing that data.`;

// Strict allowlist of read-only Gemini tool declarations.
const ALLOWED_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'getLowStockProducts',
    description: 'List inventory SKUs whose stock is at or below a threshold (or each SKU lowStockThreshold when omitted).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threshold: {
          type: Type.INTEGER,
          description: 'Optional stock ceiling; omit to use each SKU lowStockThreshold.',
        },
        limit: {
          type: Type.INTEGER,
          description: 'Maximum number of SKUs to return (1-50).',
        },
      },
    },
  },
  {
    name: 'getOrderStatus',
    description: 'Look up status, total, and line items for an order by orderNumber (e.g., OP-20260101-AB12CD) or UUID orderId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderNumber: {
          type: Type.STRING,
          description: 'Human-readable order number.',
        },
        orderId: {
          type: Type.STRING,
          description: 'UUID of the order.',
        },
      },
    },
  },
  {
    name: 'getRecentAuditLogs',
    description: 'Read recent immutable audit log events. Restricted to ADMIN and OPERATOR roles.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: {
          type: Type.INTEGER,
          description: 'Number of events to return (1-50).',
        },
        action: {
          type: Type.STRING,
          description: 'Optional exact action filter (e.g., ORDER_CREATED, STOCK_ADJUSTED).',
        },
        entityType: {
          type: Type.STRING,
          description: 'Optional entity filter (e.g., Order, Product, DocumentExtraction).',
        },
      },
    },
  },
];

type ToolName = 'getLowStockProducts' | 'getOrderStatus' | 'getRecentAuditLogs';

interface ToolExecutionResult {
  summary: string;
  payload: Record<string, unknown>;
}

const MAX_TOOL_ITERATIONS = 5;

function isAllowedToolName(name: string): name is ToolName {
  return (
    name === 'getLowStockProducts' ||
    name === 'getOrderStatus' ||
    name === 'getRecentAuditLogs'
  );
}

/**
 * Executes an allowlisted read-only tool with strict Zod argument validation
 * and RBAC enforcement so the LLM can never act as a confused deputy or bypass
 * record-level ownership rules.
 */
async function executeAllowlistedTool(
  name: string,
  rawArgs: unknown,
  actor: AuthUser,
): Promise<ToolExecutionResult> {
  if (!isAllowedToolName(name)) {
    return {
      summary: `Blocked disallowed tool: ${name}`,
      payload: { error: `Tool "${name}" is not in the read-only allowlist.` },
    };
  }

  if (name === 'getLowStockProducts') {
    const parsed = getLowStockToolArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return {
        summary: 'Invalid arguments for getLowStockProducts',
        payload: { error: 'Invalid tool arguments', issues: parsed.error.issues },
      };
    }

    const rows = await productRepository.findLowStock(parsed.data);
    const products = rows.map((row) => ({
      sku: row.sku,
      name: row.name,
      stock: row.stock,
      lowStockThreshold: row.lowStockThreshold,
      unitPriceDollars: Number((row.unitPriceCents / 100).toFixed(2)),
    }));
    return {
      summary: `Found ${products.length} low-stock SKU(s)`,
      payload: { count: products.length, products },
    };
  }

  if (name === 'getOrderStatus') {
    const parsed = getOrderStatusToolArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return {
        summary: 'Invalid arguments for getOrderStatus',
        payload: { error: 'Invalid tool arguments', issues: parsed.error.issues },
      };
    }

    const { orderId, orderNumber } = parsed.data;
    if (!orderId && !orderNumber) {
      const recent = await orderRepository.findManyPaginated({
        page: 1,
        pageSize: 5,
        userId: actor.role === Role.VIEWER ? actor.id : undefined,
      });
      return {
        summary: `Returned ${recent.items.length} recent accessible order(s)`,
        payload: {
          orders: recent.items.map((o) => ({
            orderNumber: o.orderNumber,
            status: o.status,
            totalDollars: Number((o.totalCents / 100).toFixed(2)),
            itemCount: o.items.length,
            createdAt: o.createdAt.toISOString(),
          })),
        },
      };
    }

    const order = orderId
      ? await orderRepository.findById(orderId)
      : await orderRepository.findByOrderNumber((orderNumber ?? '').toUpperCase());

    if (!order) {
      return {
        summary: 'Order not found',
        payload: { found: false, orderNumber: orderNumber ?? null, orderId: orderId ?? null },
      };
    }

    // Enforce the exact same IDOR ownership check inside the AI tool path.
    if (actor.role === Role.VIEWER && order.userId !== actor.id) {
      return {
        summary: 'Access denied to another user order',
        payload: {
          error: 'FORBIDDEN: VIEWER role can only inspect orders they created.',
        },
      };
    }

    return {
      summary: `Order ${order.orderNumber} is ${order.status}`,
      payload: {
        found: true,
        orderNumber: order.orderNumber,
        status: order.status,
        totalDollars: Number((order.totalCents / 100).toFixed(2)),
        items: order.items.map((i) => ({
          sku: i.skuSnapshot,
          name: i.nameSnapshot,
          quantity: i.quantity,
          unitPriceDollars: Number((i.unitPriceCents / 100).toFixed(2)),
        })),
        createdAt: order.createdAt.toISOString(),
      },
    };
  }

  // getRecentAuditLogs
  if (actor.role === Role.VIEWER) {
    return {
      summary: 'Access denied to audit logs for VIEWER role',
      payload: {
        error: 'FORBIDDEN: VIEWER role is not authorized to read audit logs.',
      },
    };
  }

  const parsed = getRecentAuditLogsToolArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      summary: 'Invalid arguments for getRecentAuditLogs',
      payload: { error: 'Invalid tool arguments', issues: parsed.error.issues },
    };
  }

  const logs = await auditRepository.findRecent(parsed.data);
  return {
    summary: `Fetched ${logs.length} recent audit event(s)`,
    payload: {
      count: logs.length,
      logs: logs.map((l) => ({
        action: l.action,
        entityType: l.entityType,
        entityId: l.entityId,
        actorEmail: l.actorEmail,
        createdAt: l.createdAt.toISOString(),
      })),
    },
  };
}

/**
 * Deterministic parser used when GEMINI_MOCK_MODE=true so local development,
 * demos, and CI tests work cleanly without requiring a live API key.
 */
export function buildMockExtractionJson(sourceText: string): string {
  const vendorMatch = /(?:^|[\r\n])\s*(?:vendor|supplier|from)\s*[:\-]\s*(.+)/i.exec(sourceText);
  const invoiceMatch =
    /(?:invoice|po|purchase\s*order)\s*(?:(?:#|no\.?|number)\s*[:\-]?\s*|[:\-]\s*)([A-Z0-9][A-Z0-9\-/]{2,32})/i.exec(
      sourceText,
    );

  const lineItems: Array<{ sku: string; qty: number; unitPrice: number }> = [];
  // Matches 2-part and multi-segment SKUs (e.g. SKU-01, ACTU-LIN-04, BEAR-CER-12).
  const lineRegex =
    /\b([A-Z]{2,8}(?:-[A-Z0-9]{1,8})+)\b[^\n\r]{0,60}?\b(?:qty|quantity|x)?\s*[:=]?\s*(\d{1,5})\b[^\n\r]{0,30}?\$\s*(\d+(?:\.\d{1,2})?)/gi;

  for (const match of sourceText.matchAll(lineRegex)) {
    const sku = match[1]?.toUpperCase();
    const qty = Number(match[2]);
    const unitPrice = Number(match[3]);
    if (sku && Number.isInteger(qty) && qty > 0 && Number.isFinite(unitPrice)) {
      lineItems.push({ sku, qty, unitPrice });
    }
  }

  if (lineItems.length === 0) {
    lineItems.push({ sku: 'SKU-GEN-001', qty: 1, unitPrice: 99.0 });
  }

  const computedTotal = Number(
    lineItems.reduce((sum, item) => sum + item.qty * item.unitPrice, 0).toFixed(2),
  );
  // Word boundary prevents matching "Subtotal" before "Total Amount".
  const totalMatch =
    /\b(?:grand\s+total|total\s+amount|total)\b\s*[:\-]?\s*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i.exec(
      sourceText,
    );
  const parsedTotal = totalMatch?.[1]
    ? Number(totalMatch[1].replaceAll(',', ''))
    : computedTotal;

  const flags: string[] = [];
  if (/rush|urgent|expedit/i.test(sourceText)) {
    flags.push('EXPEDITED_SHIPPING_REQUESTED');
  }
  if (!invoiceMatch) {
    flags.push('INVOICE_NUMBER_INFERRED');
  }
  if (Math.abs(parsedTotal - computedTotal) > 0.02) {
    flags.push(
      `TOTAL_MISMATCH: stated ${parsedTotal.toFixed(2)} vs line items ${computedTotal.toFixed(2)}`,
    );
  }

  return JSON.stringify({
    vendor: vendorMatch?.[1]?.trim().slice(0, 120) || 'Mock Industrial Supply Co.',
    invoiceNumber: invoiceMatch?.[1]?.trim() || 'MOCK-INV-1001',
    lineItems,
    totalAmount: parsedTotal,
    flags,
  });
}

function appendDeterministicFlags(data: DocumentExtractionOutput): DocumentExtractionOutput {
  const computedSum = Number(
    data.lineItems.reduce((sum, item) => sum + item.qty * item.unitPrice, 0).toFixed(2),
  );
  const flags = [...data.flags];
  const mismatchAlreadyFlagged = flags.some((f) => f.toUpperCase().includes('TOTAL_MISMATCH'));
  if (!mismatchAlreadyFlagged && Math.abs(data.totalAmount - computedSum) > 0.02) {
    flags.push(
      `TOTAL_MISMATCH: stated ${data.totalAmount.toFixed(2)} vs line items sum ${computedSum.toFixed(2)}`,
    );
  }
  return { ...data, flags };
}

export interface AssistantStreamCallbacks {
  onToolCall: (event: { name: string; args: Record<string, unknown> }) => void;
  onToolResult: (event: { name: string; summary: string }) => void;
  onToken: (text: string) => void;
  onDone: (event: { toolCallsCount: number; isMock: boolean }) => void;
}

export const aiService = {
  async extractDocument(
    params: {
      sourceText: string;
      fileName?: string;
      mimeType?: string;
    },
    actor: AuthUser,
  ) {
    const isMock = env.GEMINI_MOCK_MODE;
    const rawJsonText = isMock
      ? buildMockExtractionJson(params.sourceText)
      : await geminiGateway.generateStructuredJson({
          prompt: `Extract structured fields from this operations document:\n\n${params.sourceText}`,
          systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
          responseJsonSchema: DOCUMENT_EXTRACTION_JSON_SCHEMA,
        });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJsonText);
    } catch {
      throw new AppError(
        502,
        'AI_INVALID_OUTPUT',
        'AI returned non-JSON content for document extraction',
      );
    }

    const validated = documentExtractionOutputSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new AppError(
        502,
        'AI_INVALID_OUTPUT',
        'AI extraction output failed schema validation',
        validated.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }

    const finalOutput = appendDeterministicFlags(validated.data);
    const modelName = isMock ? 'mock-deterministic-v1' : env.GEMINI_MODEL;

    const record = await prisma.$transaction(async (tx) => {
      const created = await extractionRepository.create(
        {
          createdById: actor.id,
          fileName: params.fileName,
          mimeType: params.mimeType,
          sourceText: params.sourceText,
          vendor: finalOutput.vendor,
          invoiceNumber: finalOutput.invoiceNumber,
          lineItems: finalOutput.lineItems as Prisma.InputJsonValue,
          totalAmount: new Prisma.Decimal(finalOutput.totalAmount.toFixed(2)),
          flags: finalOutput.flags,
          modelName,
          isMock,
        },
        tx,
      );

      await auditRepository.create(
        {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'DOCUMENT_EXTRACTED',
          entityType: 'DocumentExtraction',
          entityId: created.id,
          metadata: {
            vendor: created.vendor,
            invoiceNumber: created.invoiceNumber,
            lineItemCount: finalOutput.lineItems.length,
            totalAmount: finalOutput.totalAmount,
            isMock,
          },
        },
        tx,
      );

      return created;
    });

    return {
      ...record,
      totalAmount: Number(record.totalAmount),
      lineItems: finalOutput.lineItems,
    };
  },

  async listExtractions(query: ListExtractionsQuery, actor: AuthUser) {
    const createdById = actor.role === Role.VIEWER ? actor.id : undefined;
    const { items, total } = await extractionRepository.findManyPaginated({
      page: query.page,
      pageSize: query.pageSize,
      createdById,
    });

    return {
      items: items.map((item) => ({
        ...item,
        totalAmount: Number(item.totalAmount),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  },

  async getExtractionById(id: string, actor: AuthUser) {
    const record = await extractionRepository.findById(id);
    if (!record) {
      throw new AppError(404, 'NOT_FOUND', 'Document extraction not found');
    }
    if (actor.role === Role.VIEWER && record.createdById !== actor.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this extraction');
    }
    return {
      ...record,
      totalAmount: Number(record.totalAmount),
    };
  },

  async runOpsAssistantStream(
    input: OpsAssistantRequest,
    actor: AuthUser,
    callbacks: AssistantStreamCallbacks,
    signal?: AbortSignal,
  ): Promise<void> {
    if (env.GEMINI_MOCK_MODE) {
      await runMockAssistantLoop(input.message, actor, callbacks, signal);
      return;
    }

    const contents: Content[] = [
      ...input.history.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      { role: 'user', parts: [{ text: input.message }] },
    ];

    let toolCallsCount = 0;

    for (let step = 0; step < MAX_TOOL_ITERATIONS; step++) {
      if (signal?.aborted) {
        return;
      }

      const turn = await geminiGateway.runAssistantToolTurn({
        contents,
        systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
        functionDeclarations: ALLOWED_TOOL_DECLARATIONS,
        signal,
      });

      if (turn.functionCalls.length === 0) {
        // Reuse the response text when Gemini already produced a final answer
        // instead of issuing a redundant second generateContentStream call.
        if (turn.text.trim().length > 0) {
          const chunks = turn.text.match(/\S+\s*|\n+/g) ?? [turn.text];
          for (const chunk of chunks) {
            if (signal?.aborted) {
              return;
            }
            callbacks.onToken(chunk);
          }
        } else {
          await geminiGateway.streamAssistantFinalResponse({
            contents,
            systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
            onChunk: callbacks.onToken,
            signal,
          });
        }
        callbacks.onDone({ toolCallsCount, isMock: false });
        return;
      }

      contents.push(
        turn.modelContent ?? {
          role: 'model',
          parts: turn.functionCalls.map((fc) => ({ functionCall: fc })),
        },
      );

      const responseParts: Array<{
        functionResponse: { name: string; response: Record<string, unknown> };
      }> = [];

      for (const call of turn.functionCalls) {
        const toolName = call.name ?? 'unknown';
        const args = (call.args ?? {}) as Record<string, unknown>;
        toolCallsCount += 1;

        callbacks.onToolCall({ name: toolName, args });
        const result = await executeAllowlistedTool(toolName, args, actor);
        callbacks.onToolResult({ name: toolName, summary: result.summary });

        responseParts.push({
          functionResponse: {
            name: toolName,
            response: result.payload,
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    // Safety cap reached: synthesize a concise final answer without further tool calls.
    await geminiGateway.streamAssistantFinalResponse({
      contents: [
        ...contents,
        {
          role: 'user',
          parts: [
            {
              text: 'Summarize the findings using only the tool results gathered so far. Do not request more tools.',
            },
          ],
        },
      ],
      systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
      onChunk: callbacks.onToken,
      signal,
    });
    callbacks.onDone({ toolCallsCount, isMock: false });
  },
};

async function runMockAssistantLoop(
  message: string,
  actor: AuthUser,
  callbacks: AssistantStreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const lower = message.toLowerCase();
  const sections: string[] = [];
  let toolCallsCount = 0;

  const wantsLowStock =
    lower.includes('low') ||
    lower.includes('stock') ||
    lower.includes('inventory') ||
    lower.includes('sku') ||
    lower.includes('reorder');
  const orderNumberMatch = /\b(OP-\d{8}-[A-Z0-9]{6,8})\b/i.exec(message);
  const wantsOrder = Boolean(orderNumberMatch) || lower.includes('order');
  const wantsAudit =
    lower.includes('audit') || lower.includes('log') || lower.includes('activity');

  const runLowStock = wantsLowStock || (!wantsOrder && !wantsAudit);

  if (runLowStock) {
    const args = { limit: 15 };
    toolCallsCount += 1;
    callbacks.onToolCall({ name: 'getLowStockProducts', args });
    const res = await executeAllowlistedTool('getLowStockProducts', args, actor);
    callbacks.onToolResult({ name: 'getLowStockProducts', summary: res.summary });

    const products = (res.payload.products ?? []) as Array<{
      sku: string;
      name: string;
      stock: number;
      lowStockThreshold: number;
    }>;

    if (products.length === 0) {
      sections.push('**Low Stock Check:** All SKUs are currently above their reorder thresholds.');
    } else {
      const lines = products.map(
        (p) => `- \`${p.sku}\` (${p.name}): **${p.stock}** in stock (threshold: ${p.lowStockThreshold})`,
      );
      sections.push(`**Low Stock SKUs (${products.length}):**\n${lines.join('\n')}`);
    }
  }

  if (wantsOrder) {
    const args = orderNumberMatch?.[1]
      ? { orderNumber: orderNumberMatch[1].toUpperCase() }
      : {};
    toolCallsCount += 1;
    callbacks.onToolCall({ name: 'getOrderStatus', args });
    const res = await executeAllowlistedTool('getOrderStatus', args, actor);
    callbacks.onToolResult({ name: 'getOrderStatus', summary: res.summary });

    if (res.payload.error) {
      sections.push(`**Order Lookup:** ${String(res.payload.error)}`);
    } else if (res.payload.found === true) {
      sections.push(
        `**Order ${String(res.payload.orderNumber)}:** Status is **${String(res.payload.status)}**, total **$${Number(res.payload.totalDollars).toFixed(2)}**.`,
      );
    } else if (Array.isArray(res.payload.orders)) {
      const orders = res.payload.orders as Array<{
        orderNumber: string;
        status: string;
        totalDollars: number;
      }>;
      if (orders.length === 0) {
        sections.push('**Recent Orders:** No accessible orders found.');
      } else {
        const lines = orders.map(
          (o) => `- \`${o.orderNumber}\`: **${o.status}** ($${o.totalDollars.toFixed(2)})`,
        );
        sections.push(`**Recent Accessible Orders:**\n${lines.join('\n')}`);
      }
    } else {
      sections.push(`**Order Lookup:** No order matched ${orderNumberMatch?.[1] ?? 'your query'}.`);
    }
  }

  if (wantsAudit) {
    const args = { limit: 8 };
    toolCallsCount += 1;
    callbacks.onToolCall({ name: 'getRecentAuditLogs', args });
    const res = await executeAllowlistedTool('getRecentAuditLogs', args, actor);
    callbacks.onToolResult({ name: 'getRecentAuditLogs', summary: res.summary });

    if (res.payload.error) {
      sections.push(`**Audit Logs:** ${String(res.payload.error)}`);
    } else {
      const logs = (res.payload.logs ?? []) as Array<{
        action: string;
        entityType: string;
        actorEmail: string;
      }>;
      if (logs.length === 0) {
        sections.push('**Recent Audit Logs:** No audit entries recorded yet.');
      } else {
        const lines = logs.map((l) => `- \`${l.action}\` on ${l.entityType} by ${l.actorEmail}`);
        sections.push(`**Recent Audit Events (${logs.length}):**\n${lines.join('\n')}`);
      }
    }
  }

  const fullResponse = `${sections.join('\n\n')}\n\n_(Simulated response from GEMINI_MOCK_MODE using live PostgreSQL read-only tools.)_`;

  // Stream word chunks to mirror real SSE token delivery in the UI.
  const chunks = fullResponse.match(/\S+\s*|\n+/g) ?? [fullResponse];
  for (const chunk of chunks) {
    if (signal?.aborted) {
      return;
    }
    callbacks.onToken(chunk);
    await new Promise((resolve) => setTimeout(resolve, 12));
  }

  callbacks.onDone({ toolCallsCount, isMock: true });
}
