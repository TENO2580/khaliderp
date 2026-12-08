import { describe, expect, it } from 'vitest';
import {
  allocateFifoSlices,
  computeTargetActiveKgForItem,
  deriveBatchStatus,
  round4,
  splitProportional,
} from '@/lib/services/inventory/math';

describe('Inventory math & state machine invariants', () => {
  it('never clamps negative remaining balances with MAX(0, ...) and preserves exact oversell discrepancy', () => {
    // Scenario: BATCH-001 (500 produced, 500 within + 25.70 excess oversell)
    const batch1 = deriveBatchStatus({
      producedQty: 500,
      withinBatchSoldKg: 500,
      excessOversellKg: 25.7,
      waxStock: 0,
      currentStatus: 'FULLY_SOLD',
    });
    expect(batch1.signedRemainingKg).toBe(-25.7);
    expect(batch1.status).toBe('FULLY_SOLD');

    // Scenario: BATCH TWO (1600 produced, 1600 within + 9.8997 excess)
    const batch2 = deriveBatchStatus({
      producedQty: 1600,
      withinBatchSoldKg: 1600,
      excessOversellKg: 9.8997,
      waxStock: 0,
    });
    expect(batch2.signedRemainingKg).toBe(-9.8997);

    // Scenario: BATCH-003 (1000 produced, 1000 within + 259.5803 excess)
    const batch3 = deriveBatchStatus({
      producedQty: 1000,
      withinBatchSoldKg: 1000,
      excessOversellKg: 259.5803,
      waxStock: 0,
    });
    expect(batch3.signedRemainingKg).toBe(-259.5803);

    // Scenario: BATCH-000 legacy manual closeout (250 produced, 220.56 matched, 29.44 manual/remaining)
    const batch0 = deriveBatchStatus({
      producedQty: 250,
      withinBatchSoldKg: 220.56,
      excessOversellKg: 0,
      waxStock: 0,
    });
    expect(batch0.signedRemainingKg).toBe(29.44);
    expect(batch0.status).toBe('PARTIALLY_SOLD');
  });

  it('allocates strictly by candidate order (chronological FIFO, not string batch name) without rounding drift', () => {
    const candidates = [
      { id: 'b-two', batchNumber: 'BATCH TWO', availableQty: 30, purchaseDate: '2026-01-10T00:00:00Z' },
      { id: 'b-003', batchNumber: 'BATCH-003', availableQty: 50, purchaseDate: '2026-01-15T00:00:00Z' },
    ];
    const { slices, shortfallQty } = allocateFifoSlices(candidates, 45.3333);
    expect(shortfallQty).toBe(0);
    expect(slices).toEqual([
      { batchId: 'b-two', batchNumber: 'BATCH TWO', takeQty: 30 },
      { batchId: 'b-003', batchNumber: 'BATCH-003', takeQty: 15.3333 },
    ]);

    const exactCheck = allocateFifoSlices(candidates, 100);
    expect(exactCheck.shortfallQty).toBe(20);
    expect(round4(exactCheck.slices.reduce((s, x) => s + x.takeQty, 0))).toBe(80);
  });

  it('splits production output proportionally across multi-batch wax slices with zero sum drift', () => {
    const waxSlices = [117.3, 282.7, 99.9];
    const targetProduced = 499.9;
    const shares = splitProportional(waxSlices, targetProduced);
    expect(shares.length).toBe(3);
    expect(round4(shares.reduce((s, v) => s + v, 0))).toBe(targetProduced);

    const oddSplit = splitProportional([100, 100, 100], 10);
    expect(round4(oddSplit.reduce((s, v) => s + v, 0))).toBe(10);
  });

  it('prevents double stock restoration across partial return, full return, cancellation, and weight+qty edits', () => {
    // 1. Initial active order: 10 units * 5 KG = 50 KG
    const active1 = computeTargetActiveKgForItem({
      orderStatus: 'CONFIRMED',
      quantity: 10,
      returnedQty: 0,
      weightPerUnit: 5,
    });
    expect(active1).toBe(50);

    // 2. Partial return of 4 units -> holds 30 KG -> delta = -20 KG
    const partial1 = computeTargetActiveKgForItem({
      orderStatus: 'PARTIALLY_RETURNED',
      quantity: 10,
      returnedQty: 4,
      weightPerUnit: 5,
    });
    expect(partial1).toBe(30);
    expect(round4(partial1 - active1)).toBe(-20);

    // 3. Re-saving same partial return -> delta === 0 (idempotent, no double restore)
    const partialRepeat = computeTargetActiveKgForItem({
      orderStatus: 'PARTIALLY_RETURNED',
      quantity: 10,
      returnedQty: 4,
      weightPerUnit: 5,
    });
    expect(round4(partialRepeat - partial1)).toBe(0);

    // 4. Full RETURNED -> holds 0 KG -> restores remaining 30 KG (total restored 20 + 30 = 50 KG)
    const fullReturn = computeTargetActiveKgForItem({
      orderStatus: 'RETURNED',
      quantity: 10,
      returnedQty: 4,
      weightPerUnit: 5,
    });
    expect(fullReturn).toBe(0);
    expect(round4(fullReturn - partial1)).toBe(-30);

    // 5. Transition RETURNED -> CANCELLED -> still 0 KG -> delta === 0 (no double restore!)
    const cancelledAfterReturn = computeTargetActiveKgForItem({
      orderStatus: 'CANCELLED',
      quantity: 10,
      returnedQty: 4,
      weightPerUnit: 5,
    });
    expect(round4(cancelledAfterReturn - fullReturn)).toBe(0);

    // 6. Simultaneous quantity + weightPerUnit increase: 12 units * 6 KG = 72 KG
    const edited = computeTargetActiveKgForItem({
      orderStatus: 'DELIVERED',
      quantity: 12,
      returnedQty: 0,
      weightPerUnit: 6,
    });
    expect(edited).toBe(72);
    expect(round4(edited - active1)).toBe(22);
  });
});
