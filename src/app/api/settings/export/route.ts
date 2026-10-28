import { NextRequest } from 'next/server';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import prisma from '@/lib/db';
import * as XLSX from 'xlsx';

export const dynamic = 'force-dynamic';

// Flatten JSON/object fields in a row to strings so Excel can display them
function flattenRows(rows: any[]): any[] {
  if (!rows || rows.length === 0) return [];
  return rows.map((row) => {
    const flat: any = {};
    for (const [key, value] of Object.entries(row)) {
      if (value instanceof Date) {
        flat[key] = value.toISOString();
      } else if (typeof value === 'object' && value !== null) {
        flat[key] = JSON.stringify(value);
      } else {
        flat[key] = value;
      }
    }
    return flat;
  });
}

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
      activityLogs,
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
      prisma.activityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 5000 }),
    ]);

    // Build Excel workbook — each data table gets its own sheet
    const wb = XLSX.utils.book_new();

    const sheets: { name: string; data: any[] }[] = [
      { name: 'Customers', data: customers },
      { name: 'Customer Followups', data: customerFollowups },
      { name: 'Products', data: products },
      { name: 'Raw Materials', data: rawMaterials },
      { name: 'Inventory', data: inventory },
      { name: 'Stock Movements', data: stockMovements },
      { name: 'Batches', data: batches },
      { name: 'Productions', data: productions },
      { name: 'Sales Orders', data: salesOrders },
      { name: 'Sales Order Items', data: salesOrderItems },
      { name: 'Invoices', data: invoices },
      { name: 'Invoice Items', data: invoiceItems },
      { name: 'Payments', data: payments },
      { name: 'Expense Categories', data: expenseCategories },
      { name: 'Expenses', data: expenses },
      { name: 'Employees', data: employees },
      { name: 'Attendance', data: attendance },
      { name: 'Suppliers', data: suppliers },
      { name: 'Purchase Orders', data: purchaseOrders },
      { name: 'Purchase Items', data: purchaseItems },
      { name: 'Costing Profiles', data: costingProfiles },
      { name: 'Case Variants', data: caseVariants },
      { name: 'RS Case Variants', data: rsCaseVariants },
      { name: 'Users', data: users },
      { name: 'Settings', data: settings },
      { name: 'Activity Logs', data: activityLogs },
    ];

    // Add an overview/summary sheet first
    const summaryRows = sheets.map((s) => ({
      'Sheet Name': s.name,
      'Total Records': s.data.length,
    }));
    summaryRows.unshift({
      'Sheet Name': '--- KHALID ERP FULL EXPORT ---',
      'Total Records': 0,
    } as any);
    const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
    XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');

    // Add each data sheet
    for (const sheet of sheets) {
      const flatData = flattenRows(sheet.data);
      const ws = flatData.length > 0
        ? XLSX.utils.json_to_sheet(flatData)
        : XLSX.utils.aoa_to_sheet([['No data']]);
      // Sheet name max 31 chars in Excel
      const sheetName = sheet.name.slice(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
    }

    // Write to buffer
    const excelBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    return new Response(excelBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="khalid-erp-full-export-${timestamp}.xlsx"`,
      },
    });
  } catch (err: any) {
    console.error('Export error:', err);
    return errorResponse('Failed to export ERP data: ' + (err.message || 'Unknown error'), 500);
  }
}
