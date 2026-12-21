import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { OrderStatus, Prisma, PrismaClient, Role } from '@prisma/client';

const prisma = new PrismaClient();

const DEMO_USERS = [
  {
    email: 'admin@opspilot.local',
    name: 'Elena Vance',
    password: 'AdminPass123!',
    role: Role.ADMIN,
  },
  {
    email: 'operator@opspilot.local',
    name: 'Marcus Chen',
    password: 'OperatorPass123!',
    role: Role.OPERATOR,
  },
  {
    email: 'viewer@opspilot.local',
    name: 'Priya Nair',
    password: 'ViewerPass123!',
    role: Role.VIEWER,
  },
] as const;

const SAMPLE_SKUS = [
  {
    sku: 'ACTU-LIN-04',
    name: 'Linear Actuator 24V DC (150mm)',
    description: 'High-torque industrial linear actuator with IP65 housing.',
    unitPriceCents: 12900,
    stock: 4,
    lowStockThreshold: 10,
  },
  {
    sku: 'BEAR-CER-12',
    name: 'Ceramic Ball Bearing 6204-2RS',
    description: 'Low-friction sealed bearing rated for continuous conveyor duty.',
    unitPriceCents: 2450,
    stock: 64,
    lowStockThreshold: 20,
  },
  {
    sku: 'BELT-DRV-08',
    name: 'Kevlar Drive Belt 8mm Pitch',
    description: 'Reinforced timing belt for automated packaging lines.',
    unitPriceCents: 3800,
    stock: 7,
    lowStockThreshold: 12,
  },
  {
    sku: 'CTRL-PLC-02',
    name: 'Compact PLC Module (16 I/O)',
    description: 'DIN-rail programmable controller with Ethernet/IP support.',
    unitPriceCents: 44500,
    stock: 14,
    lowStockThreshold: 5,
  },
  {
    sku: 'FILT-AIR-19',
    name: 'HEPA Intake Filter Cartridge',
    description: 'Cleanroom-grade particulate cartridge, 99.97% at 0.3 micron.',
    unitPriceCents: 5600,
    stock: 29,
    lowStockThreshold: 15,
  },
  {
    sku: 'GASK-VIT-07',
    name: 'Viton Flange Gasket Kit (DN50)',
    description: 'Chemical-resistant elastomer seal set for thermal manifolds.',
    unitPriceCents: 1850,
    stock: 0,
    lowStockThreshold: 15,
  },
  {
    sku: 'PUMP-HYD-03',
    name: 'Hydraulic Gear Pump 18 LPM',
    description: 'Cast-iron compact pump with viton shaft seal.',
    unitPriceCents: 31800,
    stock: 11,
    lowStockThreshold: 8,
  },
  {
    sku: 'SENS-OPT-11',
    name: 'Retroreflective Photo Sensor',
    description: '24V PNP/NPN optical sensor with 4m detection range.',
    unitPriceCents: 6750,
    stock: 38,
    lowStockThreshold: 10,
  },
  {
    sku: 'SERV-MTR-05',
    name: 'Brushless Servo Motor 750W',
    description: 'Closed-loop AC servo motor with 23-bit absolute encoder.',
    unitPriceCents: 59000,
    stock: 5,
    lowStockThreshold: 6,
  },
  {
    sku: 'VALV-BRZ-01',
    name: 'Bronze Solenoid Valve 3/4"',
    description: 'Normally closed brass/bronze process control valve.',
    unitPriceCents: 8400,
    stock: 22,
    lowStockThreshold: 10,
  },
] as const;

