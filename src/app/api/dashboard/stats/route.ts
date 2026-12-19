import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventorySummaryService, round2 } from '@/lib/services/inventory';
import { summarizeSalesOrdersWeight } from '@/lib/sales-weight-summary';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const url = new URL(req.url);
    const period = url.searchParams.get('period') || 'this_month';
    const customStart = url.searchParams.get('startDate');
    const customEnd = url.searchParams.get('endDate');

    const now = new Date();
    let rangeStart: Date;
    let rangeEnd: Date;
    let prevRangeStart: Date;
    let prevRangeEnd: Date;
    let periodLabel = 'This Month';

    // ── Calculate Date Range based on Period ──
    if (period === 'today') {
      periodLabel = 'Today';
      rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

      prevRangeStart = new Date(rangeStart);
      prevRangeStart.setDate(prevRangeStart.getDate() - 1);
      prevRangeEnd = new Date(rangeEnd);
      prevRangeEnd.setDate(prevRangeEnd.getDate() - 1);
    } else if (period === 'yesterday') {
      periodLabel = 'Yesterday';
      rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);

      prevRangeStart = new Date(rangeStart);
      prevRangeStart.setDate(prevRangeStart.getDate() - 1);
      prevRangeEnd = new Date(rangeEnd);
      prevRangeEnd.setDate(prevRangeEnd.getDate() - 1);
    } else if (period === 'this_week') {
      periodLabel = 'This Week';
      const dayOfWeek = now.getDay(); // 0 is Sunday
      const diff = now.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1); // Monday
      rangeStart = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), now.getMonth(), diff + 6, 23, 59, 59, 999);

      prevRangeStart = new Date(rangeStart);
      prevRangeStart.setDate(prevRangeStart.getDate() - 7);
      prevRangeEnd = new Date(rangeEnd);
      prevRangeEnd.setDate(prevRangeEnd.getDate() - 7);
    } else if (period === 'last_month') {
      periodLabel = 'Last Month';
      rangeStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);

      prevRangeStart = new Date(now.getFullYear(), now.getMonth() - 2, 1, 0, 0, 0, 0);
      prevRangeEnd = new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59, 999);
    } else if (period === 'this_quarter') {
      periodLabel = 'This Quarter';
      const currentQuarter = Math.floor(now.getMonth() / 3);
      rangeStart = new Date(now.getFullYear(), currentQuarter * 3, 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), (currentQuarter + 1) * 3, 0, 23, 59, 59, 999);

      prevRangeStart = new Date(now.getFullYear(), (currentQuarter - 1) * 3, 1, 0, 0, 0, 0);
      prevRangeEnd = new Date(now.getFullYear(), currentQuarter * 3, 0, 23, 59, 59, 999);
    } else if (period === 'this_year') {
      periodLabel = 'This Year';
      rangeStart = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);

      prevRangeStart = new Date(now.getFullYear() - 1, 0, 1, 0, 0, 0, 0);
      prevRangeEnd = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999);
    } else if (period === 'all_time') {
      periodLabel = 'All Time';
      rangeStart = new Date(2020, 0, 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear() + 1, 11, 31, 23, 59, 59, 999);

      prevRangeStart = new Date(2019, 0, 1, 0, 0, 0, 0);
      prevRangeEnd = new Date(2019, 11, 31, 23, 59, 59, 999);
    } else if (customStart || customEnd) {
      periodLabel = 'Custom Range';
      rangeStart = customStart ? new Date(new Date(customStart).setHours(0, 0, 0, 0)) : new Date(now.getFullYear(), now.getMonth(), 1);
      rangeEnd = customEnd ? new Date(new Date(customEnd).setHours(23, 59, 59, 999)) : new Date(now);

      const duration = rangeEnd.getTime() - rangeStart.getTime();
      prevRangeEnd = new Date(rangeStart.getTime() - 1);
      prevRangeStart = new Date(prevRangeEnd.getTime() - duration);
    } else {
      // Default: this_month
      periodLabel = 'This Month';
      rangeStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      rangeEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

      prevRangeStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      prevRangeEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    }

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);

    // Fetch unified inventory summary alongside period SQL KPIs in parallel
    const [unifiedInventory, rawData, periodWeightOrders]: [any, any, any] = await Promise.all([
      InventorySummaryService.getSummary(prisma),
      prisma.$queryRaw`
      SELECT 
        (SELECT COALESCE(SUM("totalAmount"), 0) FROM "sales_orders" WHERE "orderDate" >= ${todayStart} AND "orderDate" <= ${todayEnd} AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "todaysSales",
        (SELECT COALESCE(SUM("totalAmount"), 0) FROM "sales_orders" WHERE "orderDate" >= ${rangeStart} AND "orderDate" <= ${rangeEnd} AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "periodSales",
        (SELECT COALESCE(SUM("amount"), 0) FROM "expenses" WHERE "date" >= ${rangeStart} AND "date" <= ${rangeEnd}) as "periodExpenses",
        (SELECT COALESCE(SUM("amount"), 0) FROM "expenses" WHERE "date" >= ${todayStart} AND "date" <= ${todayEnd}) as "todaysExpenses",
        (SELECT COALESCE(SUM("totalCost"), 0) FROM "productions" WHERE "date" >= ${rangeStart} AND "date" <= ${rangeEnd}) as "periodProductionCost",
        (SELECT COUNT(*) FROM "sales_orders" WHERE "status" IN ('PENDING', 'CONFIRMED', 'IN_PRODUCTION', 'READY')) as "ordersPending",
        (SELECT COUNT(*) FROM "sales_orders" WHERE "status" = 'DELIVERED' AND "orderDate" >= ${rangeStart} AND "orderDate" <= ${rangeEnd}) as "ordersDelivered",
        (SELECT COUNT(*) FROM "customers") as "totalCustomers",
        (SELECT COUNT(*) FROM "customers" WHERE "status" = 'ACTIVE') as "activeCustomers",
        (SELECT COALESCE(SUM("outstanding"), 0) FROM "sales_orders" WHERE "outstanding" > 0 AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "outstandingCredit",
        (SELECT COALESCE(SUM("quantityProduced"), 0) FROM "productions" WHERE "date" >= ${todayStart} AND "date" <= ${todayEnd}) as "productionToday",
        (SELECT COALESCE(SUM("quantityProduced"), 0) FROM "productions" WHERE "date" >= ${rangeStart} AND "date" <= ${rangeEnd}) as "productionPeriod",
        (SELECT COUNT(*) FROM "attendance" WHERE "date" >= ${todayStart} AND "date" <= ${todayEnd} AND "status" IN ('PRESENT', 'LATE')) as "employeeAttendanceToday",
        (SELECT COALESCE(SUM("totalAmount"), 0) FROM "sales_orders" WHERE "orderDate" >= ${prevRangeStart} AND "orderDate" <= ${prevRangeEnd} AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "prevPeriodSales",
        (SELECT COALESCE(SUM("amount"), 0) FROM "expenses" WHERE "date" >= ${prevRangeStart} AND "date" <= ${prevRangeEnd}) as "prevPeriodExpenses",
        (SELECT COALESCE(SUM(("notes"::jsonb->>'profitAmt')::numeric), 0) FROM "sales_orders" WHERE "orderDate" >= ${todayStart} AND "orderDate" <= ${todayEnd} AND "notes" IS NOT NULL AND "notes" != '' AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "todaysSalesMargin",
        (SELECT COALESCE(SUM(("notes"::jsonb->>'profitAmt')::numeric), 0) FROM "sales_orders" WHERE "orderDate" >= ${rangeStart} AND "orderDate" <= ${rangeEnd} AND "notes" IS NOT NULL AND "notes" != '' AND "status" NOT IN ('CANCELLED', 'RETURNED')) as "periodSalesMargin"
    `,
      prisma.salesOrder.findMany({
        where: { orderDate: { gte: rangeStart, lte: rangeEnd } },
        select: {
          status: true,
          totalAmount: true,
          paidAmount: true,
          outstanding: true,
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
    ]);

    const periodSoldKg = summarizeSalesOrdersWeight(periodWeightOrders).totalSoldKg;
    const totalSoldKg = round2(unifiedInventory.totals.totalAttributedSalesKg);
    const totalProducedKg = unifiedInventory.totals.totalProducedKg;

    const row = rawData[0];
    const todaysSales = Number(row.todaysSales || 0);
    const periodSales = Number(row.periodSales || 0);
    const periodExpenses = Number(row.periodExpenses || 0);
    const todaysExpenses = Number(row.todaysExpenses || 0);
    const periodProductionCost = Number(row.periodProductionCost || 0);
    const waxStock = unifiedInventory.totals.batchWaxStockKg;
    const finishedGoodsStock = unifiedInventory.totals.positiveBatchRemainingKg;
    const inventoryValue = unifiedInventory.totals.totalInventoryValue;
    const outstandingCredit = Number(row.outstandingCredit || 0);
    const productionToday = Number(row.productionToday || 0);
    const productionPeriod = Number(row.productionPeriod || 0);
    const prevPeriodSales = Number(row.prevPeriodSales || 0);
    const prevPeriodExpenses = Number(row.prevPeriodExpenses || 0);
    const ordersPending = Number(row.ordersPending || 0);
    const ordersDelivered = Number(row.ordersDelivered || 0);
    const totalCustomers = Number(row.totalCustomers || 0);
    const activeCustomers = Number(row.activeCustomers || 0);
    const employeeAttendanceToday = Number(row.employeeAttendanceToday || 0);
    const todaysSalesMargin = Number(row.todaysSalesMargin || 0);
    const periodSalesMargin = Number(row.periodSalesMargin || 0);

    // Profit = Actual sales margin (from order notes) - Expenses
    const periodProfit = periodSalesMargin - periodExpenses;
    const grossMargin = periodSalesMargin > 0 ? Math.round((periodProfit / periodSalesMargin) * 100 * 10) / 10 : 0;
    const todaysProfit = Math.round(todaysSalesMargin - todaysExpenses);

    const salesChange = prevPeriodSales > 0 ? Math.round(((periodSales - prevPeriodSales) / prevPeriodSales) * 100 * 10) / 10 : 0;
    const expenseChange = prevPeriodExpenses > 0 ? Math.round(((periodExpenses - prevPeriodExpenses) / prevPeriodExpenses) * 100 * 10) / 10 : 0;

    // Charts queries filtered by selected period
    const [salesTrendRows, topSales, expenseByCat, recentSales] = await Promise.all([
      prisma.$queryRaw`
        SELECT date_trunc('month', "orderDate") as "monthDate", SUM("totalAmount") as "totalAmount"
        FROM "sales_orders"
        WHERE "orderDate" >= ${sixMonthsAgo} AND "status" NOT IN ('CANCELLED', 'RETURNED')
        GROUP BY date_trunc('month', "orderDate")
        ORDER BY "monthDate" ASC
      `,
      prisma.salesOrder.groupBy({
        by: ['customerId'],
        _sum: { totalAmount: true },
        where: { orderDate: { gte: rangeStart, lte: rangeEnd }, status: { notIn: ['CANCELLED', 'RETURNED'] } },
        orderBy: { _sum: { totalAmount: 'desc' } },
        take: 10,
      }),
      prisma.expense.groupBy({
        by: ['categoryId'],
        _sum: { amount: true },
        where: { date: { gte: rangeStart, lte: rangeEnd } },
        orderBy: { _sum: { amount: 'desc' } },
      }),
      prisma.salesOrder.groupBy({
        by: ['orderDate'],
        _sum: { totalAmount: true },
        where: { orderDate: { gte: rangeStart, lte: rangeEnd }, status: { notIn: ['CANCELLED', 'RETURNED'] } },
        orderBy: { orderDate: 'asc' },
      })
    ]);

    // 1) 6-month sales trend
    const salesTrendMap = new Map((salesTrendRows as any[]).map(r => [
      new Date(r.monthDate).toLocaleString('en-IN', { month: 'short' }),
      Number(r.totalAmount || 0)
    ]));
    
    const salesTrend = [];
    for (let i = 5; i >= 0; i--) {
      const monthStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mLabel = monthStart.toLocaleString('en-IN', { month: 'short' });
      salesTrend.push({
        month: mLabel,
        sales: salesTrendMap.get(mLabel) || 0,
      });
    }

    // 2) Top Customers mapping
    const topCustomerIds = topSales.map(s => s.customerId);
    const topCustomersData = await prisma.customer.findMany({
      where: { id: { in: topCustomerIds } },
      select: { id: true, name: true },
    });
    const topCustomersMap = new Map(topCustomersData.map(c => [c.id, c.name]));
    const topCustomers = topSales
      .map(s => ({
        name: topCustomersMap.get(s.customerId) || 'Unknown',
        TotalSales: s._sum.totalAmount || 0,
      }))
      .filter(c => c.TotalSales > 0);

    // 3) Expense breakdown by category
    const catIds = expenseByCat.map(e => e.categoryId);
    const categories = catIds.length > 0
      ? await prisma.expenseCategory.findMany({ where: { id: { in: catIds } } })
      : [];
    const catMap = new Map(categories.map(c => [c.id, c.name]));
    const expenseBreakdown = expenseByCat.map(e => ({
      category: catMap.get(e.categoryId) || 'Other',
      amount: e._sum.amount || 0,
    }));

    // 4) Period Daily Sales Trend
    const salesDayMap = new Map<string, number>();
    recentSales.forEach(s => {
      salesDayMap.set(s.orderDate.toISOString().split('T')[0], s._sum.totalAmount || 0);
    });

    const daysDiff = Math.min(31, Math.max(1, Math.ceil((rangeEnd.getTime() - rangeStart.getTime()) / (1000 * 60 * 60 * 24))));
    const dailySalesTrend = [];
    for (let i = 0; i < daysDiff; i++) {
      const d = new Date(rangeStart);
      d.setDate(rangeStart.getDate() + i);
      const dateStr = d.toISOString().split('T')[0];
      dailySalesTrend.push({ date: dateStr, TotalSales: salesDayMap.get(dateStr) || 0 });
    }

    // 5) Production vs Sales by batch (canonical attributed sales, non-negative remaining matching Batches UI)
    const productionVsSales = unifiedInventory.batches
      .slice(-5)
      .map((b: any) => ({
        batchName: b.batchNumber,
        Produced: b.producedQty,
        Sold: b.totalAttributedSalesKg,
        Remaining: b.positiveRemainingKg,
      }));

    // 6) Inventory health (exact signed balances from unified service)
    const inventoryHealth = [
      { name: 'Wax Stock', amount: round2(waxStock) },
      { name: 'Candle Remaining', amount: round2(finishedGoodsStock) },
    ];

    // 7) Period financials
    const monthlyFinancials = [
      { name: 'Sales', amount: Math.round(periodSales) },
      { name: 'Profit', amount: Math.round(periodProfit) },
      { name: 'Expenses', amount: Math.round(periodExpenses) },
    ];

    return jsonResponse({
      periodInfo: {
        period,
        label: periodLabel,
        startDate: rangeStart.toISOString().split('T')[0],
        endDate: rangeEnd.toISOString().split('T')[0],
      },
      kpis: {
        todaysSales: Math.round(todaysSales),
        todaysProfit: Math.round(todaysProfit),
        monthlySales: Math.round(periodSales), // Matches period
        monthlyProfit: Math.round(periodProfit),
        monthlyExpenses: Math.round(periodExpenses),
        grossMargin,
        currentWaxStock: round2(waxStock),
        finishedGoodsStock: round2(finishedGoodsStock),
        totalSoldKg,
        totalProducedKg,
        periodSoldKg,
        signedFinishedGoodsStockKg: unifiedInventory.totals.signedNetCandleRemainingKg,
        positiveBatchRemainingKg: unifiedInventory.totals.positiveBatchRemainingKg,
        negativeBatchDiscrepancyKg: unifiedInventory.totals.negativeBatchDiscrepancyKg,
        negativeBatchCount: unifiedInventory.totals.negativeBatchCount,
        excessOversellKg: unifiedInventory.totals.totalExcessOversellKg,
        ordersPending,
        ordersDelivered,
        totalCustomers,
        activeCustomers,
        outstandingCredit: Math.round(outstandingCredit),
        inventoryValue: round2(inventoryValue),
        productionToday: Math.round(productionToday),
        productionThisMonth: Math.round(productionPeriod),
        employeeAttendance: employeeAttendanceToday,
        salesChange,
        expenseChange,
      },
      inventorySummary: unifiedInventory.totals,
      charts: {
        monthlyFinancials,
        customerOrders: topCustomers,
        inventoryHealth,
        salesTrend: dailySalesTrend,
        productionVsSales,
        expenseBreakdown,
        monthlySalesTrend: salesTrend,
      },
    });
  } catch (err: any) {
    console.error('Dashboard stats error:', err);
    return errorResponse(err.message || 'Failed to fetch dashboard stats', 500);
  }
}
