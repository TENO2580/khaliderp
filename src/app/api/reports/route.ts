import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventorySummaryService, round2 } from '@/lib/services/inventory';
import { getOrderNetWeightKg, summarizeProfitAndMargin, summarizeSalesOrdersWeight } from '@/lib/sales-weight-summary';

export const dynamic = 'force-dynamic';


export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const type = url.searchParams.get('type') || 'sales';

  try {
    switch (type) {
      case 'sales': {
        const [orders, unifiedInventory] = await Promise.all([
          prisma.salesOrder.findMany({
            orderBy: { orderDate: 'desc' },
            select: {
              id: true,
              orderNumber: true,
              orderDate: true,
              totalAmount: true,
              paidAmount: true,
              outstanding: true,
              status: true,
              paymentStatus: true,
              notes: true,
              customer: { select: { name: true } },
              items: {
                select: {
                  quantity: true,
                  returnedQty: true,
                  weightPerUnit: true,
                  totalWeightKg: true,
                  product: { select: { name: true, weightKg: true } },
                },
              },
            },
          }),
          InventorySummaryService.getSummary(prisma),
        ]);
        const weightSummary = summarizeSalesOrdersWeight(orders);
        return jsonResponse({
          summary: {
            totalRevenue: weightSummary.totalRevenue,
            totalPaid: weightSummary.totalPaid,
            totalOutstanding: weightSummary.totalOutstanding,
            orderCount: weightSummary.totalOrders,
            activeOrderCount: weightSummary.activeOrders,
            totalSoldKg: weightSummary.totalSoldKg,
            totalProducedKg: unifiedInventory.totals.totalProducedKg,
            remainingCandleKg: unifiedInventory.totals.positiveBatchRemainingKg,
          },
          productBreakdown: weightSummary.productBreakdown,
          rows: orders.map((o) => ({
            id: o.id,
            orderNumber: o.orderNumber,
            customer: o.customer?.name || 'N/A',
            date: o.orderDate,
            weightKg: round2(getOrderNetWeightKg(o)),
            amount: Number(o.totalAmount || 0),
            paid: Number(o.paidAmount || 0),
            outstanding: Number(o.outstanding || 0),
            status: o.status,
            paymentStatus: o.paymentStatus,
          })),
        });
      }

      case 'customer': {
        const [customers, activeCount, leadCount, totalCount, outAgg] = await Promise.all([
          prisma.customer.findMany({
            select: { id: true, customerId: true, name: true, phone: true, type: true, status: true, outstanding: true, salesOrders: { select: { totalAmount: true } } },
            orderBy: { name: 'asc' },
          }),
          prisma.customer.count({ where: { status: 'ACTIVE' } }),
          prisma.customer.count({ where: { status: 'LEAD' } }),
          prisma.customer.count(),
          prisma.customer.aggregate({ _sum: { outstanding: true } })
        ]);
        const inactiveCount = totalCount - activeCount - leadCount;
        const totalOutstanding = outAgg._sum.outstanding || 0;
        return jsonResponse({
          summary: { total: totalCount, active: activeCount, leads: leadCount, inactive: inactiveCount, totalOutstanding },
          rows: customers.map((c) => ({
            id: c.id,
            customerId: c.customerId,
            name: c.name,
            phone: c.phone,
            type: c.type,
            status: c.status,
            outstanding: Number(c.outstanding || 0),
            totalOrders: c.salesOrders.length,
            totalRevenue: c.salesOrders.reduce((s, o) => s + Number(o.totalAmount || 0), 0),
          })),
        });
      }

      case 'profit': {
        const [orders, prodAgg, expenseAgg] = await Promise.all([
          prisma.salesOrder.findMany({
            select: {
              status: true,
              totalAmount: true,
              notes: true,
              items: {
                select: {
                  quantity: true,
                  returnedQty: true,
                  product: { select: { totalProdCost: true } },
                },
              },
            },
          }),
          prisma.production.aggregate({ _sum: { totalCost: true, quantityProduced: true } }),
          prisma.expense.aggregate({ _sum: { amount: true } }),
        ]);

        const profitSummary = summarizeProfitAndMargin(
          orders,
          Number(expenseAgg._sum.amount || 0),
          Number(prodAgg._sum.totalCost || 0)
        );

        return jsonResponse({
          summary: {
            revenue: profitSummary.revenue,
            productionCost: profitSummary.costOfGoodsSold,
            expenses: profitSummary.expenses,
            grossProfit: profitSummary.grossProfit,
            netProfit: profitSummary.netProfit,
            grossMargin: profitSummary.grossMargin,
            netMargin: profitSummary.netMargin,
          },
          profitMeta: {
            factoryProductionSpend: profitSummary.factoryProductionSpend,
            activeOrders: profitSummary.activeOrders,
          },
          rows: [
            { metric: 'Total Revenue', value: profitSummary.revenue },
            { metric: 'Cost of Goods Sold (Sold Stock)', value: profitSummary.costOfGoodsSold },
            { metric: 'Gross Profit', value: profitSummary.grossProfit },
            { metric: 'Operating Expenses', value: profitSummary.expenses },
            { metric: 'Net Profit', value: profitSummary.netProfit },
            { metric: 'Gross Margin %', value: profitSummary.grossMargin },
            { metric: 'Net Margin %', value: profitSummary.netMargin },
          ],
        });
      }

      case 'expense': {
        const expensesByCategory = await prisma.expense.groupBy({
          by: ['categoryId'],
          _sum: { amount: true },
          _count: true,
        });
        const catIds = expensesByCategory.map((e) => e.categoryId);
        const categories = catIds.length > 0 ? await prisma.expenseCategory.findMany({ where: { id: { in: catIds } } }) : [];
        const catMap = Object.fromEntries(categories.map((c) => [c.id, c.name]));
        const totalExpenses = expensesByCategory.reduce((s, e) => s + Number(e._sum.amount || 0), 0);
        return jsonResponse({
          summary: { totalExpenses, categoryCount: expensesByCategory.length },
          rows: expensesByCategory.map((e) => ({
            category: catMap[e.categoryId] || 'Unknown',
            amount: e._sum.amount || 0,
            count: e._count,
            percentage: totalExpenses > 0 ? (Number(e._sum.amount || 0) / totalExpenses) * 100 : 0,
          })),
        });
      }

      case 'inventory': {
        const [unified, rawMaterials] = await Promise.all([
          InventorySummaryService.getSummary(prisma),
          prisma.rawMaterial.findMany({
            orderBy: { name: 'asc' },
            select: { name: true, currentStock: true, unit: true, unitCost: true, reorderLevel: true },
          }),
        ]);

        return jsonResponse({
          summary: {
            finishedGoodsValue: unified.totals.finishedGoodsValue,
            rawMaterialValue: unified.totals.rawMaterialValue,
            totalValue: unified.totals.totalInventoryValue,
            signedNetCandleRemainingKg: unified.totals.signedNetCandleRemainingKg,
            positiveBatchRemainingKg: unified.totals.positiveBatchRemainingKg,
            negativeBatchDiscrepancyKg: unified.totals.negativeBatchDiscrepancyKg,
            totalExcessOversellKg: unified.totals.totalExcessOversellKg,
            batchWaxStockKg: unified.totals.batchWaxStockKg,
            rawMaterialWaxStockKg: unified.totals.rawMaterialWaxStockKg,
            negativeBatchCount: unified.totals.negativeBatchCount,
          },
          rows: [
            ...unified.batches.map((b) => {
              const usedWaxCost = (b.waxInitialQty - b.waxStock) * b.waxRate;
              const unitCost = b.producedQty > 0 ? round2(usedWaxCost / b.producedQty) : b.waxRate;
              return {
                type: 'Finished Good',
                name: b.productName ? `${b.batchNumber} (${b.productName})` : b.batchNumber,
                batchNumber: b.batchNumber,
                producedQty: b.producedQty,
                soldQty: b.totalAttributedSalesKg,
                excessOversellKg: b.excessOversellKg,
                stock: b.remainingQty, // signed balance (never hidden by MAX(0, ...))
                unit: 'KG',
                unitCost,
                totalValue: round2(b.positiveRemainingKg * unitCost),
                reorderLevel: 0,
                lowStock: b.remainingQty <= 0,
              };
            }),
            ...unified.batches
              .filter((b) => Math.abs(b.waxStock) > 0.0001)
              .map((b) => ({
                type: 'Raw Material',
                name: `${b.batchNumber} — Batch Wax Stock`,
                stock: b.waxStock,
                unit: 'KG',
                unitCost: b.waxRate,
                totalValue: round2(b.waxStock * b.waxRate),
                reorderLevel: 0,
                lowStock: b.waxStock <= 50,
              })),
            ...rawMaterials.map((r) => ({
              type: 'Raw Material',
              name: `${r.name} (Raw Material Ledger)`,
              stock: r.currentStock,
              unit: r.unit,
              unitCost: r.unitCost,
              totalValue: round2(r.currentStock * r.unitCost),
              reorderLevel: r.reorderLevel,
              lowStock: r.currentStock <= r.reorderLevel,
            })),
          ],
        });
      }

      case 'production': {
        const [unified, productions] = await Promise.all([
          InventorySummaryService.getSummary(prisma),
          prisma.production.findMany({
            orderBy: { date: 'desc' },
            select: {
              id: true,
              productionNumber: true,
              date: true,
              shift: true,
              waxUsed: true,
              quantityProduced: true,
              totalCost: true,
              costPerKg: true,
              margin: true,
              physicalOutputStatus: true,
              batch: { select: { batchNumber: true } },
              operator: { select: { name: true } },
            },
          }),
        ]);
        const totalQty = productions.reduce((s, p) => s + Number(p.quantityProduced || 0), 0);
        const totalCost = productions.reduce((s, p) => s + Number(p.totalCost || 0), 0);
        const avgCostPerKg = totalQty > 0 ? totalCost / totalQty : 0;
        return jsonResponse({
          summary: {
            totalProductions: productions.length,
            totalQty,
            totalCost,
            avgCostPerKg,
            batchProducedTotalKg: unified.totals.totalProducedKg,
            unverifiedProductionTotalKg: unified.totals.unverifiedProductionTotalKg,
            productionVsBatchGapKg: unified.totals.productionVsBatchGapKg,
          },
          rows: productions.map((p) => ({
            id: p.id,
            productionNumber: p.productionNumber,
            batchNumber: p.batch?.batchNumber || 'N/A',
            date: p.date,
            shift: p.shift,
            waxUsed: p.waxUsed,
            quantityProduced: Number(p.quantityProduced || 0),
            totalCost: Number(p.totalCost || 0),
            costPerKg: p.costPerKg,
            margin: p.margin,
            physicalOutputStatus: p.physicalOutputStatus,
            operator: p.operator?.name || 'N/A',
          })),
        });
      }

      case 'gst': {
        const invoices = await prisma.invoice.findMany({
          orderBy: { invoiceDate: 'desc' },
          select: { id: true, invoiceNumber: true, invoiceDate: true, totalAmount: true, totalGst: true, cgst: true, sgst: true, igst: true, customer: { select: { name: true } } },
        });
        const totalTaxable = invoices.reduce((s, i) => s + ((Number(i.totalAmount || 0) - Number(Number(i.totalGst || 0) || 0))), 0);
        const totalCgst = invoices.reduce((s, i) => s + Number(i.cgst || 0), 0);
        const totalSgst = invoices.reduce((s, i) => s + Number(i.sgst || 0), 0);
        const totalIgst = invoices.reduce((s, i) => s + Number(i.igst || 0), 0);
        const totalGst = invoices.reduce((s, i) => s + Number(i.totalGst || 0), 0);
        return jsonResponse({
          summary: { invoiceCount: invoices.length, totalTaxable, totalCgst, totalSgst, totalIgst, totalGst },
          rows: invoices.map((i) => ({
            id: i.id,
            invoiceNumber: i.invoiceNumber,
            customer: i.customer?.name || 'N/A',
            date: i.invoiceDate,
            taxableAmount: (Number(i.totalAmount || 0) - Number(Number(i.totalGst || 0) || 0)),
            cgst: Number(i.cgst || 0),
            sgst: Number(i.sgst || 0),
            igst: Number(i.igst || 0),
            totalGst: Number(i.totalGst || 0),
            totalAmount: i.totalAmount,
          })),
        });
      }

      case 'outstanding': {
        const customers = await prisma.customer.findMany({
          where: { outstanding: { gt: 0 } },
          orderBy: { outstanding: 'desc' },
          select: { id: true, customerId: true, name: true, phone: true, outstanding: true, creditLimit: true, invoices: { where: { outstanding: { gt: 0 } }, orderBy: { dueDate: 'asc' }, select: { dueDate: true } } },
        });
        const totalOutstanding = customers.reduce((s, c) => s + Number(c.outstanding || 0), 0);
        return jsonResponse({
          summary: { totalOutstanding, customersWithDues: customers.length },
          rows: customers.map((c) => ({
            id: c.id,
            customerId: c.customerId,
            name: c.name,
            phone: c.phone,
            outstanding: Number(c.outstanding || 0),
            creditLimit: c.creditLimit,
            invoiceCount: c.invoices.length,
            oldestDue: c.invoices.length > 0 ? c.invoices[0].dueDate : null,
          })),
        });
      }

      default:
        return errorResponse('Unknown report type', 400);
    }
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to generate report', 500);
  }
}
