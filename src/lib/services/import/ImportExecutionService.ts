import crypto from 'crypto';
import prisma from '@/lib/db';
import { ValidatedRow } from './DataValidationService';
import { BatchResolutionService, BatchResolutionOption } from './BatchResolutionService';
import {
  getNextCustomerCodeNumber,
  normalizeCustomerNameKey,
  normalizeWhitespace,
} from '@/lib/customer-dedup';
import { SalesStockService } from '@/lib/services/inventory';

export interface ImportExecutionParams {
  validatedRows: ValidatedRow[];
  mode: 'ADD_NEW' | 'UPDATE_EXISTING' | 'ADD_AND_UPDATE';
  batchResolutions?: Record<string, BatchResolutionOption>;
  fileName: string;
  fileSize?: number;
  mappingUsed: Record<string, string>;
  options?: {
    calculationMode?: string;
  };
  user?: {
    id: string;
    name?: string;
    email?: string;
  };
}

export interface ImportExecutionResult {
  importId: string;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  rowResults: {
    rowIndex: number;
    customerName: string;
    action: 'CREATED' | 'UPDATED' | 'SKIPPED' | 'FAILED';
    orderNumber?: string;
    error?: string;
  }[];
}

export class ImportExecutionService {
  private static buildRowRequestId(
    fileName: string,
    rowIndex: number,
    customerKey: string,
    orderDate: string,
    quantity: number,
    sellingCost: number
  ): string {
    const hash = crypto
      .createHash('sha256')
      .update(`${fileName}|${rowIndex}|${customerKey}|${orderDate}|${quantity}|${sellingCost}`)
      .digest('hex')
      .slice(0, 20);
    return `IMPORT:${hash}`;
  }

