import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventoryError, ProductionStockService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const page = parseInt(url.searchParams.get('page') || '1');
  const limit = parseInt(url.searchParams.get('limit') || '10');
  const search = url.searchParams.get('search') || '';

  const skip = (page - 1) * limit;
  const where: any = {};

  if (search) {
    where.OR = [
      { productionNumber: { contains: search, mode: 'insensitive' } },
      { batch: { batchNumber: { contains: search, mode: 'insensitive' } } },
    ];
  }

  const [data, total] = await Promise.all([
    prisma.production.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        productionNumber: true,
        date: true,
        batchId: true,
        operatorId: true,
        shift: true,
        verificationStatus: true,
        physicalOutputStatus: true,
        waxUsed: true,
        totalCost: true,
        quantityProduced: true,
        costPerKg: true,
        sellingPrice: true,
        profit: true,
        margin: true,
        notes: true,
        batch: {
          select: {
            batchNumber: true,
            product: { select: { name: true } },
          },
        },
        batchAllocations: {
          select: {
            batchId: true,
            allocationMode: true,
            waxUsedKg: true,
            qtyProducedKg: true,
            isExactSplit: true,
            candidateBatchIds: true,
            evidenceNote: true,
            batch: { select: { batchNumber: true } },
          },
        },
        operator: {
          select: { name: true },
        },
      },
    }),
    prisma.production.count({ where }),
  ]);

  return jsonResponse({
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const {
      date,
      batchId,
      shift = 'DAY',
      waxUsed = 0,
      quantityProduced = 0,
      sellingPrice = 0,
      notes,
      requestId,
    } = body;

    if (requestId) {
      const existing = await prisma.production.findUnique({
        where: { requestId: String(requestId) },
        include: { batch: true, operator: true, batchAllocations: true },
      });
      if (existing) {
        return jsonResponse(existing, 200, 'Production run already logged (idempotent)');
      }
    }

    const { deduplicated, production } = await prisma.$transaction(
      async (tx) => {
        const lastProd = await tx.production.findFirst({
          orderBy: { productionNumber: 'desc' },
          select: { productionNumber: true },
        });
        let nextProdNum = 1;
        if (lastProd?.productionNumber) {
          const match = lastProd.productionNumber.match(/(\d+)$/);
          if (match) nextProdNum = parseInt(match[1], 10) + 1;
        }
        const productionNumber = `PROD-2026-${String(nextProdNum).padStart(4, '0')}`;

        return ProductionStockService.createProductionRun(tx, {
          productionNumber,
          date: date ? new Date(date) : new Date(),
          preferredBatchId: batchId ?? null,
          operatorId: user.id,
          shift,
          waxUsed: Number(waxUsed) || 0,
          quantityProduced: Number(quantityProduced) || 0,
          sellingPrice: Number(sellingPrice) || 0,
          notes: notes ?? null,
          requestId: requestId ? String(requestId) : null,
        });
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(
      production,
      deduplicated ? 200 : 201,
      deduplicated ? 'Production run already logged' : 'Production run logged successfully'
    );
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to log production', 400);
  }
}