async function main(): Promise<void> {
  console.log('[seed] Seeding Operations Pilot database...');

  const usersByEmail = new Map<string, { id: string; email: string; role: Role }>();
  for (const spec of DEMO_USERS) {
    const existing = await prisma.user.findUnique({
      where: { email: spec.email },
      select: { id: true, email: true, role: true },
    });
    if (existing) {
      const updated = await prisma.user.update({
        where: { id: existing.id },
        data: { name: spec.name, role: spec.role },
        select: { id: true, email: true, role: true },
      });
      usersByEmail.set(updated.email, updated);
      continue;
    }

    const passwordHash = await bcrypt.hash(spec.password, 12);
    const created = await prisma.user.create({
      data: {
        email: spec.email,
        name: spec.name,
        passwordHash,
        role: spec.role,
      },
      select: { id: true, email: true, role: true },
    });
    usersByEmail.set(created.email, created);
  }

  const productsBySku = new Map<
    string,
    { id: string; sku: string; name: string; unitPriceCents: number }
  >();
  for (const skuData of SAMPLE_SKUS) {
    const product = await prisma.product.upsert({
      where: { sku: skuData.sku },
      update: {},
      create: skuData,
      select: { id: true, sku: true, name: true, unitPriceCents: true },
    });
    productsBySku.set(product.sku, product);
  }

  const admin = usersByEmail.get('admin@opspilot.local');
  const operator = usersByEmail.get('operator@opspilot.local');
  const viewer = usersByEmail.get('viewer@opspilot.local');
  if (!admin || !operator || !viewer) {
    throw new Error('Failed to resolve seeded demo users');
  }

  const seedOrders = [
    {
      orderNumber: 'OP-20261201-DEMO01',
      user: operator,
      status: OrderStatus.FULFILLED,
      notes: 'Quarterly maintenance kit for Line B',
      items: [
        { sku: 'BEAR-CER-12', quantity: 6 },
        { sku: 'VALV-BRZ-01', quantity: 2 },
      ],
    },
    {
      orderNumber: 'OP-20261210-DEMO02',
      user: admin,
      status: OrderStatus.CONFIRMED,
      notes: 'Controller spares for Cell 4 upgrade',
      items: [
        { sku: 'CTRL-PLC-02', quantity: 1 },
        { sku: 'SENS-OPT-11', quantity: 4 },
      ],
    },
    {
      orderNumber: 'OP-20261218-DEMO03',
      user: viewer,
      status: OrderStatus.CONFIRMED,
      notes: 'Replacement intake filters for Lab 2',
      items: [{ sku: 'FILT-AIR-19', quantity: 3 }],
    },
  ];

  for (const spec of seedOrders) {
    const existing = await prisma.order.findUnique({ where: { orderNumber: spec.orderNumber } });
    if (existing) {
      continue;
    }

    const orderItems = spec.items.map((item) => {
      const product = productsBySku.get(item.sku);
      if (!product) {
        throw new Error(`Missing seeded SKU: ${item.sku}`);
      }
      return {
        productId: product.id,
        skuSnapshot: product.sku,
        nameSnapshot: product.name,
        quantity: item.quantity,
        unitPriceCents: product.unitPriceCents,
        lineTotalCents: product.unitPriceCents * item.quantity,
      };
    });

    const totalCents = orderItems.reduce((sum, i) => sum + i.lineTotalCents, 0);

    const created = await prisma.order.create({
      data: {
        orderNumber: spec.orderNumber,
        userId: spec.user.id,
        status: spec.status,
        totalCents,
        notes: spec.notes,
        items: { create: orderItems },
      },
    });

    await prisma.auditLog.create({
      data: {
        actorId: spec.user.id,
        actorEmail: spec.user.email,
        action: 'ORDER_CREATED',
        entityType: 'Order',
        entityId: created.id,
        metadata: {
          orderNumber: created.orderNumber,
          totalCents: created.totalCents,
          seeded: true,
        },
      },
    });
  }

  const existingExtractionCount = await prisma.documentExtraction.count();
  if (existingExtractionCount === 0) {
    const sampleExtraction = await prisma.documentExtraction.create({
      data: {
        createdById: operator.id,
        fileName: 'PO-2026-8841-apex-motion.txt',
        mimeType: 'text/plain',
        sourceText: [
          'Vendor: Apex Motion Components LLC',
          'Invoice #: INV-2026-8841',
          'Terms: Net 30 | RUSH shipping requested',
          'Line Items:',
          '- ACTU-LIN-04  Linear Actuator 24V  Qty: 8  $129.00',
          '- BELT-DRV-08  Kevlar Drive Belt    Qty: 15 $38.00',
          'Total Amount: $1602.00',
        ].join('\n'),
        vendor: 'Apex Motion Components LLC',
        invoiceNumber: 'INV-2026-8841',
        lineItems: [
          { sku: 'ACTU-LIN-04', qty: 8, unitPrice: 129.0 },
          { sku: 'BELT-DRV-08', qty: 15, unitPrice: 38.0 },
        ] as Prisma.InputJsonValue,
        totalAmount: new Prisma.Decimal('1602.00'),
        flags: ['EXPEDITED_SHIPPING_REQUESTED'],
        modelName: 'mock-deterministic-v1',
        isMock: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorId: operator.id,
        actorEmail: operator.email,
        action: 'DOCUMENT_EXTRACTED',
        entityType: 'DocumentExtraction',
        entityId: sampleExtraction.id,
        metadata: {
          vendor: sampleExtraction.vendor,
          invoiceNumber: sampleExtraction.invoiceNumber,
          totalAmount: 1602,
          seeded: true,
        },
      },
    });
  }

  const stockAuditExists = await prisma.auditLog.findFirst({
    where: { action: 'STOCK_ADJUSTED' },
  });
  if (!stockAuditExists) {
    const actuator = productsBySku.get('ACTU-LIN-04');
    if (actuator) {
      await prisma.auditLog.create({
        data: {
          actorId: admin.id,
          actorEmail: admin.email,
          action: 'STOCK_ADJUSTED',
          entityType: 'Product',
          entityId: actuator.id,
          metadata: {
            sku: actuator.sku,
            previousStock: 10,
            delta: -6,
            newStock: 4,
            reason: 'Cycle count correction — Bay 3 shelf B',
            seeded: true,
          },
        },
      });
    }
  }

  console.log('[seed] Done.');
  console.log('  Demo credentials:');
  console.log('    ADMIN:    admin@opspilot.local / AdminPass123!');
  console.log('    OPERATOR: operator@opspilot.local / OperatorPass123!');
  console.log('    VIEWER:   viewer@opspilot.local / ViewerPass123!');
}

main()
  .catch((err) => {
    console.error('[seed] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
