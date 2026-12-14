import prisma from '@/lib/db';
import { computeGlobalCostPerKg, calculateProductPricing } from '@/lib/pricing-engine';
import { InventorySummaryService, round2, round4 } from '@/lib/services/inventory';
import { recordConnectorAuditLog, type VerifiedConnectorContext } from './auth';
import type { AiScopeKey } from './scopes';

export interface ConnectorToolDefinition {
  name: string;
  description: string;
  requiredScope: AiScopeKey;
  openapiPath: string;
  openapiMethod: 'get' | 'post';
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

export const CONNECTOR_TOOL_DEFS: ConnectorToolDefinition[] = [
  {
    name: 'get_business_overview',
    description:
      'Get executive KPIs for Tripidio ERP (Lakshmi Candles): revenue, collections, outstanding receivables, active customer count, finished candle inventory, and wax stock for a time period.',
    requiredScope: 'dashboard:read',
    openapiPath: '/overview',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year', 'all_time'],
          description: 'Time window for sales KPIs (default: this_month)',
        },
      },
    },
  },
  {
    name: 'get_inventory_and_batches',
    description:
      'Get finished candle stock levels, batch-wise produced vs sold vs remaining KG (using unified InventorySummaryService), plus raw materials and paraffin wax inventory.',
    requiredScope: 'inventory:read',
    openapiPath: '/inventory',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional filter by batch number or product/material name' },
      },
    },
  },
  {
    name: 'search_sales_orders',
    description:
      'Search and list sales orders with order number, customer, status, payment status, total amount, paid amount, outstanding balance, and line items.',
    requiredScope: 'sales:read',
    openapiPath: '/sales',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter by order number or customer name' },
        status: {
          type: 'string',
          enum: ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'RETURNED'],
          description: 'Filter by order status',
        },
        limit: { type: 'number', description: 'Max records to return (1-50, default 20)' },
      },
    },
  },
  {
    name: 'search_customers',
    description:
      'Search customer directory, delivery routes, status, outstanding receivable balance, and pending stock follow-ups.',
    requiredScope: 'customers:read',
    openapiPath: '/customers',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter by customer name, ID, owner, or phone' },
        route: { type: 'string', description: 'Filter by delivery route name' },
        onlyOverdue: { type: 'boolean', description: 'Set true to return only customers with open balances' },
        limit: { type: 'number', description: 'Max customers to return (1-50, default 20)' },
      },
    },
  },
  {
    name: 'get_production_runs',
    description:
      'List factory production runs with production number, date, quantity produced (KG), wax used (KG), shift, and batch allocations.',
    requiredScope: 'production:read',
    openapiPath: '/production',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter by production number or batch number' },
        limit: { type: 'number', description: 'Max production records to return (1-50, default 20)' },
      },
    },
  },
  {
    name: 'get_product_pricing',
    description:
      'List all candle products with unit weight, case quantity, MRP, and selling price. Includes 1 KG Global Costs and product margins only if cost details permission is enabled in Settings.',
    requiredScope: 'pricing:read',
    openapiPath: '/pricing',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter products by name or category' },
      },
    },
  },
  {
    name: 'get_purchases_and_suppliers',
    description:
      'List wax & raw material purchase orders, supplier details, procurement statuses, and outstanding payables.',
    requiredScope: 'purchase:read',
    openapiPath: '/purchases',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter by PO number or supplier name' },
        status: { type: 'string', description: 'Filter by PO status (e.g. DRAFT, ORDERED, RECEIVED)' },
        limit: { type: 'number', description: 'Max records to return (1-50, default 20)' },
      },
    },
  },
  {
    name: 'get_accounts_and_overdue',
    description:
      'View overdue receivables, supplier payables, and company expense entries with category breakdown.',
    requiredScope: 'accounts:read',
    openapiPath: '/accounts',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['all', 'receivables', 'payables', 'expenses'],
          description: 'Filter financial view (default: all)',
        },
        limit: { type: 'number', description: 'Max records per section (1-50, default 20)' },
      },
    },
  },
  {
    name: 'get_employees_summary',
    description:
      'Get employee roster by department/designation and recent daily attendance counts.',
    requiredScope: 'employees:read',
    openapiPath: '/employees',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Filter by department name' },
      },
    },
  },
  {
    name: 'get_reports_and_activity',
    description:
      'Get recent ERP activity log entries, bulk import history summary, and top customer/product aggregates.',
    requiredScope: 'reports:read',
    openapiPath: '/reports',
    openapiMethod: 'get',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max activity entries to return (1-30, default 15)' },
      },
    },
  },
  {
    name: 'create_customer_followup',
    description:
      'Save a follow-up reminder/note on an existing customer in Tripidio ERP (requires Customer Follow-up Write permission enabled in Settings).',
    requiredScope: 'actions:write',
    openapiPath: '/followups',
    openapiMethod: 'post',
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'Database ID or customer code (e.g. CUST-0001)' },
        type: {
          type: 'string',
          enum: ['CALL', 'VISIT', 'EMAIL', 'WHATSAPP', 'MEETING', 'OTHER'],
          description: 'Follow-up channel (default: CALL)',
        },
        notes: { type: 'string', description: 'Follow-up note or action summary' },
        nextDate: { type: 'string', description: 'Optional ISO date string (YYYY-MM-DD) for next follow-up' },
      },
      required: ['customerId', 'notes'],
    },
  },
];

