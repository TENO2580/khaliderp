import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';
import prisma from '@/lib/db';
import { GET as getDashboardStats } from '@/app/api/dashboard/stats/route';
import { GET as getBatchesList } from '@/app/api/production/batches/list/route';
import { round2 } from '@/lib/services/inventory';

const JWT_SECRET = process.env.JWT_SECRET || 'tripidio-jwt-secret-key-change-in-production-2026';

describe('Dashboard vs Batches Remaining Candle Parity', () => {
  it('Dashboard finishedGoodsStock KPI and charts tally with Batches displayed remaining sum', async () => {
    const admin = await prisma.user.findFirst({
      where: { isActive: true, role: { in: ['SUPER_ADMIN', 'ADMIN'] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(admin).not.toBeNull();
    if (!admin) return;

    const token = jwt.sign(
      { userId: admin.id, email: admin.email, role: admin.role },
      JWT_SECRET,
      { expiresIn: '5m' }
    );

    const headers = { Authorization: `Bearer ${token}` };
    const [statsRes, batchesRes] = await Promise.all([
      getDashboardStats(new NextRequest('http://localhost/api/dashboard/stats', { headers })),
      getBatchesList(new NextRequest('http://localhost/api/production/batches/list?limit=500', { headers })),
    ]);

    expect(statsRes.status).toBe(200);
    expect(batchesRes.status).toBe(200);

    const statsJson = await statsRes.json();
    const batchesJson = await batchesRes.json();

    const batches: any[] = batchesJson.data.data;
    const batchesDisplayedRemainingSum = round2(
      batches.reduce((sum, b) => sum + Math.max(0, Number(b.remainingQty || 0)), 0)
    );

    const dashboardCandleRemaining = Number(statsJson.data.kpis.finishedGoodsStock);
    expect(dashboardCandleRemaining).toBe(batchesDisplayedRemainingSum);

    const healthCandle = statsJson.data.charts.inventoryHealth.find(
      (item: any) => item.name === 'Candle Remaining'
    );
    expect(healthCandle?.amount).toBe(batchesDisplayedRemainingSum);

    // Chart bars for recent batches match non-negative Batches display
    for (const bar of statsJson.data.charts.productionVsSales) {
      expect(bar.Remaining).toBeGreaterThanOrEqual(0);
    }

    // Backend audit fields remain preserved for reconciliation tracking
    expect(typeof statsJson.data.kpis.signedFinishedGoodsStockKg).toBe('number');
    expect(typeof statsJson.data.kpis.excessOversellKg).toBe('number');
    expect(Number(statsJson.data.kpis.excessOversellKg)).toBe(0);
    expect(Number(statsJson.data.kpis.signedFinishedGoodsStockKg)).toBe(
      Number(statsJson.data.kpis.positiveBatchRemainingKg)
    );
    expect(round2(Number(statsJson.data.kpis.signedFinishedGoodsStockKg))).toBe(dashboardCandleRemaining);
  }, 45000);
});
