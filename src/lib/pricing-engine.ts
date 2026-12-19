export interface PricingProductInput {
  weightKg?: number | null;
  qty?: number | null;
  extraPackagingCost?: number | null;
  prodCostPerUnit?: number | null;
  sellingPrice: number;
  regionalPrice?: number | null;
  mrp?: number | null;
}

export interface GlobalCostingProfile {
  waxCost: number;
  otherMaterials: number;
  labourCost: number;
  electricityCost: number;
  energyCost: number;
  transportCost: number;
  packagingOverhead: number;
}

function round4(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

/**
 * Total 1 KG manufacturing base cost (excludes Pkg. Overhead, which is tracked separately for Bulk/KG margin).
 */
export function computeGlobalCostPerKg(globalProfile: GlobalCostingProfile): number {
  return round4(
    Number(globalProfile.waxCost || 0) +
      Number(globalProfile.otherMaterials || 0) +
      Number(globalProfile.labourCost || 0) +
      Number(globalProfile.electricityCost || 0) +
      Number(globalProfile.energyCost || 0) +
      Number(globalProfile.transportCost || 0)
  );
}

/**
 * Computes bulk 1 KG selling economics (includes Pkg. Overhead per KG when set,
 * using Margin % = (Bulk Profit / Bulk Selling Price) * 100 to match Dynamic Products).
 */
export function computeBulkPricingSummary(
  globalProfile: GlobalCostingProfile & { sellingPrice?: number | null }
) {
  const baseCostPerKg = computeGlobalCostPerKg(globalProfile);
  const packagingOverheadPerKg = Math.max(0, Number(globalProfile.packagingOverhead) || 0);
  const bulkTotalCostPerKg = round4(baseCostPerKg + packagingOverheadPerKg);
  const bulkSellingPricePerKg = Number(globalProfile.sellingPrice) || 0;
  const bulkMarginAmtPerKg = round4(bulkSellingPricePerKg - bulkTotalCostPerKg);
  const bulkMarginPct =
    bulkSellingPricePerKg > 0 ? round4((bulkMarginAmtPerKg / bulkSellingPricePerKg) * 100) : 0;

  return {
    baseCostPerKg,
    packagingOverheadPerKg,
    bulkTotalCostPerKg,
    bulkSellingPricePerKg,
    bulkMarginAmtPerKg,
    bulkMarginPct,
  };
}

/**
 * Reusable Calculation Service for Dynamic Product Pricing.
 * - Dynamic mode (default when prodCostPerUnit is empty/null):
 *   totalProdCost = (weightKg * qty * globalCostPerKg) + (extraPackagingCost * qty)
 * - Manual override mode (only when prodCostPerUnit > 0 is explicitly set):
 *   totalProdCost = prodCostPerUnit * qty
 */
export function calculateProductPricing(
  product: PricingProductInput,
  globalProfile: GlobalCostingProfile
) {
  const globalCostPerKg = computeGlobalCostPerKg(globalProfile);
  const weight = Number(product.weightKg) || 0;
  const qty = Number(product.qty) > 0 ? Number(product.qty) : 1;
  const sellingPrice = Number(product.sellingPrice) || 0;
  const extraPkgPerUnit = Math.max(0, Number(product.extraPackagingCost) || 0);

  const rawOverride = product.prodCostPerUnit;
  const hasOverride =
    rawOverride !== null &&
    rawOverride !== undefined &&
    String(rawOverride).trim() !== '' &&
    Number(rawOverride) > 0;

  const totalWeight = round4(weight * qty);
  const baseGlobalCost = round4(totalWeight * globalCostPerKg);
  const extraPackagingTotal = round4(extraPkgPerUnit * qty);

  let totalProdCost = 0;
  let effectiveProdCostPerUnit = 0;

  if (hasOverride) {
    effectiveProdCostPerUnit = round4(Number(rawOverride));
    totalProdCost = round4(effectiveProdCostPerUnit * qty);
  } else {
    totalProdCost = round4(baseGlobalCost + extraPackagingTotal);
    effectiveProdCostPerUnit = round4(totalProdCost / qty);
  }

  const marginAmt = round4(sellingPrice - totalProdCost);
  const marginPct = sellingPrice > 0 ? round4((marginAmt / sellingPrice) * 100) : 0;
  const sellingCostPerKg = totalWeight > 0 ? round4(sellingPrice / totalWeight) : 0;

  return {
    totalProdCost,
    marginAmt,
    marginPct,
    sellingCostPerKg,
    effectiveProdCostPerUnit,
    effectiveProdCostPerKg: effectiveProdCostPerUnit,
    globalCostPerKg,
    baseGlobalCost,
    extraPackagingTotal,
    isAutoGlobal: !hasOverride,
  };
}