export function getPermittedTools(effectiveScopes: Set<AiScopeKey>): ConnectorToolDefinition[] {
  return CONNECTOR_TOOL_DEFS.filter((t) => effectiveScopes.has(t.requiredScope));
}

function clampLimit(val: unknown, fallback = 20, max = 50): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

function resolvePeriodRange(period = 'this_month'): { start: Date; end: Date; label: string } {
  const now = new Date();
  if (period === 'today') {
    return {
      label: 'Today',
      start: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0),
      end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999),
    };
  }
  if (period === 'yesterday') {
    return {
      label: 'Yesterday',
      start: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0),
      end: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999),
    };
  }
  if (period === 'this_week') {
    const day = now.getDay();
    const diff = now.getDate() - day + (day === 0 ? -6 : 1);
    return {
      label: 'This Week',
      start: new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0, 0),
      end: new Date(now.getFullYear(), now.getMonth(), diff + 6, 23, 59, 59, 999),
    };
  }
  if (period === 'last_month') {
    return {
      label: 'Last Month',
      start: new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0),
      end: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999),
    };
  }
  if (period === 'this_year') {
    return {
      label: 'This Year',
      start: new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0),
      end: new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999),
    };
  }
  if (period === 'all_time') {
    return {
      label: 'All Time',
      start: new Date(2020, 0, 1, 0, 0, 0, 0),
      end: new Date(now.getFullYear() + 1, 11, 31, 23, 59, 59, 999),
    };
  }
  return {
    label: 'This Month',
    start: new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999),
  };
}

export class ConnectorPermissionError extends Error {
  statusCode: number;
  requiredScope: AiScopeKey;
  constructor(message: string, requiredScope: AiScopeKey, statusCode = 403) {
    super(message);
    this.statusCode = statusCode;
    this.requiredScope = requiredScope;
  }
}

