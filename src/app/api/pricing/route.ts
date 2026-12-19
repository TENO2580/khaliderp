import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { calculateProductPricing } from '@/lib/pricing-engine';
import { InventorySummaryService, round2 } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

const DEFAULT_PRICING = {
  name: "Default Pricing",
  waxCost: 154.00,
  otherMaterials: 1.00,
  labourCost: 7.00,
  electricityCost: 2.00,
  energyCost: 1.00,
  transportCost: 2.00,
  packagingOverhead: 10.00,
  sellingPrice: 195.00,
};

export async function GET(req: NextRequest) {
  const { error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const [existingProfile, inventorySummary] = await Promise.all([
      prisma.costingProfile.findFirst({
        orderBy: { updatedAt: 'desc' },
      }),
      InventorySummaryService.getSummary(prisma),
    ]);

    let profile = existingProfile;

    // Seed if none exists
    if (!profile) {
      profile = await prisma.costingProfile.create({
        data: DEFAULT_PRICING,
      });
    }

    return jsonResponse(
      {
        ...profile,
        stockSummary: {
          waxStockKg: round2(inventorySummary.totals.batchWaxStockKg),
          candleStockKg: round2(inventorySummary.totals.positiveBatchRemainingKg),
          totalProducedKg: round2(inventorySummary.totals.totalProducedKg),
          totalSoldKg: round2(inventorySummary.totals.totalAttributedSalesKg),
          rawMaterialWaxStockKg: round2(inventorySummary.totals.rawMaterialWaxStockKg),
        },
      },
      200,
      'Pricing profile fetched'
    );
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to fetch pricing profile', 500);
  }
}

export async function PUT(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const {
      id,
      waxCost,
      otherMaterials,
      labourCost,
      electricityCost,
      energyCost,
      transportCost,
      packagingOverhead,
      sellingPrice,
    } = body;

    if (!id) {
      return errorResponse('Profile ID is required', 400);
    }

    const numericFields = [
      waxCost,
      otherMaterials,
      labourCost,
      electricityCost,
      energyCost,
      transportCost,
      packagingOverhead,
      sellingPrice,
    ];
    if (numericFields.some((v) => !Number.isFinite(Number(v)) || Number(v) < 0)) {
      return errorResponse('Cost values must be non-negative numbers', 400);
    }

    const result = await prisma.$transaction(
      async (tx) => {
        const existingProfile = await tx.costingProfile.findUnique({ where: { id } });
        if (!existingProfile) {
          throw new Error('Pricing profile not found');
        }

        const profile = await tx.costingProfile.update({
          where: { id },
          data: {
            waxCost: Number(waxCost),
            otherMaterials: Number(otherMaterials),
            labourCost: Number(labourCost),
            electricityCost: Number(electricityCost),
            energyCost: Number(energyCost),
            transportCost: Number(transportCost),
            packagingOverhead: Number(packagingOverhead),
            sellingPrice: Number(sellingPrice),
          },
        });

        // Recalculate all products tied to this profile or unlinked (profileId = null)
        const products = await tx.product.findMany({
          where: {
            OR: [{ profileId: id }, { profileId: null }],
          },
        });

        let autoSyncedCount = 0;
        let manualOverrideCount = 0;

        for (const prod of products) {
          const calcs = calculateProductPricing(prod as any, profile);
          if (calcs.isAutoGlobal) autoSyncedCount++;
          else manualOverrideCount++;

          await tx.product.update({
            where: { id: prod.id },
            data: {
              profileId: id,
              totalProdCost: calcs.totalProdCost,
              marginAmt: calcs.marginAmt,
              marginPct: calcs.marginPct,
              sellingCostPerKg: calcs.sellingCostPerKg,
            },
          });
        }

        await tx.auditLog.create({
          data: {
            userId: user?.id ?? null,
            action: 'UPDATE_GLOBAL_PRICING',
            entity: 'CostingProfile',
            entityId: id,
            oldData: existingProfile as any,
            newData: {
              ...profile,
              recalculatedProducts: products.length,
              autoSyncedCount,
              manualOverrideCount,
            } as any,
          },
        });

        return { profile, recalculatedProducts: products.length, autoSyncedCount };
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(
      { ...result.profile, recalculatedProducts: result.recalculatedProducts, autoSyncedCount: result.autoSyncedCount },
      200,
      `Pricing updated and ${result.recalculatedProducts} product(s) recalculated`
    );
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to update pricing data', 500);
  }
}
