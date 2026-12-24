export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Operations Pilot API',
    version: '1.0.0',
    description:
      'Production-structured operations API featuring JWT auth + RBAC, concurrency-safe PostgreSQL order checkout with idempotency keys, Gemini document extraction with Zod runtime validation, and an allowlisted tool-calling SSE ops assistant.',
  },
  servers: [{ url: '/', description: 'Current host' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'INSUFFICIENT_STOCK' },
              message: { type: 'string', example: 'Insufficient stock for one or more requested items' },
              details: { nullable: true },
            },
          },
        },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['ADMIN', 'OPERATOR', 'VIEWER'] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Product: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          sku: { type: 'string', example: 'VALV-BRZ-01' },
          name: { type: 'string' },
          description: { type: 'string', nullable: true },
          unitPriceCents: { type: 'integer', example: 4250 },
          stock: { type: 'integer', example: 18 },
          lowStockThreshold: { type: 'integer', example: 10 },
          version: { type: 'integer', example: 2 },
        },
      },
      Order: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          orderNumber: { type: 'string', example: 'OP-20261221-A1B2C3D4' },
          userId: { type: 'string', format: 'uuid' },
          status: { type: 'string', enum: ['PENDING', 'CONFIRMED', 'FULFILLED', 'CANCELLED'] },
          totalCents: { type: 'integer', example: 8500 },
          notes: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                productId: { type: 'string', format: 'uuid' },
                skuSnapshot: { type: 'string' },
                nameSnapshot: { type: 'string' },
                quantity: { type: 'integer' },
                unitPriceCents: { type: 'integer' },
                lineTotalCents: { type: 'integer' },
              },
            },
          },
        },
      },
      DocumentExtraction: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          vendor: { type: 'string', nullable: true },
          invoiceNumber: { type: 'string', nullable: true },
          lineItems: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sku: { type: 'string' },
                qty: { type: 'integer' },
                unitPrice: { type: 'number' },
              },
            },
          },
          totalAmount: { type: 'number', nullable: true },
          flags: { type: 'array', items: { type: 'string' } },
          modelName: { type: 'string' },
          isMock: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Health check including PostgreSQL connectivity',
        responses: {
          '200': { description: 'Healthy' },
          '503': { description: 'Database unavailable' },
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user (always assigned VIEWER role)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'name', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  name: { type: 'string' },
                  password: { type: 'string', minLength: 8 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'User created with access and refresh tokens' },
          '400': { description: 'Validation error' },
          '409': { description: 'Email already exists' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and receive JWT access + refresh tokens',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authenticated' },
          '401': { description: 'Invalid credentials' },
          '429': { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate HttpOnly refresh cookie and issue a fresh in-memory access token (requires X-CSRF-Token)',
        parameters: [
          {
            name: 'X-CSRF-Token',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Tokens rotated; new HttpOnly refresh cookie set' },
          '401': { description: 'Invalid, expired, or reused refresh token' },
          '403': { description: 'CSRF validation failed' },
          '409': { description: 'Concurrent refresh already rotated session (REFRESH_IN_PROGRESS)' },
          '429': { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        summary: 'Revoke current device session and clear auth cookies (requires X-CSRF-Token)',
        responses: {
          '204': { description: 'Logged out' },
          '401': { description: 'Unauthenticated' },
          '403': { description: 'CSRF validation failed' },
        },
      },
    },
    '/api/auth/logout-all': {
      post: {
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        summary: 'Revoke all active device sessions for the current user and bump tokenVersion',
        responses: {
          '204': { description: 'All sessions revoked' },
          '401': { description: 'Unauthenticated' },
          '403': { description: 'CSRF validation failed' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        summary: 'Get authenticated user profile',
        responses: {
          '200': { description: 'User profile' },
          '401': { description: 'Unauthenticated' },
        },
      },
    },
    '/api/products': {
      get: {
        tags: ['Inventory'],
        security: [{ bearerAuth: [] }],
        summary: 'List inventory SKUs with search, low-stock filter, pagination, and summary stats',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'lowStockOnly', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: { '200': { description: 'Paginated SKU list' } },
      },
      post: {
        tags: ['Inventory'],
        security: [{ bearerAuth: [] }],
        summary: 'Create a new SKU (ADMIN / OPERATOR only)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sku', 'name', 'unitPriceCents', 'stock'],
                properties: {
                  sku: { type: 'string', example: 'PUMP-HYD-09' },
                  name: { type: 'string', example: 'Hydraulic Pump 24 LPM' },
                  description: { type: 'string' },
                  unitPriceCents: { type: 'integer', minimum: 1, example: 29900 },
                  stock: { type: 'integer', minimum: 0, example: 15 },
                  lowStockThreshold: { type: 'integer', minimum: 0, default: 10 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Product created' },
          '400': { description: 'Validation error' },
          '403': { description: 'Forbidden for VIEWER' },
          '409': { description: 'SKU already exists' },
        },
      },
    },
    '/api/products/{id}': {
      get: {
        tags: ['Inventory'],
        security: [{ bearerAuth: [] }],
        summary: 'Get a single inventory SKU by UUID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Product detail' },
          '400': { description: 'Invalid UUID' },
          '404': { description: 'Product not found' },
        },
      },
    },
    '/api/products/{id}/stock': {
      patch: {
        tags: ['Inventory'],
        security: [{ bearerAuth: [] }],
        summary: 'Atomically adjust SKU stock (ADMIN / OPERATOR only)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['delta', 'reason'],
                properties: {
                  delta: { type: 'integer', example: 25 },
                  reason: { type: 'string', example: 'Restock shipment #PO-442' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Stock adjusted' },
          '400': { description: 'Validation error' },
          '403': { description: 'Forbidden for VIEWER' },
          '404': { description: 'Product not found' },
          '409': { description: 'Resulting stock would be negative' },
        },
      },
    },
    '/api/orders': {
      get: {
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        summary: 'List orders (ADMIN/OPERATOR see all; VIEWER sees only own orders)',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['PENDING', 'CONFIRMED', 'FULFILLED', 'CANCELLED'] } },
        ],
        responses: { '200': { description: 'Paginated order list' } },
      },
      post: {
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        summary: 'Concurrency-safe multi-SKU checkout with sorted SKU row locks and Idempotency-Key support',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string', minLength: 8, maxLength: 128 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items'],
                properties: {
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['productId', 'quantity'],
                      properties: {
                        productId: { type: 'string', format: 'uuid' },
                        quantity: { type: 'integer', minimum: 1 },
                      },
                    },
                  },
                  notes: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Order created (or replayed idempotent response with Idempotency-Replayed: true)' },
          '400': { description: 'Validation error' },
          '404': { description: 'Product not found' },
          '409': { description: 'Insufficient stock or Idempotency-Key payload mismatch' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        summary: 'Get order by ID (VIEWER restricted to own orders)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Order detail' },
          '403': { description: 'Forbidden (IDOR guard)' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      patch: {
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        summary: 'Transition order status (ADMIN / OPERATOR only; CANCELLED restores stock atomically)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { type: 'string', enum: ['CONFIRMED', 'FULFILLED', 'CANCELLED'] },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Order status updated' },
          '403': { description: 'Forbidden for VIEWER' },
          '404': { description: 'Order not found' },
          '409': { description: 'Invalid state transition' },
        },
      },
    },
    '/api/ai/extract-document': {
      post: {
        tags: ['AI'],
        security: [{ bearerAuth: [] }],
        summary: 'Extract structured JSON from invoice/PO text or uploaded .txt/.pdf via @google/genai',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string' },
                  fileName: { type: 'string' },
                },
              },
            },
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: {
                  file: { type: 'string', format: 'binary' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Validated extraction persisted' },
          '400': { description: 'Invalid input or unsupported file' },
          '429': { description: 'Rate limit exceeded' },
          '502': { description: 'AI output failed Zod validation or upstream error' },
        },
      },
    },
    '/api/ai/extractions': {
      get: {
        tags: ['AI'],
        security: [{ bearerAuth: [] }],
        summary: 'List document extraction history (scoped by role)',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 10 } },
        ],
        responses: { '200': { description: 'Paginated extraction history' } },
      },
    },
    '/api/ai/extractions/{id}': {
      get: {
        tags: ['AI'],
        security: [{ bearerAuth: [] }],
        summary: 'Get single document extraction by ID (VIEWER restricted to own records)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Extraction detail' },
          '403': { description: 'Forbidden (IDOR guard)' },
          '404': { description: 'Extraction not found' },
        },
      },
    },
    '/api/ai/ops-assistant': {
      post: {
        tags: ['AI'],
        security: [{ bearerAuth: [] }],
        summary: 'Stream Ops Assistant response over Server-Sent Events (SSE) using allowlisted read-only tools',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['message'],
                properties: {
                  message: { type: 'string' },
                  history: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        role: { type: 'string', enum: ['user', 'model'] },
                        text: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'text/event-stream with tool_call, tool_result, token, done, error events' },
          '401': { description: 'Unauthenticated' },
        },
      },
    },
    '/api/audit-logs': {
      get: {
        tags: ['Audit'],
        security: [{ bearerAuth: [] }],
        summary: 'List append-only hash-chained audit logs (ADMIN / OPERATOR only)',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'action', in: 'query', schema: { type: 'string' } },
          { name: 'entityType', in: 'query', schema: { type: 'string' } },
          { name: 'actorEmail', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Paginated audit log entries with sequenceNumber, prevHash, and eventHash' },
          '403': { description: 'Forbidden for VIEWER' },
        },
      },
    },
    '/api/audit-logs/verify': {
      get: {
        tags: ['Audit'],
        security: [{ bearerAuth: [] }],
        summary: 'Verify SHA-256 hash chain continuity and digests across AuditLog',
        responses: {
          '200': { description: 'Audit chain valid' },
          '403': { description: 'Forbidden for VIEWER' },
          '409': { description: 'Audit chain tampering or sequence gap detected' },
        },
      },
    },
  },
} as const;
