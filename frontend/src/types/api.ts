export type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER';
export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'FULFILLED' | 'CANCELLED';

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
  csrfToken: string;
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  unitPriceCents: number;
  stock: number;
  lowStockThreshold: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface InventorySummary {
  totalSkus: number;
  lowStockCount: number;
  outOfStockCount: number;
  totalValueCents: number;
}

export interface ProductsListResponse {
  items: Product[];
  pagination: Pagination;
  summary: InventorySummary;
}

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  skuSnapshot: string;
  nameSnapshot: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface Order {
  id: string;
  orderNumber: string;
  userId: string;
  status: OrderStatus;
  totalCents: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItem[];
  user: {
    id: string;
    email: string;
    name: string;
    role: Role;
  };
}

export interface OrdersListResponse {
  items: Order[];
  pagination: Pagination;
}

export interface ExtractedLineItem {
  sku: string;
  qty: number;
  unitPrice: number;
}

export interface DocumentExtraction {
  id: string;
  createdById: string;
  fileName: string | null;
  mimeType: string | null;
  sourceText: string;
  vendor: string | null;
  invoiceNumber: string | null;
  lineItems: ExtractedLineItem[];
  totalAmount: number | null;
  flags: string[];
  modelName: string;
  isMock: boolean;
  createdAt: string;
  createdBy: {
    id: string;
    email: string;
    name: string;
    role: Role;
  };
}

export interface ExtractionsListResponse {
  items: DocumentExtraction[];
  pagination: Pagination;
}

export interface AuditLogEntry {
  id: string;
  sequenceNumber: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  prevHash: string;
  eventHash: string;
  createdAt: string;
}

export interface AuditChainVerificationResponse {
  valid: boolean;
  totalEvents: number;
  headHash: string;
  brokenAtSequence?: string;
  reason?: string;
}

export interface AuditLogsListResponse {
  items: AuditLogEntry[];
  pagination: Pagination;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  mockAiMode: boolean;
  timestamp: string;
}
