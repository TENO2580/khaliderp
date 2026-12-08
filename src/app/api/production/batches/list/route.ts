import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse } from '@/lib/middleware-server';
import { InventorySummaryService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
  const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '10', 10));
  const search = (url.searchParams.get('search') || '').trim().toLowerCase();
  const startDate = url.searchParams.get('startDate') || '';
  const endDate = url.searchParams.get('endDate') || '';
  const status = url.searchParams.get('status') || '';

  const unified = await InventorySummaryService.getSummary(prisma);

  const startMs = startDate ? new Date(startDate).getTime() : null;
  let endMs: number | null = null;
  if (endDate) {
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    endMs = end.getTime();
  }

  const filtered = unified.batches.filter((b) => {
    if (search) {
      const numMatch = b.batchNumber.toLowerCase().includes(search);
      const prodMatch = (b.productName || '').toLowerCase().includes(search);
      if (!numMatch && !prodMatch) return false;
    }
    if (status && b.status !== status) return false;
    const pTime = new Date(b.purchaseDate).getTime();
    if (startMs !== null && pTime < startMs) return false;
    if (endMs !== null && pTime > endMs) return false;
    return true;
  });

  const total = filtered.length;
  const skip = (page - 1) * limit;
  const paged = filtered.slice(skip, skip + limit).map((b) => ({
    ...b,
    product: b.productName ? { name: b.productName } : null,
  }));

  return jsonResponse({
    data: paged,
    summary: unified.totals,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
}