export async function executeConnectorTool(
  toolName: string,
  rawArgs: Record<string, any> | undefined,
  ctx: VerifiedConnectorContext,
  ipAddress?: string | null
): Promise<any> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const toolDef = CONNECTOR_TOOL_DEFS.find((t) => t.name === toolName);
  if (!toolDef) {
    throw new Error(`Unknown connector tool: ${toolName}`);
  }

  if (!ctx.policy.isEnabled) {
    await recordConnectorAuditLog({
      ctx,
      toolName,
      scopeRequired: toolDef.requiredScope,
      allowed: false,
      summary: 'Blocked: External AI Connectors disabled in Tripidio Settings',
      ipAddress,
    });
    throw new ConnectorPermissionError(
      'External AI Connectors are currently disabled in Tripidio Settings.',
      toolDef.requiredScope,
      403
    );
  }

  if (!ctx.effectiveScopes.has(toolDef.requiredScope)) {
    await recordConnectorAuditLog({
      ctx,
      toolName,
      scopeRequired: toolDef.requiredScope,
      allowed: false,
      summary: `Blocked: Missing scope ${toolDef.requiredScope}`,
      ipAddress,
    });
    throw new ConnectorPermissionError(
      `Access to "${toolDef.requiredScope}" is turned OFF in Tripidio AI Connector Settings or unavailable for your user role.`,
      toolDef.requiredScope,
      403
    );
  }

  const canSeeCosts = ctx.effectiveScopes.has('pricing:costs');
  let result: any;
  let logSummary = '';

  switch (toolName) {
    case 'get_business_overview': {
      const { start, end, label } = resolvePeriodRange(args.period);
      const [salesAgg, summary, activeCustomers, totalCustomers, followupsDue] = await Promise.all([
        prisma.salesOrder.aggregate({
          where: {
            status: { not: 'CANCELLED' },
            orderDate: { gte: start, lte: end },
          },
          _count: { id: true },
          _sum: { totalAmount: true, paidAmount: true, outstanding: true },
        }),
        InventorySummaryService.getSummary(prisma),
        prisma.customer.count({ where: { status: 'ACTIVE' } }),
        prisma.customer.count(),
        prisma.customerFollowup.count({ where: { completedAt: null } }),
      ]);

      let expensesSummary: any = undefined;
      if (ctx.effectiveScopes.has('accounts:read')) {
        const expAgg = await prisma.expense.aggregate({
          where: { date: { gte: start, lte: end } },
          _count: { id: true },
          _sum: { amount: true },
        });
        expensesSummary = {
          expenseCount: expAgg._count.id,
          totalExpenses: round2(expAgg._sum.amount || 0),
        };
      }

      result = {
        company: 'Lakshmi Candles (Tripidio ERP)',
        period: label,
        sales: {
          orderCount: salesAgg._count.id,
          totalRevenue: round2(salesAgg._sum.totalAmount || 0),
          collectedAmount: round2(salesAgg._sum.paidAmount || 0),
          outstandingReceivable: round2(salesAgg._sum.outstanding || 0),
        },
        inventory: {
          finishedCandleStockKg: round2(summary.totals.positiveBatchRemainingKg),
          totalProducedKg: round2(summary.totals.totalProducedKg),
          totalWithinBatchSoldKg: round2(summary.totals.totalWithinBatchSoldKg),
          batchWaxStockKg: round2(summary.totals.batchWaxStockKg),
          rawMaterialWaxStockKg: round2(summary.totals.rawMaterialWaxStockKg),
          ...(canSeeCosts
            ? {
                finishedGoodsValue: round2(summary.totals.finishedGoodsValue),
                rawMaterialValue: round2(summary.totals.rawMaterialValue),
                totalInventoryValue: round2(summary.totals.totalInventoryValue),
              }
            : {}),
        },
        customers: {
          totalCustomers,
          activeCustomers,
          pendingFollowups: followupsDue,
        },
        ...(expensesSummary ? { expenses: expensesSummary } : {}),
        permittedScopes: Array.from(ctx.effectiveScopes),
      };
      logSummary = `Overview (${label}): ${salesAgg._count.id} orders`;
      break;
    }

    case 'get_inventory_and_batches': {
      const search = String(args.search || '').trim().toLowerCase();
      const [summary, rawMaterials] = await Promise.all([
        InventorySummaryService.getSummary(prisma),
        prisma.rawMaterial.findMany({ orderBy: { name: 'asc' } }),
      ]);

      const showPurchaseRates = canSeeCosts || ctx.effectiveScopes.has('purchase:read');
      const filteredBatches = summary.batches
        .filter((b) =>
          search
            ? b.batchNumber.toLowerCase().includes(search) ||
              (b.productName || '').toLowerCase().includes(search)
            : true
        )
        .map((b) => ({
          batchNumber: b.batchNumber,
          productName: b.productName,
          purchaseDate: b.purchaseDate,
          producedKg: round4(b.producedQty),
          soldKg: round4(b.soldQty),
          remainingKg: round4(b.positiveRemainingKg),
          waxInitialKg: round4(b.waxInitialQty),
          waxStockKg: round4(b.waxStock),
          status: b.status,
          ...(showPurchaseRates
            ? {
                waxRate: b.waxRate,
                productionCost: b.productionCost,
                sellingPrice: b.sellingPrice,
              }
            : {}),
        }));

      const filteredRawMaterials = rawMaterials
        .filter((r) => (search ? r.name.toLowerCase().includes(search) : true))
        .map((r) => ({
          name: r.name,
          category: r.category,
          currentStock: round4(r.currentStock),
          unit: r.unit,
          reorderLevel: r.reorderLevel,
          ...(showPurchaseRates ? { unitCost: r.unitCost } : {}),
        }));

      result = {
        totals: {
          finishedCandleStockKg: round2(summary.totals.positiveBatchRemainingKg),
          totalProducedKg: round2(summary.totals.totalProducedKg),
          totalWithinBatchSoldKg: round2(summary.totals.totalWithinBatchSoldKg),
          batchWaxStockKg: round2(summary.totals.batchWaxStockKg),
          rawMaterialWaxStockKg: round2(summary.totals.rawMaterialWaxStockKg),
        },
        batches: filteredBatches,
        rawMaterials: filteredRawMaterials,
      };
      logSummary = `Returned ${filteredBatches.length} batches, ${filteredRawMaterials.length} raw materials`;
      break;
    }

    case 'search_sales_orders': {
      const limit = clampLimit(args.limit, 20, 50);
      const search = String(args.search || '').trim();
      const status = args.status ? String(args.status).trim() : undefined;
      const canSeeCustomers = ctx.effectiveScopes.has('customers:read');

      const orders = await prisma.salesOrder.findMany({
        where: {
          ...(status ? { status: status as any } : {}),
          ...(search
            ? {
                OR: [
                  { orderNumber: { contains: search, mode: 'insensitive' } },
                  { customer: { name: { contains: search, mode: 'insensitive' } } },
                ],
              }
            : {}),
        },
        orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        include: {
          customer: {
            select: {
              customerId: true,
              name: true,
              route: true,
              ...(canSeeCustomers && !ctx.policy.hideSensitiveFields ? { phone: true } : {}),
            },
          },
          items: {
            select: {
              quantity: true,
              unitPrice: true,
              amount: true,
              weightPerUnit: true,
              totalWeightKg: true,
              product: { select: { name: true } },
            },
          },
        },
      });

      result = {
        count: orders.length,
        orders: orders.map((o) => ({
          orderNumber: o.orderNumber,
          orderDate: o.orderDate,
          status: o.status,
          paymentStatus: o.paymentStatus,
          paymentMethod: o.paymentMethod,
          totalAmount: round2(o.totalAmount),
          paidAmount: round2(o.paidAmount),
          outstanding: round2(o.outstanding),
          customer: o.customer,
          items: o.items.map((it) => ({
            productName: it.product?.name,
            quantity: it.quantity,
            totalWeightKg: round4(it.totalWeightKg),
            unitPrice: round2(it.unitPrice),
            amount: round2(it.amount),
          })),
        })),
      };
      logSummary = `Searched sales: ${orders.length} orders returned`;
      break;
    }

    case 'search_customers': {
      const limit = clampLimit(args.limit, 20, 50);
      const search = String(args.search || '').trim();
      const route = String(args.route || '').trim();
      const onlyOverdue = Boolean(args.onlyOverdue);

      const customers = await prisma.customer.findMany({
        where: {
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { customerId: { contains: search, mode: 'insensitive' } },
                  { ownerName: { contains: search, mode: 'insensitive' } },
                  { phone: { contains: search } },
                ],
              }
            : {}),
          ...(route ? { route: { contains: route, mode: 'insensitive' } } : {}),
        },
        orderBy: { name: 'asc' },
        take: onlyOverdue ? 100 : limit,
        include: {
          salesOrders: {
            where: { status: { not: 'CANCELLED' }, outstanding: { gt: 0 } },
            select: { outstanding: true, orderDate: true },
          },
          followups: {
            where: { completedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: { type: true, notes: true, nextDate: true },
          },
        },
      });

      let mapped = customers.map((c) => {
        const openOutstanding = round2(
          c.salesOrders.reduce((sum, o) => sum + Number(o.outstanding || 0), 0)
        );
        return {
          id: c.id,
          customerId: c.customerId,
          name: c.name,
          ownerName: c.ownerName,
          phone: ctx.policy.hideSensitiveFields ? undefined : c.phone,
          route: c.route,
          district: c.district,
          state: c.state,
          status: c.status,
          openOutstanding,
          openOrderCount: c.salesOrders.length,
          pendingFollowups: c.followups,
        };
      });

      if (onlyOverdue) {
        mapped = mapped.filter((c) => c.openOutstanding > 0).slice(0, limit);
      }

      result = { count: mapped.length, customers: mapped };
      logSummary = `Searched customers: ${mapped.length} returned`;
      break;
    }

    case 'get_production_runs': {
      const limit = clampLimit(args.limit, 20, 50);
      const search = String(args.search || '').trim();

      const runs = await prisma.production.findMany({
        where: search
          ? {
              OR: [
                { productionNumber: { contains: search, mode: 'insensitive' } },
                { batch: { batchNumber: { contains: search, mode: 'insensitive' } } },
              ],
            }
          : undefined,
        orderBy: { date: 'desc' },
        take: limit,
        include: {
          batch: { select: { batchNumber: true, product: { select: { name: true } } } },
          batchAllocations: {
            select: {
              waxUsedKg: true,
              qtyProducedKg: true,
              allocationMode: true,
              batch: { select: { batchNumber: true } },
            },
          },
        },
      });

      result = {
        count: runs.length,
        productions: runs.map((r) => ({
          productionNumber: r.productionNumber,
          date: r.date,
          shift: r.shift,
          primaryBatch: r.batch?.batchNumber,
          productName: r.batch?.product?.name || null,
          quantityProducedKg: round4(r.quantityProduced),
          waxUsedKg: round4(r.waxUsed),
          verificationStatus: r.verificationStatus,
          physicalOutputStatus: r.physicalOutputStatus,
          allocations: r.batchAllocations.map((a) => ({
            batchNumber: a.batch?.batchNumber,
            waxUsedKg: round4(Number(a.waxUsedKg || 0)),
            qtyProducedKg: round4(Number(a.qtyProducedKg || 0)),
            mode: a.allocationMode,
          })),
          ...(canSeeCosts
            ? {
                totalCost: round2(r.totalCost),
                costPerKg: round2(r.costPerKg),
                sellingPrice: round2(r.sellingPrice),
                profit: round2(r.profit),
                margin: round2(r.margin),
              }
            : {}),
        })),
      };
      logSummary = `Returned ${runs.length} production runs`;
      break;
    }

    case 'get_product_pricing': {
      const search = String(args.search || '').trim().toLowerCase();
      const [profile, products] = await Promise.all([
        prisma.costingProfile.findFirst({ orderBy: { updatedAt: 'desc' } }),
        prisma.product.findMany({ orderBy: { name: 'asc' } }),
      ]);

      const filtered = products.filter((p) =>
        search
          ? p.name.toLowerCase().includes(search) ||
            (p.category || '').toLowerCase().includes(search)
          : true
      );

      const globalCostPerKg = profile ? computeGlobalCostPerKg(profile) : 0;

      result = {
        costDetailsIncluded: canSeeCosts,
        ...(canSeeCosts && profile
          ? {
              globalCostsPerKg: {
                waxCost: profile.waxCost,
                otherMaterials: profile.otherMaterials,
                labourCost: profile.labourCost,
                electricityCost: profile.electricityCost,
                energyCost: profile.energyCost,
                transportCost: profile.transportCost,
                totalCostPerKg: globalCostPerKg,
                packagingOverheadBulkOnly: profile.packagingOverhead,
                bulkSellingPricePerKg: profile.sellingPrice,
              },
            }
          : {}),
        products: filtered.map((p) => {
          const calc = profile ? calculateProductPricing(p, profile) : null;
          return {
            id: p.id,
            name: p.name,
            sku: p.sku,
            category: p.category,
            weightKg: p.weightKg,
            qtyInCase: p.qty,
            sellingPrice: round2(p.sellingPrice),
            mrp: round2(Number(p.mrp || 0)),
            ...(canSeeCosts
              ? {
                  pricingMode: p.prodCostPerUnit && p.prodCostPerUnit > 0 ? 'MANUAL' : 'AUTO_GLOBAL',
                  extraPackagingCost: p.extraPackagingCost,
                  totalProdCost: round4(p.totalProdCost),
                  marginAmt: round4(p.marginAmt),
                  marginPct: round2(p.marginPct),
                  pendingGlobalSync: calc ? Math.abs(p.totalProdCost - calc.totalProdCost) > 0.01 : false,
                }
              : {}),
          };
        }),
      };
      logSummary = `Returned ${filtered.length} products (costs=${canSeeCosts})`;
      break;
    }

    case 'get_purchases_and_suppliers': {
      const limit = clampLimit(args.limit, 20, 50);
      const search = String(args.search || '').trim();
      const status = args.status ? String(args.status).trim() : undefined;

      const [orders, suppliers] = await Promise.all([
        prisma.purchaseOrder.findMany({
          where: {
            ...(status ? { status: status as any } : {}),
            ...(search
              ? {
                  OR: [
                    { poNumber: { contains: search, mode: 'insensitive' } },
                    { supplier: { name: { contains: search, mode: 'insensitive' } } },
                  ],
                }
              : {}),
          },
          orderBy: { orderDate: 'desc' },
          take: limit,
          include: {
            supplier: { select: { name: true, state: true } },
            items: {
              include: { rawMaterial: { select: { name: true, unit: true } } },
            },
          },
        }),
        prisma.supplier.findMany({
          orderBy: { name: 'asc' },
          take: 30,
          select: { name: true, contactName: true, state: true, isActive: true },
        }),
      ]);

      result = {
        purchaseOrders: orders.map((p) => ({
          poNumber: p.poNumber,
          supplierName: p.supplier?.name,
          orderDate: p.orderDate,
          status: p.status,
          paymentStatus: p.paymentStatus,
          procurementMatchStatus: p.procurementMatchStatus,
          totalAmount: round2(p.totalAmount),
          paidAmount: round2(p.paidAmount),
          outstanding: round2(p.outstanding),
          items: p.items.map((i) => ({
            material: i.rawMaterial?.name,
            quantity: i.quantity,
            unit: i.rawMaterial?.unit,
            unitPrice: round2(i.unitPrice),
          })),
        })),
        suppliers,
      };
      logSummary = `Returned ${orders.length} POs, ${suppliers.length} suppliers`;
      break;
    }

    case 'get_accounts_and_overdue': {
      const limit = clampLimit(args.limit, 20, 50);
      const viewType = String(args.type || 'all');

      const [receivables, payables, expenses] = await Promise.all([
        viewType === 'all' || viewType === 'receivables'
          ? prisma.salesOrder.findMany({
              where: { outstanding: { gt: 0 }, status: { not: 'CANCELLED' } },
              orderBy: { orderDate: 'asc' },
              take: limit,
              include: { customer: { select: { name: true, customerId: true } } },
            })
          : Promise.resolve([]),
        viewType === 'all' || viewType === 'payables'
          ? prisma.purchaseOrder.findMany({
              where: { outstanding: { gt: 0 } },
              orderBy: { orderDate: 'asc' },
              take: limit,
              include: { supplier: { select: { name: true } } },
            })
          : Promise.resolve([]),
        viewType === 'all' || viewType === 'expenses'
          ? prisma.expense.findMany({
              orderBy: { date: 'desc' },
              take: limit,
              include: { category: { select: { name: true } } },
            })
          : Promise.resolve([]),
      ]);

      result = {
        receivables: receivables.map((o) => ({
          orderNumber: o.orderNumber,
          customerName: o.customer?.name,
          customerId: o.customer?.customerId,
          orderDate: o.orderDate,
          totalAmount: round2(o.totalAmount),
          paidAmount: round2(o.paidAmount),
          outstanding: round2(o.outstanding),
        })),
        payables: payables.map((p) => ({
          poNumber: p.poNumber,
          supplierName: p.supplier?.name,
          orderDate: p.orderDate,
          totalAmount: round2(p.totalAmount),
          outstanding: round2(p.outstanding),
        })),
        recentExpenses: expenses.map((e) => ({
          date: e.date,
          category: e.category?.name || 'Uncategorized',
          description: e.description,
          amount: round2(e.amount),
          status: e.status,
        })),
      };
      logSummary = `Accounts: ${receivables.length} receivables, ${expenses.length} expenses`;
      break;
    }

    case 'get_employees_summary': {
      const department = String(args.department || '').trim();
      const since = new Date();
      since.setDate(since.getDate() - 7);

      const [employees, attendance] = await Promise.all([
        prisma.employee.findMany({
          where: department ? { department: { contains: department, mode: 'insensitive' } } : undefined,
          orderBy: { name: 'asc' },
          select: {
            employeeId: true,
            name: true,
            designation: true,
            department: true,
            status: true,
            joinDate: true,
            salary: !ctx.policy.hideSensitiveFields,
          },
        }),
        prisma.attendance.groupBy({
          by: ['status'],
          where: { date: { gte: since } },
          _count: { id: true },
        }),
      ]);

      result = {
        count: employees.length,
        salaryHiddenByPolicy: ctx.policy.hideSensitiveFields,
        employees,
        last7DaysAttendanceCounts: attendance.map((a) => ({
          status: a.status,
          count: a._count.id,
        })),
      };
      logSummary = `Employees: ${employees.length} records`;
      break;
    }

    case 'get_reports_and_activity': {
      const limit = clampLimit(args.limit, 15, 30);
      const [activities, imports] = await Promise.all([
        prisma.activityLog.findMany({
          orderBy: { createdAt: 'desc' },
          take: limit,
          select: {
            action: true,
            module: true,
            title: true,
            description: true,
            user: { select: { name: true } },
            createdAt: true,
          },
        }),
        prisma.importHistory.findMany({
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            fileName: true,
            module: true,
            totalRows: true,
            createdCount: true,
            skippedCount: true,
            failedCount: true,
            createdAt: true,
          },
        }),
      ]);

      result = {
        recentActivities: activities,
        recentImports: imports,
      };
      logSummary = `Reports: ${activities.length} activities, ${imports.length} imports`;
      break;
    }

    case 'create_customer_followup': {
      const customerInput = String(args.customerId || '').trim();
      const notes = String(args.notes || '').trim();
      if (!customerInput || !notes) {
        throw new Error('Both customerId and notes are required.');
      }

      const customer = await prisma.customer.findFirst({
        where: {
          OR: [
            { id: customerInput },
            { customerId: { equals: customerInput, mode: 'insensitive' } },
          ],
        },
        select: { id: true, customerId: true, name: true },
      });
      if (!customer) {
        throw new Error(`Customer "${customerInput}" not found.`);
      }

      const validTypes = ['CALL', 'VISIT', 'EMAIL', 'WHATSAPP', 'MEETING', 'OTHER'] as const;
      const requestedType = String(args.type || 'CALL').toUpperCase();
      const followupType = (validTypes.includes(requestedType as any) ? requestedType : 'CALL') as any;

      let nextDate: Date | null = null;
      if (args.nextDate) {
        const parsed = new Date(String(args.nextDate));
        if (!isNaN(parsed.getTime())) nextDate = parsed;
      }

      const followup = await prisma.$transaction(async (tx) => {
        const created = await tx.customerFollowup.create({
          data: {
            customerId: customer.id,
            type: followupType,
            notes,
            nextDate,
            createdBy: ctx.user.name,
          },
        });
        await tx.auditLog.create({
          data: {
            userId: ctx.user.id,
            action: 'AI_CONNECTOR_CREATE_FOLLOWUP',
            entity: 'CustomerFollowup',
            entityId: created.id,
            newData: {
              customerId: customer.id,
              customerCode: customer.customerId,
              platform: ctx.platform,
              tokenName: ctx.tokenName,
              notes,
              nextDate,
            },
          },
        });
        return created;
      });

      result = {
        created: true,
        followupId: followup.id,
        customerName: customer.name,
        customerCode: customer.customerId,
        type: followup.type,
        notes: followup.notes,
        nextDate: followup.nextDate,
      };
      logSummary = `Created ${followup.type} follow-up for ${customer.name}`;
      break;
    }
  }

  await recordConnectorAuditLog({
    ctx,
    toolName,
    scopeRequired: toolDef.requiredScope,
    allowed: true,
    summary: logSummary,
    ipAddress,
  });

  return result;
}
