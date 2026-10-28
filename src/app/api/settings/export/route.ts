import { NextRequest } from 'next/server';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import prisma from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  // Only SUPER_ADMIN and ADMIN can export full ERP data
  if (user.role !== 'SUPER_ADMIN' && user.role !== 'ADMIN') {
    return errorResponse('Insufficient permissions. Only admins can export data.', 403);
  }

  try {
    // Fetch all core ERP data in parallel
    const [
      customers,
      customerFollowups,
      products,
      rawMaterials,
      inventory,
      stockMovements,
      batches,
      productions,
      salesOrders,
      salesOrderItems,
      invoices,
      invoiceItems,
      payments,
      expenseCategories,
      expenses,
      employees,
      attendance,
      suppliers,
      purchaseOrders,
      purchaseItems,
      costingProfiles,
      caseVariants,
      rsCaseVariants,
      users,
      settings,
      notifications,
      auditLogs,
      activityLogs,
      importHistories,
      mappingPresets,
    ] = await Promise.all([
      prisma.customer.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.customerFollowup.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.product.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.rawMaterial.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.inventory.findMany({ orderBy: { lastUpdated: 'desc' } }),
      prisma.stockMovement.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.batch.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.production.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.salesOrder.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.salesOrderItem.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.invoice.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.invoiceItem.findMany(),
      prisma.payment.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.expenseCategory.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.expense.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.employee.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.attendance.findMany({ orderBy: { date: 'desc' } }),
      prisma.supplier.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.purchaseOrder.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.purchaseItem.findMany(),
      prisma.costingProfile.findMany(),
      prisma.caseVariant.findMany(),
      prisma.rsCaseVariant.findMany(),
      prisma.user.findMany({
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          role: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.setting.findMany(),
      prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
      prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 5000 }),
      prisma.activityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 5000 }),
      prisma.importHistory.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.mappingPreset.findMany({ orderBy: { createdAt: 'desc' } }),
    ]);

    const exportData = {
      exportInfo: {
        exportedAt: new Date().toISOString(),
        exportedBy: user.name || user.email,
        version: '1.0',
        system: 'Khalid ERP',
      },
      counts: {
        customers: customers.length,
        customerFollowups: customerFollowups.length,
        products: products.length,
        rawMaterials: rawMaterials.length,
        inventory: inventory.length,
        stockMovements: stockMovements.length,
        batches: batches.length,
        productions: productions.length,
        salesOrders: salesOrders.length,
        salesOrderItems: salesOrderItems.length,
        invoices: invoices.length,
        invoiceItems: invoiceItems.length,
        payments: payments.length,
        expenseCategories: expenseCategories.length,
        expenses: expenses.length,
        employees: employees.length,
        attendance: attendance.length,
        suppliers: suppliers.length,
        purchaseOrders: purchaseOrders.length,
        purchaseItems: purchaseItems.length,
        costingProfiles: costingProfiles.length,
        caseVariants: caseVariants.length,
        rsCaseVariants: rsCaseVariants.length,
        users: users.length,
        settings: settings.length,
        notifications: notifications.length,
        auditLogs: auditLogs.length,
        activityLogs: activityLogs.length,
        importHistories: importHistories.length,
        mappingPresets: mappingPresets.length,
      },
      data: {
        customers,
        customerFollowups,
        products,
        rawMaterials,
        inventory,
        stockMovements,
        batches,
        productions,
        salesOrders,
        salesOrderItems,
        invoices,
        invoiceItems,
        payments,
        expenseCategories,
        expenses,
        employees,
        attendance,
        suppliers,
        purchaseOrders,
        purchaseItems,
        costingProfiles,
        caseVariants,
        rsCaseVariants,
        users,
        settings,
        notifications,
        auditLogs,
        activityLogs,
        importHistories,
        mappingPresets,
      },
    };

    // Return as downloadable JSON
    const jsonStr = JSON.stringify(exportData, null, 2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    return new Response(jsonStr, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="khalid-erp-full-export-${timestamp}.json"`,
      },
    });
  } catch (err: any) {
    console.error('Export error:', err);
    return errorResponse('Failed to export ERP data: ' + (err.message || 'Unknown error'), 500);
  }
}