  /**
   * Execute bulk import safely inside transactions using unified FIFO stock allocation and idempotency.
   */
  static async executeImport(params: ImportExecutionParams): Promise<ImportExecutionResult> {
    const { validatedRows, mode, batchResolutions = {}, fileName, fileSize, mappingUsed, options, user } = params;

    const historyCount = await prisma.importHistory.count();
    const importId = `IMP-2026-${String(historyCount + 1).padStart(4, '0')}`;

    const resolvedBatchMap = await BatchResolutionService.applyBatchResolutions(batchResolutions, user?.id);

    const allDbBatches = await prisma.batch.findMany({
      where: { isArchived: false },
      select: { id: true, batchNumber: true, remainingQty: true },
    });
    const batchLookup = new Map<string, { id: string; batchNumber: string }>();
    for (const b of allDbBatches) {
      batchLookup.set(b.batchNumber.toUpperCase().trim(), b);
    }

    const defaultProduct = await prisma.product.findFirst();
    const allProducts = await prisma.product.findMany();

    let currentOrderSequence = (await SalesStockService.getNextOrderSequence(prisma, 'SO-2026-')) - 1;

    const customerNameMap = new Map<string, string>();
    const existingCustomers = await prisma.customer.findMany({
      select: { id: true, customerId: true, name: true },
    });
    for (const c of existingCustomers) {
      customerNameMap.set(normalizeCustomerNameKey(c.name), c.id);
    }
    let nextCustomerNumber = getNextCustomerCodeNumber(existingCustomers, existingCustomers.length);

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const rowResults: ImportExecutionResult['rowResults'] = [];
    const errorRecords: any[] = [];
    const importedSampleRows: any[] = [];

    const validRowsToProcess: ValidatedRow[] = [];
    for (const row of validatedRows) {
      if (!row.isValid) {
        failedCount++;
        rowResults.push({
          rowIndex: row.rowIndex,
          customerName: row.normalizedData.customerName || 'Unknown',
          action: 'FAILED',
          error: row.errors.map((e) => `${e.field}: ${e.message}`).join('; '),
        });
        errorRecords.push({
          row: row.rowIndex,
          customer: row.normalizedData.customerName,
          data: row.rawRow,
          errors: row.errors,
          suggestedFix: row.errors.map((e) => e.suggestedFix).filter(Boolean).join('; '),
        });
      } else {
        validRowsToProcess.push(row);
      }
    }

    for (const row of validRowsToProcess) {
      let cachedCustomerEntry: [string, string] | null = null;
      await prisma
        .$transaction(
          async (tx) => {
            const {
              customerName,
              batchUsed,
              orderDate,
              deliveryDate,
              type,
              quantity,
              productionCost,
              sellingCost,
              marginPct,
              marginAmount,
              totalSellingCost,
              status,
              qtyUnits,
              credit,
              unmappedFields,
            } = row.normalizedData;

            const cleanCustomerName = normalizeWhitespace(customerName);
            const custKey = normalizeCustomerNameKey(cleanCustomerName);
            let customerId = customerNameMap.get(custKey);
            if (!customerId) {
              const customerIdCode = `CUST-${String(nextCustomerNumber).padStart(4, '0')}`;
              nextCustomerNumber++;
              const newCustomer = await tx.customer.create({
                data: {
                  customerId: customerIdCode,
                  name: cleanCustomerName,
                  notes: 'Created automatically during Order Import',
                },
              });
              customerId = newCustomer.id;
              cachedCustomerEntry = [custKey, customerId];
            }

            const matchedProduct =
              allProducts.find(
                (p) =>
                  p.name.toLowerCase().includes(type.toLowerCase()) ||
                  type.toLowerCase().includes(p.name.toLowerCase())
              ) || defaultProduct;
            const productId = matchedProduct?.id || '';

            const batchNames = BatchResolutionService.splitBatchNames(batchUsed);
            const preferredBatchIds: string[] = [];
            const finalBatchDisplayNames: string[] = [];

            for (const bName of batchNames) {
              const resolved = resolvedBatchMap[bName];
              if (resolved?.batchId) {
                preferredBatchIds.push(resolved.batchId);
                finalBatchDisplayNames.push(resolved.batchNumber);
              } else {
                const dbMatch = batchLookup.get(bName.toUpperCase().trim());
                if (dbMatch) {
                  preferredBatchIds.push(dbMatch.id);
                  finalBatchDisplayNames.push(dbMatch.batchNumber);
                } else {
                  finalBatchDisplayNames.push(bName);
                }
              }
            }

            const batchDisplayStr =
              finalBatchDisplayNames.length > 0 ? finalBatchDisplayNames.join(', ') : batchUsed;

            const calculatedTotalSellingCost =
              quantity > 0 && sellingCost > 0
                ? Math.round(quantity * sellingCost * 100) / 100
                : totalSellingCost || sellingCost;

            const notesObj = {
              type,
              productId,
              weightPerUnit: 1,
              quantityUnits: qtyUnits !== undefined ? qtyUnits : quantity,
              totalWeightKg: quantity,
              productionCostPerKg: productionCost > 0 ? productionCost.toFixed(2) : '0',
              productionCost: productionCost.toFixed(2),
              unitSellingPrice: sellingCost.toFixed(2),
              sellingCost: sellingCost.toFixed(2),
              totalSellingCost: calculatedTotalSellingCost.toFixed(2),
              profitAmt: marginAmount,
              margin: `${marginPct}% (\u20b9${marginAmount.toFixed(2)})`,
              creditNotes: credit !== undefined ? String(credit) : '',
              batchUsed: batchDisplayStr,
              importedFrom: fileName,
              importId,
              unmappedFields,
            };

            const orderDateObj = new Date(orderDate);
            const deliveryDateObj = deliveryDate ? new Date(deliveryDate) : null;

            const requestId = this.buildRowRequestId(
              fileName,
              row.rowIndex,
              custKey,
              orderDate,
              quantity,
              sellingCost
            );

            const existingIdempotent = await tx.salesOrder.findUnique({
              where: { requestId },
              select: { id: true, orderNumber: true },
            });
            if (existingIdempotent) {
              skippedCount++;
              rowResults.push({
                rowIndex: row.rowIndex,
                customerName,
                orderNumber: existingIdempotent.orderNumber,
                action: 'SKIPPED',
                error: 'Idempotent skip - row already imported with same fingerprint',
              });
              return;
            }

            if (row.isDuplicate) {
              if (mode === 'ADD_NEW') {
                skippedCount++;
                rowResults.push({
                  rowIndex: row.rowIndex,
                  customerName,
                  action: 'SKIPPED',
                  error: 'Duplicate detected - skipped in Add New mode',
                });
                return;
              } else if (mode === 'UPDATE_EXISTING' || mode === 'ADD_AND_UPDATE') {
                let existingOrder = null;
                if (row.existingOrderId) {
                  existingOrder = await tx.salesOrder.findUnique({
                    where: { id: row.existingOrderId },
                  });
                }
                if (!existingOrder) {
                  existingOrder = await tx.salesOrder.findFirst({
                    where: { customerId, orderDate: orderDateObj },
                  });
                }

                if (existingOrder) {
                  const updatedUnitPrice =
                    quantity > 0 ? Math.round((calculatedTotalSellingCost / quantity) * 10000) / 10000 : sellingCost;
                  const explicitCredit =
                    credit !== undefined && credit !== null ? Math.max(0, Math.round(Number(credit) * 100) / 100) : undefined;
                  const updatedPaid =
                    explicitCredit !== undefined
                      ? Math.max(0, Math.round((calculatedTotalSellingCost - explicitCredit) * 100) / 100)
                      : undefined;

                  await SalesStockService.updateSalesOrder(tx, {
                    orderId: existingOrder.id,
                    userId: user?.id ?? null,
                    deliveryDate: deliveryDateObj,
                    status: status as any,
                    quantity,
                    weightPerUnit: 1,
                    unitPrice: updatedUnitPrice,
                    totalAmount: calculatedTotalSellingCost,
                    ...(explicitCredit !== undefined
                      ? {
                          outstanding: explicitCredit,
                          creditAmount: explicitCredit,
                          paidAmount: updatedPaid,
                        }
                      : {}),
                    expectedStockVersion: existingOrder.stockVersion,
                    notes: notesObj,
                  });

                  updatedCount++;
                  rowResults.push({
                    rowIndex: row.rowIndex,
                    customerName,
                    orderNumber: existingOrder.orderNumber,
                    action: 'UPDATED',
                  });
                  return;
                }
              }
            }

            if (mode === 'UPDATE_EXISTING') {
              skippedCount++;
              rowResults.push({
                rowIndex: row.rowIndex,
                customerName,
                action: 'SKIPPED',
                error: 'Order does not exist in database',
              });
              return;
            }

            if (!productId) {
              throw new Error('No product available for imported sales item');
            }

            currentOrderSequence++;
            const orderNumber = `SO-2026-${String(currentOrderSequence).padStart(4, '0')}`;
            const unitPrice = quantity > 0 ? calculatedTotalSellingCost / quantity : sellingCost;

            const { order: createdOrder } = await SalesStockService.createSalesOrder(tx, {
              orderNumber,
              customerId,
              orderDate: orderDateObj,
              deliveryDate: deliveryDateObj,
              status: (status as any) || 'DELIVERED',
              paymentMethod: credit && credit > 0 ? 'CREDIT' : 'CASH',
              paidAmount:
                credit !== undefined ? Math.max(0, calculatedTotalSellingCost - credit) : calculatedTotalSellingCost,
              notesObj,
              requestId,
              createdBy: user?.id ?? null,
              createdByName: user?.name || user?.email || 'System Import',
              items: [
                {
                  productId,
                  quantity,
                  weightPerUnit: 1,
                  unitPrice,
                  discount: 0,
                  preferredBatchIds,
                },
              ],
            });

            createdCount++;
            rowResults.push({
              rowIndex: row.rowIndex,
              customerName,
              orderNumber: createdOrder.orderNumber,
              action: 'CREATED',
            });

            if (importedSampleRows.length < 15) {
              importedSampleRows.push({
                row: row.rowIndex,
                orderNumber: createdOrder.orderNumber,
                customerName,
                orderDate,
                type,
                quantity,
                totalAmount: totalSellingCost || sellingCost,
                status,
              });
            }
          },
          { maxWait: 10000, timeout: 30000 }
        )
        .then(() => {
          if (cachedCustomerEntry) {
            customerNameMap.set(cachedCustomerEntry[0], cachedCustomerEntry[1]);
          }
        })
        .catch((err: any) => {
          failedCount++;
          rowResults.push({
            rowIndex: row.rowIndex,
            customerName: row.normalizedData.customerName || 'Unknown',
            action: 'FAILED',
            error: err.message || 'Database error during insertion',
          });
          errorRecords.push({
            row: row.rowIndex,
            customer: row.normalizedData.customerName,
            data: row.rawRow,
            errors: [{ field: 'Database', message: err.message || 'Insertion failed' }],
          });
        });
    }

    const overallStatus =
      failedCount === 0 ? 'COMPLETED' : createdCount + updatedCount > 0 ? 'PARTIAL' : 'FAILED';

    await prisma.importHistory.create({
      data: {
        importId,
        module: 'ORDERS',
        fileName,
        fileSize: fileSize || 0,
        status: overallStatus,
        totalRows: validatedRows.length,
        createdCount,
        updatedCount,
        skippedCount,
        failedCount,
        mode,
        mappingUsed: JSON.stringify(mappingUsed),
        summary: JSON.stringify({
          createdCount,
          updatedCount,
          skippedCount,
          failedCount,
          totalRows: validatedRows.length,
          options,
        }),
        errors: JSON.stringify(errorRecords),
        importedData: JSON.stringify(importedSampleRows),
        userId: user?.id,
        userName: user?.name || user?.email || 'User',
      },
    });

    try {
      await prisma.activityLog.create({
        data: {
          module: 'Sales',
          action: 'CREATE',
          title: `Bulk Imported ${createdCount + updatedCount} Orders (${importId})`,
          description: `File: ${fileName} | Created: ${createdCount}, Updated: ${updatedCount}, Skipped: ${skippedCount}, Failed: ${failedCount}`,
          userId: user?.id,
          iconType: 'file-text',
          iconColor: '#22C55E',
          priority: failedCount > 0 ? 'normal' : 'low',
        },
      });
    } catch (e) {}

    return {
      importId,
      status: overallStatus,
      totalRows: validatedRows.length,
      createdCount,
      updatedCount,
      skippedCount,
      failedCount,
      rowResults,
    };
  }
}
