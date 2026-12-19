import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  getItemNetWeightKg,
  getOrderNetWeightKg,
  resolveProductBreakdownLabel,
  summarizeProfitAndMargin,
  summarizeSalesOrdersWeight,
} from '@/lib/sales-weight-summary';

const mockPrisma = vi.hoisted(() => ({
  salesOrder: {
    findMany: vi.fn(),
    count: vi.fn(),
  },
  customer: {
    findMany: vi.fn(),
    count: vi.fn(),
    aggregate: vi.fn(),
  },
  rawMaterial: {
    findMany: vi.fn(),
  },
  product: {
    findMany: vi.fn(),
  },
  production: {
    findMany: vi.fn(),
    aggregate: vi.fn(),
  },
  expense: {
    aggregate: vi.fn(),
  },
  invoice: {
    findMany: vi.fn(),
  },
}));

const mockGetSummary = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    totals: {
      totalProducedKg: 6150,
      totalAttributedSalesKg: 5238.83,
      signedNetCandleRemainingKg: 911.17,
      positiveBatchRemainingKg: 911.17,
      negativeBatchDiscrepancyKg: 0,
      negativeBatchCount: 0,
      totalExcessOversellKg: 0,
      batchWaxStockKg: 500,
      rawMaterialWaxStockKg: 19365.2,
      finishedGoodsValue: 152165.98,
      rawMaterialValue: 0,
      totalInventoryValue: 152165.98,
      unverifiedProductionTotalKg: 1110,
      productionVsBatchGapKg: 500,
    },
    batches: [],
  })
);

vi.mock('@/lib/db', () => ({
  default: mockPrisma,
}));

vi.mock('@/lib/middleware-server', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    authenticateRequest: vi.fn().mockResolvedValue({
      user: { userId: 'user-1', email: 'admin@test.com', role: 'SUPER_ADMIN' },
      error: null,
    }),
  };
});

vi.mock('@/lib/services/inventory', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    InventorySummaryService: {
      getSummary: mockGetSummary,
    },
  };
});

import { GET as getReports } from '@/app/api/reports/route';
import { GET as getSales } from '@/app/api/sales/route';

