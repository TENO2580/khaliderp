import type { BatchStatus, OrderStatus } from '@prisma/client';

export const FIFO_EPSILON = 0.0001;

export function round4(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 10000) / 10000;
}

export function round2(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export const INACTIVE_ORDER_STATUSES = new Set<string>(['CANCELLED', 'RETURNED']);

export function isInactiveOrderStatus(status?: string | null): boolean {
  return INACTIVE_ORDER_STATUSES.has(String(status || '').toUpperCase());
}

/**
 * Derive BatchStatus consistently from produced, within-batch sold, excess oversell, and wax stock.
 * Signed remaining = produced - (withinSold + excessOversell), NEVER clamped with MAX(0, ...).
 */
export function deriveBatchStatus(params: {
  producedQty: number;
  withinBatchSoldKg: number;
  excessOversellKg?: number;
  waxStock: number;
  currentStatus?: BatchStatus | string;
}): {
  signedRemainingKg: number;
  status: BatchStatus;
} {
  const producedQty = round4(params.producedQty);
  const within = round4(params.withinBatchSoldKg);
  const excess = round4(params.excessOversellKg ?? 0);
  const waxStock = round4(params.waxStock);
  const totalSold = round4(within + excess);
  const signedRemainingKg = round4(producedQty - totalSold);

  if (params.currentStatus === 'EXPIRED') {
    return { signedRemainingKg, status: 'EXPIRED' };
  }
  if (producedQty <= FIFO_EPSILON && waxStock > FIFO_EPSILON) {
    return { signedRemainingKg, status: 'IN_PRODUCTION' };
  }
  if (producedQty > FIFO_EPSILON && signedRemainingKg <= FIFO_EPSILON) {
    return { signedRemainingKg, status: 'FULLY_SOLD' };
  }
  if (totalSold > FIFO_EPSILON) {
    return { signedRemainingKg, status: 'PARTIALLY_SOLD' };
  }
  if (producedQty > FIFO_EPSILON) {
    return { signedRemainingKg, status: 'COMPLETED' };
  }
  return {
    signedRemainingKg,
    status: (params.currentStatus as BatchStatus) || 'IN_PRODUCTION',
  };
}

export function computeTargetActiveKgForItem(params: {
  orderStatus: OrderStatus | string;
  quantity: number;
  returnedQty: number;
  weightPerUnit: number;
}): number {
  if (isInactiveOrderStatus(params.orderStatus)) {
    return 0;
  }
  const qty = Math.max(0, Number(params.quantity || 0));
  const ret = Math.max(0, Number(params.returnedQty || 0));
  const wpu = Number(params.weightPerUnit) > 0 ? Number(params.weightPerUnit) : 1;
  const activeUnits = Math.max(0, round4(qty - ret));
  return round4(activeUnits * wpu);
}

export interface FifoCandidate {
  id: string;
  batchNumber: string;
  availableQty: number;
  purchaseDate: Date | string;
  createdAt?: Date | string;
}

export interface FifoSlice {
  batchId: string;
  batchNumber: string;
  takeQty: number;
}

/**
 * Pure FIFO allocator preserving input candidate order (caller passes locked rows sorted
 * strictly by purchaseDate ASC, createdAt ASC, id ASC).
 */
export function allocateFifoSlices(
  candidates: FifoCandidate[],
  requiredQty: number
): { slices: FifoSlice[]; shortfallQty: number } {
  let remaining = round4(requiredQty);
  const slices: FifoSlice[] = [];

  for (const c of candidates) {
    if (remaining <= FIFO_EPSILON) break;
    const avail = round4(c.availableQty);
    if (avail <= FIFO_EPSILON) continue;
    const take = round4(Math.min(remaining, avail));
    if (take <= FIFO_EPSILON) continue;
    slices.push({
      batchId: c.id,
      batchNumber: c.batchNumber,
      takeQty: take,
    });
    remaining = round4(remaining - take);
  }

  return {
    slices,
    shortfallQty: remaining > FIFO_EPSILON ? remaining : 0,
  };
}

/**
 * Split a total proportional amount across weighted slices so SUM(outputs) === targetTotal.
 */
export function splitProportional(weights: number[], targetTotal: number): number[] {
  const totalWeight = round4(weights.reduce((s, w) => s + w, 0));
  const target = round4(targetTotal);
  if (weights.length === 0) return [];
  if (totalWeight <= FIFO_EPSILON) {
    return weights.map(() => 0);
  }
  const result: number[] = [];
  let assigned = 0;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      result.push(round4(target - assigned));
    } else {
      const share = round4((weights[i] / totalWeight) * target);
      result.push(share);
      assigned = round4(assigned + share);
    }
  }
  return result;
}
