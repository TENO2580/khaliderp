import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import {
  ConflictError,
  FIFO_EPSILON,
  InventoryError,
  InventoryLedgerService,
  PurchaseWaxService,
  round2,
} from '@/lib/services/inventory';

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const body = await req.json();

    if (
      (body.waxInitialQty !== undefined && Number(body.waxInitialQty) < 0) ||
      (body.waxRate !== undefined && Number(body.waxRate) < 0) ||
      (body.waxStock !== undefined && Number(body.waxStock) < 0) ||
      (body.sellingPrice !== undefined && Number(body.sellingPrice) < 0) ||
      (body.producedQty !== undefined && Number(body.producedQty) < 0) ||
      (body.soldQty !== undefined && Number(body.soldQty) < 0)
    ) {
      return errorResponse('Negative quantity or rate inputs are not allowed', 400);
    }

    const batch = await prisma.$transaction(
      async (tx) => {
        const existingBatch = await tx.batch.findUnique({ where: { id } });
        if (!existingBatch) throw new InventoryError('Batch not found', 404);

        const mismatchFields: string[] = [];
        if (
          body.producedQty !== undefined &&
          Math.abs(Number(body.producedQty) - Number(existingBatch.producedQty)) > FIFO_EPSILON
        ) {
          mismatchFields.push('producedQty');
        }
        if (
          body.soldQty !== undefined &&
          Math.abs(Number(body.soldQty) - Number(existingBatch.soldQty)) > FIFO_EPSILON
        ) {
          mismatchFields.push('soldQty');
        }
        if (
          body.waxStock !== undefined &&
          Math.abs(Number(body.waxStock) - Number(existingBatch.waxStock)) > FIFO_EPSILON
        ) {
          mismatchFields.push('waxStock');
        }
        if (
          body.waxInitialQty !== undefined &&
          Math.abs(Number(body.waxInitialQty) - Number(existingBatch.waxInitialQty)) > FIFO_EPSILON
        ) {
          mismatchFields.push('waxInitialQty');
        }

        if (mismatchFields.length > 0) {
          throw new ConflictError(
            `Cannot directly overwrite ledger-managed stock field(s): ${mismatchFields.join(', ')}. Use Production, Sales, or Purchase transactions so the inventory ledger stays balanced.`
          );
        }

        const nextWaxRate = body.waxRate !== undefined ? Number(body.waxRate) : existingBatch.waxRate;
        const updated = await tx.batch.update({
          where: { id },
          data: {
            productId: body.productId || undefined,
            purchaseDate: body.purchaseDate ? new Date(body.purchaseDate) : undefined,
            waxRate: nextWaxRate,
            sellingPrice: body.sellingPrice !== undefined ? Number(body.sellingPrice) : undefined,
            productionCost: round2(Number(existingBatch.waxInitialQty) * nextWaxRate),
            status: body.status || undefined,
            isArchived: body.isArchived !== undefined ? Boolean(body.isArchived) : undefined,
            version: { increment: 1 },
          },
        });

        await InventoryLedgerService.writeAuditLog(tx, {
          userId: user.id,
          action: 'UPDATE_BATCH_METADATA',
          entity: 'Batch',
          entityId: id,
          oldData: {
            waxRate: existingBatch.waxRate,
            sellingPrice: existingBatch.sellingPrice,
            status: existingBatch.status,
            purchaseDate: existingBatch.purchaseDate,
          },
          newData: {
            waxRate: updated.waxRate,
            sellingPrice: updated.sellingPrice,
            status: updated.status,
            purchaseDate: updated.purchaseDate,
          },
        });

        if (body.waxRate !== undefined && body.waxRate !== null) {
          const latestBatch = await tx.batch.findFirst({
            where: { isArchived: false },
            orderBy: { createdAt: 'desc' },
          });
          if (latestBatch && latestBatch.id === id) {
            const defaultProfile = await tx.costingProfile.findFirst({ orderBy: { updatedAt: 'desc' } });
            if (defaultProfile) {
              await tx.costingProfile.update({
                where: { id: defaultProfile.id },
                data: { waxCost: nextWaxRate },
              });
            }
          }
        }

        return updated;
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(batch);
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to update batch', 500);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;

    await prisma.$transaction(
      async (tx) => PurchaseWaxService.deleteBatchGuarded(tx, id, user.id),
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse({ success: true, message: 'Unused batch deleted safely' });
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to delete batch', 500);
  }
}
