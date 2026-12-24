import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { DbClient } from './product.repository.js';

const extractionSelect = {
  id: true,
  createdById: true,
  fileName: true,
  mimeType: true,
  sourceText: true,
  vendor: true,
  invoiceNumber: true,
  lineItems: true,
  totalAmount: true,
  flags: true,
  modelName: true,
  isMock: true,
  createdAt: true,
  createdBy: {
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
    },
  },
} as const;

export const extractionRepository = {
  create(
    data: {
      createdById: string;
      fileName?: string;
      mimeType?: string;
      sourceText: string;
      vendor: string | null;
      invoiceNumber: string | null;
      lineItems: Prisma.InputJsonValue;
      totalAmount: Prisma.Decimal | null;
      flags: string[];
      modelName: string;
      isMock: boolean;
    },
    db: DbClient = prisma,
  ) {
    return db.documentExtraction.create({
      data,
      select: extractionSelect,
    });
  },

  findById(id: string) {
    return prisma.documentExtraction.findUnique({
      where: { id },
      select: extractionSelect,
    });
  },

  async findManyPaginated(params: {
    page: number;
    pageSize: number;
    createdById?: string;
  }) {
    const where: Prisma.DocumentExtractionWhereInput = params.createdById
      ? { createdById: params.createdById }
      : {};

    const [items, total] = await Promise.all([
      prisma.documentExtraction.findMany({
        where,
        select: extractionSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
      }),
      prisma.documentExtraction.count({ where }),
    ]);

    return { items, total };
  },
};
