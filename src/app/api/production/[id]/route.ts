import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventoryError, ProductionStockService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const production = await prisma.production.findUnique({
      where: { id },
      include: {
        batch: true,
        batchAllocations: { include: { batch: { select: { batchNumber: true } } } },
        operator: true,
      },
    });

    if (!production) {
      return errorResponse('Production run not found', 404);
    }

    return jsonResponse(production);
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to fetch production run', 500);
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const body = await req.json();

    const updated = await prisma.$transaction(
      async (tx) =>
        ProductionStockService.updateProductionRun(tx, {
          productionId: id,
          userId: user.id,
          date: body.date ? new Date(body.date) : undefined,
          shift: body.shift,
          waxUsed: body.waxUsed !== undefined ? Number(body.waxUsed) : undefined,
          quantityProduced: body.quantityProduced !== undefined ? Number(body.quantityProduced) : undefined,
          sellingPrice: body.sellingPrice !== undefined ? Number(body.sellingPrice) : undefined,
          notes: body.notes,
        }),
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(updated, 200, 'Production run updated successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to update production run', 400);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;

    await prisma.$transaction(
      async (tx) => ProductionStockService.deleteProductionRun(tx, id, user.id),
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse({ message: 'Production run deleted & wax stock restored' });
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to delete production run', 400);
  }
}
