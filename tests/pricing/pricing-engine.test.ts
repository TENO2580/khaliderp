import { describe, expect, it } from 'vitest';
import prisma from '@/lib/db';
import {
  calculateProductPricing,
  computeGlobalCostPerKg,
  type GlobalCostingProfile,
} from '@/lib/pricing-engine';

const BASE_PROFILE: GlobalCostingProfile = {
  waxCost: 161,
  otherMaterials: 1,
  labourCost: 0,
  electricityCost: 2,
  energyCost: 1,
  transportCost: 2,
  packagingOverhead: 10,
};

class SentinelRollbackError extends Error {
  constructor() {
    super('INTENTIONAL_TEST_ROLLBACK');
  }
}

describe('Dynamic Pricing Engine (Q1-A, Q2-A, Q3-B)', () => {
  it('Q1-A: computeGlobalCostPerKg sums manufacturing costs and excludes packagingOverhead', () => {
    expect(computeGlobalCostPerKg(BASE_PROFILE)).toBe(167);

    // Changing Bulk Packaging Overhead must not affect globalCostPerKg
    expect(
      computeGlobalCostPerKg({
        ...BASE_PROFILE,
        packagingOverhead: 45,
      })
    ).toBe(167);
  });

  it('Q2-A: computes pure candle cost strictly from weight * globalCostPerKg when prodCostPerUnit is null', () => {
    const whiteCandle = calculateProductPricing(
      {
        weightKg: 1,
        qty: 1,
        sellingPrice: 192,
        extraPackagingCost: 0,
        prodCostPerUnit: null,
      },
      BASE_PROFILE
    );

    expect(whiteCandle.isAutoGlobal).toBe(true);
    expect(whiteCandle.globalCostPerKg).toBe(167);
    expect(whiteCandle.baseGlobalCost).toBe(167);
    expect(whiteCandle.extraPackagingTotal).toBe(0);
    expect(whiteCandle.totalProdCost).toBe(167);
    expect(whiteCandle.marginAmt).toBe(25);
    expect(whiteCandle.marginPct).toBe(13.0208);

    const torchBig = calculateProductPricing(
      {
        weightKg: 0.215,
        qty: 1,
        sellingPrice: 56,
        extraPackagingCost: 0,
        prodCostPerUnit: null,
      },
      BASE_PROFILE
    );

    expect(torchBig.isAutoGlobal).toBe(true);
    expect(torchBig.totalProdCost).toBe(35.905);
    expect(torchBig.marginAmt).toBe(20.095);
    expect(torchBig.marginPct).toBe(35.8839);
  });

  it('Q2-A: preserves extraPackagingCost per unit alongside weight * globalCostPerKg', () => {
    const teaCandle = calculateProductPricing(
      {
        weightKg: 0.135,
        qty: 1,
        sellingPrice: 42,
        extraPackagingCost: 11.055,
        prodCostPerUnit: null,
      },
      BASE_PROFILE
    );

    expect(teaCandle.isAutoGlobal).toBe(true);
    expect(teaCandle.baseGlobalCost).toBe(22.545);
    expect(teaCandle.extraPackagingTotal).toBe(11.055);
    expect(teaCandle.totalProdCost).toBe(33.6);
    expect(teaCandle.marginAmt).toBe(8.4);
    expect(teaCandle.marginPct).toBe(20);

    const tenRsCase = calculateProductPricing(
      {
        weightKg: 0.144,
        qty: 1,
        sellingPrice: 39,
        extraPackagingCost: 0.452,
        prodCostPerUnit: null,
      },
      BASE_PROFILE
    );
    expect(tenRsCase.totalProdCost).toBe(24.5);

    // Multi-unit case pack multiplies both weight cost and extraPackagingCost by qty
    const multiPack = calculateProductPricing(
      {
        weightKg: 0.1,
        qty: 6,
        sellingPrice: 130,
        extraPackagingCost: 1.5,
        prodCostPerUnit: null,
      },
      BASE_PROFILE
    );
    expect(multiPack.baseGlobalCost).toBe(100.2);
    expect(multiPack.extraPackagingTotal).toBe(9);
    expect(multiPack.totalProdCost).toBe(109.2);
    expect(multiPack.marginAmt).toBe(20.8);
    expect(multiPack.sellingCostPerKg).toBe(216.6667);

    // Increasing waxCost from 161 to 170 (globalCostPerKg = 176) updates weight portion only
    const updatedProfile = { ...BASE_PROFILE, waxCost: 170 };
    const teaUpdated = calculateProductPricing(
      {
        weightKg: 0.135,
        qty: 1,
        sellingPrice: 42,
        extraPackagingCost: 11.055,
        prodCostPerUnit: null,
      },
      updatedProfile
    );
    expect(teaUpdated.baseGlobalCost).toBe(23.76);
    expect(teaUpdated.extraPackagingTotal).toBe(11.055);
    expect(teaUpdated.totalProdCost).toBe(34.815);
    expect(teaUpdated.marginAmt).toBe(7.185);
  });

  it('respects positive prodCostPerUnit manual override and ignores 0/null overrides', () => {
    const manualProduct = calculateProductPricing(
      {
        weightKg: 0.5,
        qty: 2,
        sellingPrice: 150,
        extraPackagingCost: 11,
        prodCostPerUnit: 50,
      },
      { ...BASE_PROFILE, waxCost: 220 }
    );

    expect(manualProduct.isAutoGlobal).toBe(false);
    expect(manualProduct.totalProdCost).toBe(100);
    expect(manualProduct.marginAmt).toBe(50);

    // 0 or null uses the auto formula instead of treating 0 as a fixed ₹0 cost
    const zeroOverride = calculateProductPricing(
      {
        weightKg: 1,
        qty: 1,
        sellingPrice: 192,
        extraPackagingCost: 0,
        prodCostPerUnit: 0,
      },
      BASE_PROFILE
    );
    expect(zeroOverride.isAutoGlobal).toBe(true);
    expect(zeroOverride.totalProdCost).toBe(167);
  });

  it('PostgreSQL Tx (Q3-B): batch wax update preserves stored products until Save & Sync recalculation', async () => {
    const runTag = `TEST_PRICING_${Date.now()}`;

    await expect(
      prisma.$transaction(
        async (tx) => {
          const profile = await tx.costingProfile.create({
            data: {
              name: `${runTag}_PROFILE`,
              waxCost: 161,
              otherMaterials: 1,
              labourCost: 0,
              electricityCost: 2,
              energyCost: 1,
              transportCost: 2,
              packagingOverhead: 10,
              sellingPrice: 195,
            },
          });

          const pureInitial = calculateProductPricing(
            { weightKg: 1, qty: 1, sellingPrice: 192, extraPackagingCost: 0, prodCostPerUnit: null },
            profile
          );
          const cupInitial = calculateProductPricing(
            { weightKg: 0.135, qty: 1, sellingPrice: 42, extraPackagingCost: 11.055, prodCostPerUnit: null },
            profile
          );
          const manualInitial = calculateProductPricing(
            { weightKg: 1, qty: 1, sellingPrice: 250, extraPackagingCost: 0, prodCostPerUnit: 50 },
            profile
          );

          const pPure = await tx.product.create({
            data: {
              name: `${runTag}_PURE`,
              sku: `${runTag}_PURE`,
              category: 'CANDLES',
              unit: 'KG',
              weightKg: 1,
              qty: 1,
              sellingPrice: 192,
              extraPackagingCost: 0,
              prodCostPerUnit: null,
              profileId: profile.id,
              totalProdCost: pureInitial.totalProdCost,
              marginAmt: pureInitial.marginAmt,
              marginPct: pureInitial.marginPct,
              sellingCostPerKg: pureInitial.sellingCostPerKg,
            },
          });

          const pCup = await tx.product.create({
            data: {
              name: `${runTag}_CUP`,
              sku: `${runTag}_CUP`,
              category: 'CANDLES',
              unit: 'KG',
              weightKg: 0.135,
              qty: 1,
              sellingPrice: 42,
              extraPackagingCost: 11.055,
              prodCostPerUnit: null,
              profileId: profile.id,
              totalProdCost: cupInitial.totalProdCost,
              marginAmt: cupInitial.marginAmt,
              marginPct: cupInitial.marginPct,
              sellingCostPerKg: cupInitial.sellingCostPerKg,
            },
          });

          const pManual = await tx.product.create({
            data: {
              name: `${runTag}_MANUAL`,
              sku: `${runTag}_MANUAL`,
              category: 'CANDLES',
              unit: 'KG',
              weightKg: 1,
              qty: 1,
              sellingPrice: 250,
              extraPackagingCost: 0,
              prodCostPerUnit: 50,
              profileId: profile.id,
              totalProdCost: manualInitial.totalProdCost,
              marginAmt: manualInitial.marginAmt,
              marginPct: manualInitial.marginPct,
              sellingCostPerKg: manualInitial.sellingCostPerKg,
            },
          });

          // Q3-B Step 1: Updating CostingProfile.waxCost alone (like PurchaseWaxService)
          // must NOT overwrite existing Product rows until Save & Sync runs.
          const updatedProfile = await tx.costingProfile.update({
            where: { id: profile.id },
            data: { waxCost: 170 },
          });

          const afterWaxOnly = await tx.product.findMany({
            where: { id: { in: [pPure.id, pCup.id, pManual.id] } },
          });
          expect(afterWaxOnly.find((p) => p.id === pPure.id)?.totalProdCost).toBe(167);
          expect(afterWaxOnly.find((p) => p.id === pCup.id)?.totalProdCost).toBe(33.6);
          expect(afterWaxOnly.find((p) => p.id === pManual.id)?.totalProdCost).toBe(50);

          // Q3-B Step 2: Manual Save & Sync recalculates all linked products while keeping Manual override
          const linked = await tx.product.findMany({ where: { profileId: profile.id } });
          for (const prod of linked) {
            const calcs = calculateProductPricing(prod, updatedProfile);
            await tx.product.update({
              where: { id: prod.id },
              data: {
                totalProdCost: calcs.totalProdCost,
                marginAmt: calcs.marginAmt,
                marginPct: calcs.marginPct,
                sellingCostPerKg: calcs.sellingCostPerKg,
              },
            });
          }

          const afterSync = await tx.product.findMany({
            where: { id: { in: [pPure.id, pCup.id, pManual.id] } },
          });
          expect(afterSync.find((p) => p.id === pPure.id)?.totalProdCost).toBe(176);
          expect(afterSync.find((p) => p.id === pCup.id)?.totalProdCost).toBe(34.815);
          expect(afterSync.find((p) => p.id === pManual.id)?.totalProdCost).toBe(50);

          throw new SentinelRollbackError();
        },
        { maxWait: 10000, timeout: 30000 }
      )
    ).rejects.toThrow(SentinelRollbackError);
  }, 30000);

  it('Live DB verification: all production products are linked to CostingProfile and match engine calculations', async () => {
    const profile = await prisma.costingProfile.findFirst({ orderBy: { updatedAt: 'desc' } });
    expect(profile).not.toBeNull();
    if (!profile) return;

    const allProducts = await prisma.product.findMany({
      orderBy: { name: 'asc' },
    });
    const liveProducts = allProducts.filter(
      (p) => !p.sku?.startsWith('TEST_') && !p.name.startsWith('Integration Test')
    );

    expect(liveProducts.length).toBe(10);

    for (const product of liveProducts) {
      expect(product.profileId).toBe(profile.id);
      expect(product.prodCostPerUnit).toBeNull();
      const expected = calculateProductPricing(product, profile);
      expect(Math.abs(product.totalProdCost - expected.totalProdCost)).toBeLessThan(0.0001);
      expect(Math.abs(product.marginAmt - expected.marginAmt)).toBeLessThan(0.0001);
    }
  }, 20000);
});