describe('Sales Weight Aggregation & Unlimited Reports', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('computes net sold KG accurately for packed items, fallbacks, partial returns, and cancelled orders', () => {
    // 60 pcs of 2 RS CASE (0.024 KG each) = 1.44 KG
    expect(
      getItemNetWeightKg({
        quantity: 60,
        totalWeightKg: 1.44,
        weightPerUnit: 0.024,
        product: { name: '2 RS CASE', weightKg: 0.024 },
      })
    ).toBe(1.44);

    // Partial return: 25 of 100 KG returned -> 75 KG net
    expect(
      getItemNetWeightKg({
        quantity: 100,
        returnedQty: 25,
        totalWeightKg: 100,
        weightPerUnit: 1,
        product: { name: 'WHITE CANDLE', weightKg: 1 },
      })
    ).toBe(75);

    // Missing totalWeightKg falls back to weightPerUnit or product.weightKg
    expect(
      getItemNetWeightKg({
        quantity: 50,
        returnedQty: 0,
        totalWeightKg: null,
        weightPerUnit: 0,
        product: { name: '5 RS CASE', weightKg: 0.072 },
      })
    ).toBe(3.6);

    const summary = summarizeSalesOrdersWeight([
      {
        status: 'DELIVERED',
        totalAmount: 19200,
        paidAmount: 19200,
        outstanding: 0,
        items: [{ quantity: 100, returnedQty: 0, totalWeightKg: 100, product: { name: 'WHITE CANDLE' } }],
      },
      {
        status: 'PARTIALLY_RETURNED',
        totalAmount: 15000,
        paidAmount: 10000,
        outstanding: 5000,
        items: [{ quantity: 100, returnedQty: 20, totalWeightKg: 100, product: { name: 'WHITE CANDLE' } }],
      },
      {
        status: 'PENDING',
        totalAmount: 460.2,
        paidAmount: 460.2,
        outstanding: 0,
        items: [{ quantity: 60, returnedQty: 0, totalWeightKg: 1.44, product: { name: '2 RS CASE' } }],
      },
      {
        status: 'CANCELLED',
        totalAmount: 9600,
        paidAmount: 0,
        outstanding: 9600,
        items: [{ quantity: 50, returnedQty: 0, totalWeightKg: 50, product: { name: 'WHITE CANDLE' } }],
      },
      {
        status: 'RETURNED',
        totalAmount: 5000,
        paidAmount: 0,
        outstanding: 0,
        items: [{ quantity: 25, returnedQty: 25, totalWeightKg: 25, product: { name: '5 RS CASE' } }],
      },
    ]);

    expect(summary.totalOrders).toBe(5);
    expect(summary.activeOrders).toBe(3);
    expect(summary.cancelledOrReturnedOrders).toBe(2);
    expect(summary.totalSoldKg).toBe(181.44); // 100 + 80 + 1.44 (cancelled/returned excluded)
    expect(summary.totalRevenue).toBe(34660.2);
    expect(summary.totalPaid).toBe(29660.2);
    expect(summary.totalOutstanding).toBe(5000);
    expect(summary.productBreakdown).toEqual([
      { product: 'WHITE CANDLE', soldKg: 180 },
      { product: '2 RS CASE', soldKg: 1.44 },
    ]);

    expect(
      getOrderNetWeightKg({
        status: 'CANCELLED',
        items: [{ quantity: 50, totalWeightKg: 50 }],
      })
    ).toBe(0);
  });

  it('GET /api/reports?type=sales returns ALL 155 orders with zero 100-row cap and includes sold KG summary', async () => {
    const orders155 = Array.from({ length: 155 }, (_, i) => ({
      id: `order-${i + 1}`,
      orderNumber: `SO-2026-${String(155 - i).padStart(4, '0')}`,
      orderDate: new Date('2026-12-10T00:00:00.000Z'),
      totalAmount: 1920,
      paidAmount: 1920,
      outstanding: 0,
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      customer: { name: `Customer ${i + 1}` },
      items: [
        {
          quantity: 10,
          returnedQty: 0,
          weightPerUnit: 1,
          totalWeightKg: 10,
          product: { name: 'WHITE CANDLE', weightKg: 1 },
        },
      ],
    }));

    mockPrisma.salesOrder.findMany.mockResolvedValue(orders155);

    const res = await getReports(new NextRequest('http://localhost/api/reports?type=sales'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(mockPrisma.salesOrder.findMany).toHaveBeenCalledTimes(1);
    const queryArgs = mockPrisma.salesOrder.findMany.mock.calls[0][0];
    expect(queryArgs.take).toBeUndefined();

    expect(json.data.rows).toHaveLength(155);
    expect(json.data.summary.orderCount).toBe(155);
    expect(json.data.summary.totalSoldKg).toBe(1550);
    expect(json.data.summary.totalProducedKg).toBe(6150);
    expect(json.data.summary.remainingCandleKg).toBe(911.17);
    expect(json.data.summary.totalRevenue).toBe(155 * 1920);
    expect(json.data.rows[0].weightKg).toBe(10);
    expect(json.data.productBreakdown).toEqual([{ product: 'WHITE CANDLE', soldKg: 1550 }]);
  });

  it('removes the 100-row take cap on customer, inventory, production, and gst reports', async () => {
    mockPrisma.customer.findMany.mockResolvedValue([]);
    mockPrisma.customer.count.mockResolvedValue(0);
    mockPrisma.customer.aggregate.mockResolvedValue({ _sum: { outstanding: 0 } });
    await getReports(new NextRequest('http://localhost/api/reports?type=customer'));
    expect(mockPrisma.customer.findMany.mock.calls[0][0].take).toBeUndefined();

    mockPrisma.rawMaterial.findMany.mockResolvedValue([]);
    await getReports(new NextRequest('http://localhost/api/reports?type=inventory'));
    expect(mockPrisma.rawMaterial.findMany.mock.calls[0][0].take).toBeUndefined();

    mockPrisma.production.findMany.mockResolvedValue([]);
    await getReports(new NextRequest('http://localhost/api/reports?type=production'));
    expect(mockPrisma.production.findMany.mock.calls[0][0].take).toBeUndefined();

    mockPrisma.invoice.findMany.mockResolvedValue([]);
    await getReports(new NextRequest('http://localhost/api/reports?type=gst'));
    expect(mockPrisma.invoice.findMany.mock.calls[0][0].take).toBeUndefined();
  });

  it('GET /api/sales returns summary with overallSoldKg, filteredSoldKg, and per-order netWeightKg', async () => {
    const paginatedOrders = [
      {
        id: 'o1',
        orderNumber: 'SO-2026-0182',
        status: 'DELIVERED',
        totalAmount: 1950,
        paidAmount: 1950,
        outstanding: 0,
        items: [
          { quantity: 10, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 10, product: { name: 'WHITE CANDLE', weightKg: 1 } },
        ],
        batchAllocations: [{ allocatedWeightKg: 10, restoredWeightKg: 0, batch: { batchNumber: 'BATCH-007' } }],
      },
    ];
    const filteredSummaryOrders = [
      {
        status: 'DELIVERED',
        totalAmount: 1950,
        paidAmount: 1950,
        outstanding: 0,
        items: [{ quantity: 10, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 10, product: { name: 'WHITE CANDLE', weightKg: 1 } }],
      },
    ];
    const overallSummaryOrders = [
      ...filteredSummaryOrders,
      {
        status: 'DELIVERED',
        totalAmount: 460.2,
        paidAmount: 460.2,
        outstanding: 0,
        items: [{ quantity: 60, returnedQty: 0, weightPerUnit: 0.024, totalWeightKg: 1.44, product: { name: '2 RS CASE', weightKg: 0.024 } }],
      },
    ];

    mockPrisma.salesOrder.findMany
      .mockResolvedValueOnce(paginatedOrders)
      .mockResolvedValueOnce(filteredSummaryOrders)
      .mockResolvedValueOnce(overallSummaryOrders);
    mockPrisma.salesOrder.count.mockResolvedValue(1);

    const res = await getSales(new NextRequest('http://localhost/api/sales?page=1&limit=10&search=0182'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.data[0].netWeightKg).toBe(10);
    expect(json.data.data[0].fifoBatches).toBe('BATCH-007');
    expect(json.data.summary.filteredSoldKg).toBe(10);
    expect(json.data.summary.overallSoldKg).toBe(11.44);
    expect(json.data.summary.totalProducedKg).toBe(6150);
    expect(json.data.summary.remainingCandleKg).toBe(911.17);
  });

  it('summarizeProfitAndMargin and GET /api/reports?type=profit use sold-order COGS instead of total factory spend', async () => {
    const unitResult = summarizeProfitAndMargin(
      [
        {
          status: 'DELIVERED',
          totalAmount: 19200,
          notes: JSON.stringify({ profitAmt: 2500 }),
          items: [{ quantity: 100, returnedQty: 0, product: { totalProdCost: 167 } }],
        },
        {
          status: 'PARTIALLY_RETURNED',
          totalAmount: 15000,
          notes: JSON.stringify({ profitAmt: 2000 }),
          items: [{ quantity: 100, returnedQty: 25, product: { totalProdCost: 167 } }],
        },
        {
          status: 'CANCELLED',
          totalAmount: 10000,
          notes: JSON.stringify({ profitAmt: 2000 }),
          items: [{ quantity: 50, returnedQty: 0, product: { totalProdCost: 167 } }],
        },
      ],
      1000,
      50000 // large unsold production ledger spend should not depress Gross Profit
    );

    expect(unitResult.revenue).toBe(34200);
    expect(unitResult.grossProfit).toBe(4000); // 2500 + 2000*(75/100)
    expect(unitResult.costOfGoodsSold).toBe(30200);
    expect(unitResult.netProfit).toBe(3000);
    expect(unitResult.grossMargin).toBe(11.7);
    expect(unitResult.netMargin).toBe(8.77);

    mockPrisma.salesOrder.findMany.mockResolvedValue([
      {
        status: 'DELIVERED',
        totalAmount: 1041985.39,
        notes: JSON.stringify({ profitAmt: 204238 }),
        items: [],
      },
    ]);
    mockPrisma.production.aggregate.mockResolvedValue({ _sum: { totalCost: 954550, quantityProduced: 6650 } });
    mockPrisma.expense.aggregate.mockResolvedValue({ _sum: { amount: 30316 } });

    const res = await getReports(new NextRequest('http://localhost/api/reports?type=profit'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.summary.revenue).toBe(1041985.39);
    expect(json.data.summary.productionCost).toBe(837747.39);
    expect(json.data.summary.grossProfit).toBe(204238);
    expect(json.data.summary.netProfit).toBe(173922);
    expect(json.data.summary.grossMargin).toBe(19.6);
    expect(json.data.summary.netMargin).toBe(16.69);
    expect(json.data.profitMeta.factoryProductionSpend).toBe(954550);
  });

  it('reclassifies legacy defaulted 5 RS CASE / 10 RS CASE product labels using notes.type without altering total sold KG', () => {
    expect(resolveProductBreakdownLabel('5 RS CASE', 'CASE 5*3', 1)).toBe('5 RS CASE');
    expect(resolveProductBreakdownLabel('5 RS CASE', '', 0.072)).toBe('5 RS CASE');
    expect(resolveProductBreakdownLabel('5 RS CASE', 'CASE 10*15', 1)).toBe('10 RS CASE');
    expect(resolveProductBreakdownLabel('5 RS CASE', 'CASE 2 20', 1)).toBe('2 RS CASE');
    expect(resolveProductBreakdownLabel('5 RS CASE', '3 CANDLE 50', 1)).toBe('3 CANDLE PACK');
    expect(resolveProductBreakdownLabel('5 RS CASE', '5 AND 10 (500g)', 1)).toBe('Mixed / Legacy Bulk (TYPE)');
    expect(resolveProductBreakdownLabel('5 RS CASE', 'KG', 1)).toBe('Mixed / Legacy Bulk (TYPE)');
    expect(resolveProductBreakdownLabel('10 RS CASE', 'WHITE CANDLE', 1)).toBe('WHITE CANDLE');

    const summary = summarizeSalesOrdersWeight([
      {
        status: 'DELIVERED',
        totalAmount: 1000,
        notes: JSON.stringify({ type: '' }),
        items: [{ quantity: 60, weightPerUnit: 0.072, totalWeightKg: 4.32, product: { name: '5 RS CASE', weightKg: 0.072 } }],
      },
      {
        status: 'DELIVERED',
        totalAmount: 34380,
        notes: JSON.stringify({ type: 'KG' }),
        items: [{ quantity: 180, weightPerUnit: 1, totalWeightKg: 180, product: { name: '5 RS CASE', weightKg: 0.072 } }],
      },
      {
        status: 'DELIVERED',
        totalAmount: 11520,
        notes: JSON.stringify({ type: 'WHITE CANDLE' }),
        items: [{ quantity: 60, weightPerUnit: 1, totalWeightKg: 60, product: { name: '10 RS CASE', weightKg: 0.144 } }],
      },
      {
        status: 'DELIVERED',
        totalAmount: 16949.74,
        notes: JSON.stringify({ type: 'CASE 10*15' }),
        items: [{ quantity: 64.8, weightPerUnit: 1, totalWeightKg: 64.8, product: { name: '5 RS CASE', weightKg: 0.072 } }],
      },
    ]);

    expect(summary.totalSoldKg).toBe(309.12);
    expect(summary.productBreakdown).toEqual([
      { product: 'Mixed / Legacy Bulk (TYPE)', soldKg: 180 },
      { product: '10 RS CASE', soldKg: 64.8 },
      { product: 'WHITE CANDLE', soldKg: 60 },
      { product: '5 RS CASE', soldKg: 4.32 },
    ]);
  });
});
