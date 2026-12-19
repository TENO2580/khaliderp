'use client';

import React, { useEffect, useState } from 'react';
import DataTable, { Column } from '@/components/shared/DataTable';
import StatusBadge from '@/components/shared/StatusBadge';
import { SearchableSelect } from '@/components/shared/SearchableSelect';
import { formatCurrency, formatDate, cn } from '@/lib/utils';
import { Plus, FileText, CheckCircle2, DollarSign, X, Upload, History, FileSpreadsheet, Printer, Download, Table, LayoutGrid, Lock, Unlock, Loader2, Package } from 'lucide-react';
import api from '@/lib/api';
import { computeSalesOrderTotals, resolveHydratedUnitPrice, round2, round4 } from '@/lib/sales-pricing';
import { toast } from 'sonner';
import useSWR from 'swr';
import { useSearchParams } from 'next/navigation';
import OrderImportModal from '@/components/shared/import/OrderImportModal';
import ImportHistoryModal from '@/components/shared/import/ImportHistoryModal';
import InvoiceModal from '@/components/shared/InvoiceModal';
import { useViewMode } from '@/hooks/useViewMode';
import MobileFilterBar from '../../mobile/MobileFilterBar';
import MobilePagination from '../../mobile/MobilePagination';

const fetcher = (url: string) => api.get(url).then(res => res.data.data);

export default function SalesModule({ isMobile }: { isMobile?: boolean }) {
  const { viewMode, toggleViewMode } = useViewMode();
  const searchParams = useSearchParams();
  const urlSearch = searchParams.get('search');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (urlSearch !== null) {
      setSearch(urlSearch);
    }
  }, [urlSearch]);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [mobileUnlocked, setMobileUnlocked] = useState(false);
  const [mobilePendingCount, setMobilePendingCount] = useState(0);

  // Create/Edit Order Modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);
  const [selectedInvoiceOrder, setSelectedInvoiceOrder] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isEdit, setIsEdit] = useState(false);
  const [editId, setEditId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CREDIT');
  const [paidAmount, setPaidAmount] = useState<number | ''>('');
  const [items, setItems] = useState<any[]>([
    { productId: '', quantity: 10, unitPrice: 350, gstRate: 0 },
  ]);
  const [editFormData, setEditFormData] = useState({
    batchUsed: '',
    orderDate: '',
    deliveryDate: '',
    type: '',
    productId: '',
    weightPerUnit: 0,
    totalWeightKg: 0,
    returnedQty: 0,
    productionCostPerUnit: 0,
    profitAmt: 0,
    mrp: 0,
    regionalPrice: 0,
    productionCost: '',
    sellingCost: '',
    margin: '',
    discount: 0,
    gstRate: 0,
    transportCharge: 0,
    totalAmount: 0,
    status: 'PENDING',
    outstanding: 0,
    creditNotes: '',
    stockVersion: undefined as number | undefined,
    updatedAt: '',
  });

  const { data: salesRes, mutate: mutateSales, isLoading: isSalesLoading } = useSWR(
    `/sales?page=${page}&limit=${limit}&search=${encodeURIComponent(search)}&startDate=${startDate}&endDate=${endDate}&status=${statusFilter}`,
    fetcher
  );
  const { data: customersRes } = useSWR('/customers?limit=10000', fetcher);
  const { data: productsRes } = useSWR('/products?limit=100', fetcher);
  const { data: batchesRes } = useSWR('/production/batches', fetcher);

  const orders = salesRes?.data || [];
  const salesSummary = salesRes?.summary;
  const totalPages = salesRes?.pagination?.totalPages || 1;
  const totalItems = salesRes?.pagination?.total || 0;
  const hasActiveFilter = Boolean(search || statusFilter || startDate || endDate);
  
  const customers = customersRes?.data || [];
  const products = productsRes?.products || [];
  const batches = batchesRes?.data || (Array.isArray(batchesRes) ? batchesRes : []);

  const isLoading = isSalesLoading;

  const fetchData = () => {
    mutateSales();
  };

  const handleExport = async () => {
    try {
      toast.loading('Preparing export...', { id: 'export' });
      const res = await api.get(`/sales?page=1&limit=5000&search=${encodeURIComponent(search)}&startDate=${startDate}&endDate=${endDate}&status=${statusFilter}`);
      const allOrders = res.data?.data?.data || [];
      
      const headers = ['Order ID', 'Order Date', 'Delivery Date', 'Customer', 'Batch', 'Product', 'Quantity (Units)', 'Total Weight (KG)', 'Total Selling Amount', 'Production Cost', 'Profit', 'Margin', 'Status'];
      const rows = allOrders.map((o: any) => {
        const data = parseNotes(o.notes);
        const qty = o.items?.reduce((sum: number, i: any) => sum + (Number(i.quantity) || 0), 0) || 0;
        const totalWeightKg = data.totalWeightKg ? Number(data.totalWeightKg).toFixed(2) : '';
        const prodCost = data.productionCost ? Number(data.productionCost).toFixed(2) : '';
        const sellingCost = o.subtotal ? Number(o.subtotal).toFixed(2) : (o.totalAmount ? Number(o.totalAmount).toFixed(2) : '0.00');
        const margin = data.margin ? `"${data.margin}"` : '';

        return [
          o.orderNumber || '',
          o.orderDate ? new Date(o.orderDate).toLocaleDateString() : '',
          o.deliveryDate ? new Date(o.deliveryDate).toLocaleDateString() : '',
          `"${(o.customer?.name || '').replace(/"/g, '""')}"`,
          `"${(o.fifoBatches || data.batchUsed || '').replace(/"/g, '""')}"`,
          `"${(data.type || '').replace(/"/g, '""')}"`,
          qty,
          totalWeightKg,
          sellingCost,
          prodCost,
          data.profitAmt || '',
          margin,
          o.status || 'PENDING'
        ];
      });

      const csvContent = [headers.join(','), ...rows.map((r: any[]) => r.join(','))].join('\n');
      const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `sales_export_${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success('Export downloaded!', { id: 'export' });
    } catch (err: any) {
      console.error(err);
      const errorMsg = err.response?.data?.error || err.response?.data?.message || err.message || 'Unknown error';
      toast.error(`Failed to export data: ${errorMsg}`, { id: 'export' });
    }
  };

  const handleDeleteSelected = async (ids: string[]) => {
    try {
      await api.request({
        method: 'DELETE',
        url: '/sales',
        data: { ids }
      });
      toast.success(`Successfully deleted ${ids.length} orders`);
      fetchData();
    } catch (error: any) {
      toast.error(error.response?.data?.error || error.response?.data?.message || 'Failed to delete selected orders');
    }
  };

  // FIFO Batch Calculation (just for batch tracking)
  useEffect(() => {
    if (!isEdit && batches.length > 0 && items[0].productId) {
      const qty = Number(items[0].quantity) || 0;
      
      const availableBatches = batches
        .filter((b: any) => (b.productId === items[0].productId || b.productId === null) && b.remainingQty > 0)
        .sort((a: any, b: any) => new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime());

      let remainingToFulfill = qty;
      let usedBatchNumbers: string[] = [];

      for (const batch of availableBatches) {
        if (remainingToFulfill <= 0) break;
        const allocated = Math.min(remainingToFulfill, batch.remainingQty);
        usedBatchNumbers.push(batch.batchNumber);
        remainingToFulfill -= allocated;
      }
      
      const selectedProduct = products.find((p: any) => (p.product?.id || p.id) === items[0].productId);
      const typeName = selectedProduct?.product?.name || '';

      setEditFormData(prev => {
        const batchUsedStr = usedBatchNumbers.join(', ');
        if (prev.batchUsed !== batchUsedStr || (prev.type === '' && typeName)) {
           return {
             ...prev,
             batchUsed: batchUsedStr,
             type: prev.type || typeName
           };
        }
        return prev;
      });
    }
  }, [items, batches, isEdit, products]);

  // Auto-calculate Totals and Margins based on Unit inputs (supports single & multi-item + discount + GST)
  useEffect(() => {
    if (!items || items.length === 0) return;
    const qty = items.reduce((sum: number, it: any) => sum + (Number(it?.quantity) || 0), 0);
    const unitSellingPrice = Number(items[0]?.unitPrice) || 0;
    const prodCostPerUnit = Number(editFormData.productionCostPerUnit) || 0;
    const weightPerUnit = Number(editFormData.weightPerUnit) || 0;

    const totalWeightKg = items.reduce(
      (sum: number, it: any) =>
        sum + (Number(it?.quantity) || 0) * (Number(it?.weightPerUnit ?? weightPerUnit) || 0),
      0
    );

    const computedTotals = computeSalesOrderTotals({
      items: items.map((it: any) => ({
        quantity: Number(it?.quantity) || 0,
        unitPrice: Number(it?.unitPrice) || 0,
        discount: Number(it?.discount || 0),
        gstRate: Number(it?.gstRate ?? editFormData.gstRate ?? 0),
      })),
      discount: Number(editFormData.discount || 0),
      transportCharge: Number(editFormData.transportCharge || 0),
    });

    const totalSellingCost = computedTotals.totalAmount;
    const totalProdCost = qty * prodCostPerUnit;

    setEditFormData((prev) => {
      let marginStr = '';
      let profitAmt = 0;

      if (totalSellingCost > 0 || totalProdCost > 0) {
        profitAmt = totalSellingCost - totalProdCost;
        const marginPct = totalSellingCost > 0 ? ((profitAmt / totalSellingCost) * 100).toFixed(2) : '0';
        marginStr = `${marginPct}% (\u20B9${profitAmt.toFixed(2)})`;
      }

      const prevTotalWeight = Number(prev.totalWeightKg) || 0;
      const prevTotalAmt = Number(prev.totalAmount) || 0;

      if (
        prevTotalAmt !== totalSellingCost ||
        prev.margin !== marginStr ||
        prevTotalWeight !== totalWeightKg ||
        prev.productionCost !== totalProdCost.toFixed(2) ||
        prev.sellingCost !== unitSellingPrice.toFixed(2)
      ) {
        return {
          ...prev,
          totalAmount: totalSellingCost,
          sellingCost: unitSellingPrice.toFixed(2),
          productionCost: totalProdCost.toFixed(2),
          profitAmt,
          totalWeightKg,
          margin: marginStr,
        };
      }
      return prev;
    });
  }, [items, editFormData.productionCostPerUnit, editFormData.weightPerUnit, editFormData.discount, editFormData.gstRate, editFormData.transportCharge]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!customerId) {
      toast.error('Please select a customer');
      return;
    }

    if (items.some((it: any) => !it.productId)) {
      toast.error('Please select a product');
      return;
    }

    if (editFormData.deliveryDate && editFormData.orderDate) {
      if (new Date(editFormData.deliveryDate) < new Date(editFormData.orderDate)) {
        toast.error('Delivery date cannot be earlier than order date');
        return;
      }
    }
    setIsSubmitting(true);
    try {
      const calcOutstanding =
        paymentMethod === 'CREDIT'
          ? round2(Math.max(0, editFormData.totalAmount - (paidAmount === '' ? 0 : Number(paidAmount))))
          : 0;
      const finalPaid =
        paymentMethod === 'CREDIT'
          ? round2(paidAmount === '' ? 0 : Number(paidAmount))
          : round2(editFormData.totalAmount);

      const primaryUnitPrice = Number(items[0]?.unitPrice) || 0;
      const totalQtyUnits = items.reduce((s: number, it: any) => s + (Number(it.quantity) || 0), 0);

      if (isEdit) {
        const distinctProds = [...new Set(items.map((it: any) => it.productId).filter(Boolean))];
        const isMultiItemEdit = items.length > 1 || distinctProds.length > 1;
        await api.put(`/sales/${editId}`, {
          paymentMethod,
          paidAmount: finalPaid,
          orderDate: editFormData.orderDate,
          deliveryDate: editFormData.deliveryDate,
          status: editFormData.status,
          totalAmount: editFormData.totalAmount,
          discount: Number(editFormData.discount || 0),
          gstRate: Number(editFormData.gstRate || 0),
          transportCharge: Number(editFormData.transportCharge || 0),
          outstanding: calcOutstanding,
          creditAmount: calcOutstanding,
          quantity: totalQtyUnits,
          weightPerUnit: Number(editFormData.weightPerUnit) || 1,
          returnedQty: Number(editFormData.returnedQty) || 0,
          ...(editFormData.stockVersion !== undefined ? { expectedStockVersion: editFormData.stockVersion } : {}),
          ...(editFormData.updatedAt ? { expectedUpdatedAt: editFormData.updatedAt } : {}),
          ...(isMultiItemEdit
            ? {
                items: items.map((it: any) => ({
                  ...(it.id ? { id: it.id } : {}),
                  productId: it.productId,
                  quantity: Number(it.quantity) || 0,
                  weightPerUnit: Number(it.weightPerUnit ?? editFormData.weightPerUnit) || 1,
                  unitPrice: Number(it.unitPrice) || 0,
                  discount: Number(it.discount || 0),
                  gstRate: Number(it.gstRate ?? editFormData.gstRate ?? 0),
                })),
              }
            : { unitPrice: primaryUnitPrice }),
          notes: {
            productId: editFormData.productId,
            type: editFormData.type,
            weightPerUnit: editFormData.weightPerUnit,
            quantityUnits: totalQtyUnits,
            returnedQty: Number(editFormData.returnedQty) || 0,
            totalWeightKg: editFormData.totalWeightKg,
            productionCostPerUnit: editFormData.productionCostPerUnit,
            productionCost: editFormData.productionCost,
            unitSellingPrice: String(primaryUnitPrice),
            sellingCost: primaryUnitPrice.toFixed(2),
            profitAmt: editFormData.profitAmt,
            margin: editFormData.margin,
            mrp: editFormData.mrp,
            regionalPrice: editFormData.regionalPrice,
            batchUsed: editFormData.batchUsed,
            creditNotes: calcOutstanding > 0 ? String(calcOutstanding) : '0',
          },
        });
        toast.success('Sales order updated successfully!');
      } else {
        const itemsToSend = items.map((item: any) => ({
          ...item,
          batchId: undefined,
        }));

        await api.post('/sales', {
          customerId,
          paymentMethod,
          paidAmount: finalPaid,
          discount: Number(editFormData.discount || 0),
          outstanding: calcOutstanding,
          creditAmount: calcOutstanding,
          items: itemsToSend,
          orderDate: editFormData.orderDate,
          deliveryDate: editFormData.deliveryDate,
          status: editFormData.status,
          notes: {
            productId: editFormData.productId,
            type: editFormData.type,
            weightPerUnit: editFormData.weightPerUnit,
            quantityUnits: totalQtyUnits,
            totalWeightKg: editFormData.totalWeightKg,
            productionCostPerUnit: editFormData.productionCostPerUnit,
            productionCost: editFormData.productionCost,
            unitSellingPrice: String(primaryUnitPrice),
            sellingCost: primaryUnitPrice.toFixed(2),
            profitAmt: editFormData.profitAmt,
            margin: editFormData.margin,
            mrp: editFormData.mrp,
            regionalPrice: editFormData.regionalPrice,
            batchUsed: editFormData.batchUsed,
            creditNotes: calcOutstanding > 0 ? String(calcOutstanding) : '0',
          },
        });
        toast.success('Sales order created successfully!');
      }
      setIsCreateOpen(false);
      fetchData();
    } catch (err: any) {
      const detail = err.response?.data?.errors?.detail || err.response?.data?.message || err.message || 'Error creating order';
      console.error('Create order error:', err.response?.data || err);
      toast.error(detail);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGenerateInvoice = async (orderId: string) => {
    try {
      await api.post(`/sales/${orderId}/invoice`);
      toast.success('GST Invoice generated successfully!');
      fetchData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Error generating invoice');
    }
  };

  const parseNotes = (notes: any) => {
    if (!notes) return {};
    if (typeof notes === 'object') return notes;
    try {
      const parsed = JSON.parse(notes);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const safeDateStr = (dateVal: any) => {
    if (!dateVal) return '';
    try {
      const d = new Date(dateVal);
      if (isNaN(d.getTime())) return '';
      return d.toISOString().split('T')[0];
    } catch {
      return '';
    }
  };

  const handleEditClick = (order: any) => {
    if (!order) return;
    try {
      const data = parseNotes(order.notes);
      const orderItems = Array.isArray(order.items) ? order.items : [];
      const distinctProds = [...new Set(orderItems.map((i: any) => i.productId).filter(Boolean))];

      const parsedQty =
        orderItems.length > 0
          ? orderItems.reduce((sum: number, i: any) => sum + (Number(i.quantity) || 0), 0)
          : Number(data.quantity || data.quantityUnits || order.quantity || 0);

      const parsedPrice = resolveHydratedUnitPrice({
        orderTotalAmount: order.totalAmount,
        orderSubtotal: order.subtotal,
        orderDiscount: order.discount,
        orderTotalGst: order.totalGst,
        orderTransportCharge: order.transportCharge,
        items: orderItems,
        notes: data,
        itemIndex: 0,
      });

      const hydratedItems =
        distinctProds.length > 1
          ? orderItems.map((it: any, idx: number) => ({
              id: it.id,
              productId: it.productId,
              quantity: Number(it.quantity) || 0,
              weightPerUnit: Number(it.weightPerUnit) || 1,
              unitPrice: resolveHydratedUnitPrice({
                orderTotalAmount: order.totalAmount,
                orderSubtotal: order.subtotal,
                orderDiscount: order.discount,
                orderTotalGst: order.totalGst,
                orderTransportCharge: order.transportCharge,
                items: orderItems,
                notes: data,
                itemIndex: idx,
              }),
              discount: Number(it.discount || 0),
              gstRate: Number(it.gstRate || 0),
            }))
          : [
              {
                ...(orderItems.length === 1 && orderItems[0]?.id ? { id: orderItems[0].id } : {}),
                productId: String(data.productId || orderItems?.[0]?.productId || ''),
                quantity: parsedQty || '',
                weightPerUnit: Number(orderItems?.[0]?.weightPerUnit ?? data.weightPerUnit) || 1,
                unitPrice: parsedPrice,
                discount: Number(orderItems?.[0]?.discount || 0),
                gstRate: Number(orderItems?.[0]?.gstRate || 0),
              },
            ];

      setEditFormData({
        batchUsed: String(data.batchUsed || order.fifoBatches || ''),
        orderDate: safeDateStr(order.orderDate),
        deliveryDate: safeDateStr(order.deliveryDate),
        type: String(data.type || ''),
        productId: String(data.productId || orderItems?.[0]?.productId || ''),
        weightPerUnit: Number(orderItems?.[0]?.weightPerUnit ?? data.weightPerUnit) || 1,
        totalWeightKg: Number(
          orderItems.reduce((s: number, it: any) => s + (Number(it.totalWeightKg) || 0), 0) || data.totalWeightKg || 0
        ),
        returnedQty: Number(
          orderItems.reduce((s: number, it: any) => s + (Number(it.returnedQty) || 0), 0) || data.returnedQty || 0
        ),
        productionCostPerUnit: Number(data.productionCostPerUnit) || 0,
        profitAmt: Number(data.profitAmt) || 0,
        mrp: Number(data.mrp) || 0,
        regionalPrice: Number(data.regionalPrice) || 0,
        productionCost: String(data.productionCost || ''),
        sellingCost: String(parsedPrice.toFixed(2)),
        margin: String(data.margin || ''),
        discount: Number(order.discount || 0),
        gstRate: Number(orderItems?.[0]?.gstRate || 0),
        transportCharge: Number(order.transportCharge || 0),
        totalAmount: Number(order.totalAmount) || 0,
        status: String(order.status || 'PENDING'),
        outstanding: Number(order.outstanding) || 0,
        creditNotes: String(
          data.creditNotes !== undefined && data.creditNotes !== null && data.creditNotes !== ''
            ? data.creditNotes
            : order.outstanding ?? ''
        ),
        stockVersion: order.stockVersion !== undefined ? Number(order.stockVersion) : undefined,
        updatedAt: order.updatedAt ? String(order.updatedAt) : '',
      });

      setCustomerId(order.customerId || '');
      setPaymentMethod(order.paymentMethod || 'CREDIT');
      setPaidAmount(order.paidAmount !== undefined && order.paidAmount !== null ? order.paidAmount : '');
      setItems(hydratedItems);
      setEditId(order.id);
      setIsEdit(true);
      setIsCreateOpen(true);
    } catch (err: any) {
      console.error('Error opening edit order modal:', err);
      toast.error('Failed to open order details for edit');
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this sales order? Inventory will be reverted.')) return;
    try {
      await api.delete(`/sales/${id}`);
      toast.success('Sales order deleted successfully');
      fetchData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to delete order');
    }
  };

  const handleBatchSave = async (edits: { rowId: string; key: string; value: string }[]) => {
    try {
      // Group edits by rowId
      const grouped: Record<string, Record<string, string>> = {};
      for (const edit of edits) {
        if (!grouped[edit.rowId]) grouped[edit.rowId] = {};
        grouped[edit.rowId][edit.key] = edit.value;
      }

      const notesKeys = ['batchUsed', 'type', 'productionCost', 'sellingCost', 'margin', 'creditNotes'];
      const directKeys = ['totalAmount', 'outstanding', 'status'];

      for (const [rowId, fields] of Object.entries(grouped)) {
        const order = orders.find((o: any) => o.id === rowId);
        if (!order) continue;

        const existingNotes = parseNotes(order.notes);
        const updateBody: any = {
          ...(order.stockVersion !== undefined ? { expectedStockVersion: Number(order.stockVersion) } : {}),
          ...(order.updatedAt ? { expectedUpdatedAt: String(order.updatedAt) } : {}),
        };
        const newNotes = { ...existingNotes };
        let hasNotesChange = false;
        const orderUnitsQty =
          order.items?.reduce((sum: number, i: any) => sum + (Number(i.quantity) || 0), 0) ||
          Number(existingNotes.quantityUnits || existingNotes.quantity || 0);
        const currentUnitSelling = resolveHydratedUnitPrice({
          orderTotalAmount: order.totalAmount,
          orderSubtotal: order.subtotal,
          orderDiscount: order.discount,
          orderTotalGst: order.totalGst,
          orderTransportCharge: order.transportCharge,
          items: order.items,
          notes: existingNotes,
        });

        for (const [key, value] of Object.entries(fields)) {
          if (key === 'creditNotes' || key === 'outstanding') {
            const creditVal = value === '' ? 0 : Number(value);
            const numCredit = isNaN(creditVal) ? 0 : Math.max(0, round2(creditVal));
            updateBody.outstanding = numCredit;
            updateBody.creditAmount = numCredit;
            newNotes.creditNotes = numCredit > 0 ? String(numCredit) : '0';
            hasNotesChange = true;
          } else if (notesKeys.includes(key)) {
            newNotes[key] = value;
            hasNotesChange = true;
            if (key === 'totalAmount') {
              updateBody.totalAmount = Number(value) || 0;
            }
          } else if (directKeys.includes(key)) {
            updateBody[key] = key === 'totalAmount' || key === 'outstanding' ? Number(value) || 0 : value;
          } else if (key === 'quantity') {
            const newQty = Number(value) || 0;
            updateBody.quantity = newQty;
          } else if (key === 'subtotal') {
            const newSubtotal = Number(value) || 0;
            const qtyForSubtotal = Number(updateBody.quantity ?? orderUnitsQty) || 0;
            const derivedUnitPrice = qtyForSubtotal > 0 ? round4(newSubtotal / qtyForSubtotal) : 0;
            updateBody.unitPrice = derivedUnitPrice;
          }
        }

        if (fields.sellingCost !== undefined) {
          updateBody.unitPrice = Number(fields.sellingCost) || 0;
        } else if (fields.quantity !== undefined && updateBody.unitPrice === undefined) {
          updateBody.unitPrice = currentUnitSelling;
        }

        const effectiveInlineQty = Number(updateBody.quantity ?? orderUnitsQty) || 0;
        const effectiveInlineUnitPrice =
          updateBody.unitPrice !== undefined ? Number(updateBody.unitPrice) : currentUnitSelling;

        if (updateBody.unitPrice !== undefined || updateBody.quantity !== undefined) {
          const weightPerUnit = Number(order.items?.[0]?.weightPerUnit ?? existingNotes.weightPerUnit) || 1;
          const inlineTotals = computeSalesOrderTotals({
            items: [
              {
                quantity: effectiveInlineQty,
                unitPrice: effectiveInlineUnitPrice,
                discount: Number(order.items?.[0]?.discount || 0),
                gstRate: Number(order.items?.[0]?.gstRate || 0),
              },
            ],
            discount: Number(order.discount || 0),
            transportCharge: Number(order.transportCharge || 0),
          });

          const totalWeightKg = round4(effectiveInlineQty * weightPerUnit);
          const unitProdCost =
            Number(existingNotes.productionCostPerUnit) ||
            (orderUnitsQty > 0 && Number(existingNotes.productionCost) > 0
              ? round4(Number(existingNotes.productionCost) / orderUnitsQty)
              : 0);
          const totalProdCost = round2(effectiveInlineQty * unitProdCost);
          const profitAmt = round2(inlineTotals.totalAmount - totalProdCost);
          const marginPct =
            inlineTotals.totalAmount > 0 ? ((profitAmt / inlineTotals.totalAmount) * 100).toFixed(2) : '0';

          newNotes.quantityUnits = effectiveInlineQty;
          newNotes.totalWeightKg = totalWeightKg;
          newNotes.productionCostPerUnit = unitProdCost;
          newNotes.productionCost = totalProdCost.toFixed(2);
          newNotes.unitSellingPrice = String(effectiveInlineUnitPrice);
          newNotes.sellingCost = effectiveInlineUnitPrice.toFixed(2);
          newNotes.profitAmt = profitAmt;
          newNotes.margin = `${marginPct}% (\u20B9${profitAmt.toFixed(2)})`;
          updateBody.totalAmount = inlineTotals.totalAmount;
          hasNotesChange = true;
        }

        if (updateBody.outstanding !== undefined) {
          const finalTotal =
            updateBody.totalAmount !== undefined ? Number(updateBody.totalAmount) : Number(order.totalAmount || 0);
          updateBody.paidAmount = round2(Math.max(0, finalTotal - updateBody.outstanding));
        }

        if (hasNotesChange) {
          updateBody.notes = newNotes;
        }

        await api.put(`/sales/${rowId}`, updateBody);
      }

      toast.success(`${Object.keys(grouped).length} order(s) updated successfully!`);
      fetchData();
    } catch (err: any) {
      const detail = err.response?.data?.errors?.detail || err.response?.data?.message || err.message || 'Failed to save changes';
      toast.error(detail);
    }
  };

  const columns: Column<any>[] = [
    {
      header: 'Name',
      cell: (o) => <span className="font-semibold text-gray-900 dark:text-white uppercase">{o.customer?.name || 'Unknown'}</span>,
    },
    {
      header: 'Batch Used',
      cell: (o) => (
        <span className="text-sm font-semibold text-blue-600 dark:text-blue-400">
          {o.fifoBatches || '-'}
        </span>
      ),
    },
    {
      header: 'Order Date',
      cell: (o) => <span className="text-sm text-gray-900 dark:text-gray-100">{formatDate(o.orderDate)}</span>,
    },
    {
      header: 'Delivery Date',
      cell: (o) => <span className="text-sm text-gray-900 dark:text-gray-100">{o.deliveryDate ? formatDate(o.deliveryDate) : '-'}</span>,
    },
    {
      header: 'TYPE',
      editableKey: 'type',
      inlineEditable: true,
      cell: (o) => {
        const data = parseNotes(o.notes);
        return <span className="text-sm text-gray-900 dark:text-gray-100">{data.type || '-'}</span>;
      },
    },
    {
      header: 'Qty (Units)',
      editableKey: 'quantity',
      inlineEditable: true,
      inputType: 'number',
      cell: (o) => {
        const qty = o.items?.reduce((sum: number, i: any) => sum + i.quantity, 0) || 0;
        return <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{qty}</span>;
      },
    },
    {
      header: 'Quantity (KG)',
      cell: (o) => {
        const data = parseNotes(o.notes);
        const kg = o.netWeightKg != null ? Number(o.netWeightKg) : (data.totalWeightKg ? Number(data.totalWeightKg) : 0);
        return <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{kg > 0 ? `${kg.toFixed(2)} KG` : '-'}</span>;
      },
    },
    {
      header: 'Production Cost',
      editableKey: 'productionCost',
      inlineEditable: true,
      inputType: 'number',
      cell: (o) => {
        const data = parseNotes(o.notes);
        return <span className="text-sm text-gray-900 dark:text-gray-100">{data.productionCost ? formatCurrency(Number(data.productionCost)) : '-'}</span>;
      },
    },
    {
      header: 'Unit Selling Price',
      editableKey: 'sellingCost',
      inlineEditable: true,
      inputType: 'number',
      cell: (o) => {
        const data = parseNotes(o.notes);
        const resolvedPrice = resolveHydratedUnitPrice({
          orderTotalAmount: o.totalAmount,
          orderSubtotal: o.subtotal,
          orderDiscount: o.discount,
          orderTotalGst: o.totalGst,
          orderTransportCharge: o.transportCharge,
          items: o.items,
          notes: data,
        });
        return (
          <span className="text-sm text-gray-900 dark:text-gray-100">
            {resolvedPrice > 0 ? formatCurrency(resolvedPrice) : '-'}
          </span>
        );
      },
    },
    {
      header: 'Margin %',
      cell: (o) => {
        const data = parseNotes(o.notes);
        if (!data.margin) return <span className="text-sm text-gray-900 dark:text-gray-100">-</span>;
        const parts = data.margin.split(' (');
        return <span className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">{parts[0]}</span>;
      },
    },
    {
      header: 'Margin Amount',
      cell: (o) => {
        const data = parseNotes(o.notes);
        if (!data.margin) return <span className="text-sm text-gray-900 dark:text-gray-100">-</span>;
        const parts = data.margin.split(' (');
        const amt = parts[1] ? parts[1].replace(')', '') : '-';
        const numAmt = Number(amt.replace(/[^0-9.-]+/g, ''));
        return <span className="text-sm font-medium text-blue-600 dark:text-blue-400">
          {isNaN(numAmt) ? amt : formatCurrency(numAmt)}
        </span>;
      },
    },
    {
      header: 'Total Selling Amount',
      editableKey: 'subtotal',
      inlineEditable: true,
      inputType: 'number',
      cell: (o) => {
        const total = Number(o.subtotal || o.totalAmount || 0);
        return <span className="font-semibold text-gray-900 dark:text-white">{formatCurrency(total)}</span>;
      },
    },
    {
      header: 'Status',
      editableKey: 'status',
      inlineEditable: true,
      cell: (o) => <StatusBadge status={o.status} />,
    },
    {
      header: 'Credit',
      editableKey: 'creditNotes',
      inlineEditable: true,
      inputType: 'number',
      cell: (o) => {
        const data = parseNotes(o.notes);
        const creditAmt = Number(
          data.creditNotes !== undefined && data.creditNotes !== null && data.creditNotes !== ''
            ? data.creditNotes
            : (o.outstanding ?? 0)
        ) || 0;
        return (
          <span className={creditAmt > 0 ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-gray-500'}>
            {formatCurrency(creditAmt)}
          </span>
        );
      },
    },
{
      header: 'Actions',
      cell: (o) => (
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setSelectedInvoiceOrder(o);
              setIsInvoiceModalOpen(true);
            }}
            className="rounded-lg p-1.5 text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/50"
            title="View / Print Proforma Invoice"
          >
            <Printer className="h-4 w-4" />
          </button>
          <button
            onClick={() => handleEditClick(o)}
            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/50"
            title="Edit Order"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-pencil"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
          </button>
          <button
            onClick={() => handleDelete(o.id)}
            className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/50"
            title="Delete Order"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-trash-2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>
          </button>
        </div>
      ),
    },
      ];

  return (
    <div className="space-y-6">
      {!isMobile ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Sales & Orders</h1>
            <p className="text-sm text-gray-500">Create orders, generate GST invoices, track receivables</p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsHistoryModalOpen(true)}
              className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 transition-colors dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              <History className="h-4 w-4 text-purple-600 dark:text-purple-400" />
              <span>Import History</span>
            </button>

            <button
              onClick={handleExport}
              className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 transition-colors dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              <Download className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>Export CSV</span>
            </button>

            <button
              onClick={() => setIsImportModalOpen(true)}
              className="flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 transition-colors"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>Import Data</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="min-w-0 flex-1 pr-2">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white truncate">Sales & Orders</h1>
            <p className="text-xs text-gray-500 line-clamp-1">Create orders, generate GST invoices, track receivables</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              onClick={toggleViewMode}
              className="rounded-xl bg-white p-2 text-gray-600 shadow-sm border border-gray-200 active:bg-gray-50 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300 dark:active:bg-gray-800"
            >
              {viewMode === 'card' ? <Table className="h-5 w-5" /> : <LayoutGrid className="h-5 w-5" />}
            </button>
          </div>
        </div>
      )}

      {isMobile && (
        <MobileFilterBar
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search sales..."
          startDate={startDate}
          onStartDateChange={setStartDate}
          endDate={endDate}
          onEndDateChange={setEndDate}
          statusFilter={statusFilter}
          onStatusChange={setStatusFilter}
          statusOptions={[
            { label: 'Pending', value: 'PENDING' },
            { label: 'Confirmed', value: 'CONFIRMED' },
            { label: 'Delivered', value: 'DELIVERED' },
            { label: 'Partially Returned', value: 'PARTIALLY_RETURNED' },
            { label: 'Returned', value: 'RETURNED' },
            { label: 'Cancelled', value: 'CANCELLED' }
          ]}
          onAddClick={() => {
            setIsEdit(false);
            setCustomerId('');
            setPaymentMethod('CREDIT');
            setPaidAmount('');
            setItems([{ productId: '', quantity: '', unitPrice: '', gstRate: 0 }]);
            setEditFormData({
              batchUsed: '',
              orderDate: new Date().toISOString().split('T')[0],
              deliveryDate: '',
              type: '',
              productId: '',
              weightPerUnit: 0,
              totalWeightKg: 0,
              returnedQty: 0,
              productionCostPerUnit: 0,
              profitAmt: 0,
              mrp: 0,
              regionalPrice: 0,
              productionCost: '',
              sellingCost: '',
              margin: '',
              discount: 0,
              gstRate: 0,
              transportCharge: 0,
              totalAmount: 0,
              status: 'PENDING',
              outstanding: 0,
              creditNotes: '',
              stockVersion: undefined,
              updatedAt: '',
            });
            setIsCreateOpen(true);
          }}
          addButtonLabel="Create Sales Order"
          onUnlockToggle={() => setMobileUnlocked(!mobileUnlocked)}
          isUnlocked={mobileUnlocked}
          pendingEditCount={mobilePendingCount}
        />
      )}

      {salesSummary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/20">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              {hasActiveFilter ? 'Filtered Sold KG' : 'Total Sold KG'}
            </p>
            <p className="mt-1 text-lg font-bold text-gray-900 dark:text-white">
              {Number((hasActiveFilter ? salesSummary.filteredSoldKg : salesSummary.overallSoldKg) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} KG
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              {hasActiveFilter
                ? `All orders: ${Number(salesSummary.overallSoldKg || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} KG (${salesSummary.overallActiveOrderCount} orders)`
                : `Across ${salesSummary.overallActiveOrderCount || 0} active orders`}
            </p>
          </div>
          <div className="rounded-xl border border-blue-200/80 bg-blue-50/60 p-3.5 dark:border-blue-900/50 dark:bg-blue-950/20">
            <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">Batch Produced</p>
            <p className="mt-1 text-lg font-bold text-gray-900 dark:text-white">
              {Number(salesSummary.totalProducedKg || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} KG
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">Verified candle batches</p>
          </div>
          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/20">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Candle Remaining</p>
            <p className="mt-1 text-lg font-bold text-gray-900 dark:text-white">
              {Number(salesSummary.remainingCandleKg || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} KG
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">Produced − Net Sold</p>
          </div>
          <div className="rounded-xl border border-gray-200/80 bg-white p-3.5 dark:border-gray-800 dark:bg-gray-900">
            <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              {hasActiveFilter ? 'Filtered Revenue' : 'Total Sales Revenue'}
            </p>
            <p className="mt-1 text-lg font-bold text-gray-900 dark:text-white">
              {formatCurrency((hasActiveFilter ? salesSummary.filteredRevenue : salesSummary.overallRevenue) || 0)}
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              {hasActiveFilter ? `${salesSummary.filteredActiveOrderCount || 0} matching orders` : `All ${salesSummary.overallOrderCount || 0} sales orders`}
            </p>
          </div>
        </div>
      )}

      {(!isMobile || viewMode === 'table') ? (
        <div className={cn("bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-800 overflow-hidden", !isMobile && "border-none shadow-none bg-transparent")}>
          <DataTable 
            totalItems={totalItems}
            limit={limit}
            onLimitChange={(l) => { setLimit(l); setPage(1); }}
            columns={columns}
            data={orders}
            searchPlaceholder="Search by order, customer..."
            searchValue={search}
            onSearch={setSearch}
            onAddClick={() => {
              setIsEdit(false);
              setCustomerId('');
              setPaymentMethod('CREDIT');
              setPaidAmount('');
              setItems([{ productId: '', quantity: '', unitPrice: '', gstRate: 0 }]);
              setEditFormData({
                batchUsed: '',
                orderDate: new Date().toISOString().split('T')[0],
                deliveryDate: '',
                type: '',
                productId: '',
                weightPerUnit: 0,
                totalWeightKg: 0,
                returnedQty: 0,
                productionCostPerUnit: 0,
                profitAmt: 0,
                mrp: 0,
                regionalPrice: 0,
                productionCost: '',
                sellingCost: '',
                margin: '',
                discount: 0,
                gstRate: 0,
                transportCharge: 0,
                totalAmount: 0,
                status: 'PENDING',
                outstanding: 0,
                creditNotes: '',
                stockVersion: undefined,
                updatedAt: '',
              });
              setIsCreateOpen(true);
            }}
            addButtonLabel="Create Sales Order"
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            isLoading={isLoading}
            startDate={startDate}
            onStartDateChange={setStartDate}
            endDate={endDate}
            onEndDateChange={setEndDate}
            statusFilter={statusFilter}
            onStatusChange={setStatusFilter}
            statusOptions={[
              { label: 'Pending', value: 'PENDING' },
              { label: 'Confirmed', value: 'CONFIRMED' },
              { label: 'In Production', value: 'IN_PRODUCTION' },
              { label: 'Ready', value: 'READY' },
              { label: 'Dispatched', value: 'DISPATCHED' },
              { label: 'Delivered', value: 'DELIVERED' },
              { label: 'Partially Returned', value: 'PARTIALLY_RETURNED' },
              { label: 'Returned', value: 'RETURNED' },
              { label: 'Cancelled', value: 'CANCELLED' },
            ]}
            enableInlineEdit={true}
            onBatchSave={handleBatchSave}
            selectable={true}
            onDeleteSelected={handleDeleteSelected}
            hideToolbar={isMobile}
            externalUnlocked={isMobile ? mobileUnlocked : undefined}
            onExternalUnlockToggle={isMobile ? () => setMobileUnlocked(!mobileUnlocked) : undefined}
            onPendingCountChange={isMobile ? setMobilePendingCount : undefined}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {orders.length === 0 && !isLoading && (
            <div className="text-center py-10 text-gray-500">No sales orders found.</div>
          )}
          {orders.map((order: any) => (
            <div key={order.id} className="bg-white dark:bg-gray-900 rounded-xl p-4 shadow-sm border border-gray-200 dark:border-gray-800" onClick={() => handleEditClick(order)}>
              <div className="flex justify-between items-start mb-2">
                <div>
                  <div className="font-semibold text-gray-900 dark:text-gray-100">{order.orderNumber}</div>
                  <div className="text-sm text-gray-500">{order.customer?.name}</div>
                </div>
                <div className="text-right">
                  <div className="font-bold text-gray-900 dark:text-gray-100">{formatCurrency(order.totalAmount)}</div>
                  <div className="text-xs text-gray-400">{new Date(order.orderDate).toLocaleDateString()}</div>
                </div>
              </div>
              <div className="flex justify-between items-center mt-3 pt-3 border-t border-gray-100 dark:border-gray-800">
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                    order.status === 'DELIVERED' ? 'bg-emerald-100 text-emerald-800' :
                    order.status === 'PARTIALLY_RETURNED' ? 'bg-orange-100 text-orange-800' :
                    order.status === 'RETURNED' || order.status === 'CANCELLED' ? 'bg-red-100 text-red-800' :
                    'bg-blue-100 text-blue-800'
                  }`}>
                    {order.status.replace(/_/g, ' ')}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedInvoiceOrder(order);
                      setIsInvoiceModalOpen(true);
                    }}
                    className="flex items-center gap-1 rounded-lg bg-purple-50 px-2 py-1 text-xs font-semibold text-purple-700 dark:bg-purple-900/30 dark:text-purple-300"
                  >
                    <Printer className="h-3 w-3" />
                    <span>Bill</span>
                  </button>
                </div>
                <div className="text-sm font-medium text-gray-600 dark:text-gray-400">
                  {order.items?.reduce((sum: number, i: any) => sum + i.quantity, 0)} Units
                </div>
              </div>
            </div>
          ))}

          <MobilePagination
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            totalItems={totalItems}
            limit={limit}
            onLimitChange={setLimit}
          />
        </div>
      )}

      {/* Create Order Modal */}
      {isCreateOpen && (
        <div className={cn("fixed inset-0 z-50 flex overflow-y-auto", isMobile ? "flex-col bg-gray-50 dark:bg-gray-950 pt-4 pb-20 px-4" : "items-center justify-center bg-black/40 p-4 backdrop-blur-sm")}>
          <div className={cn("w-full bg-white dark:bg-gray-900 relative", isMobile ? "flex-1 border-0 shadow-none" : "max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl border border-gray-200 p-6 shadow-2xl dark:border-gray-800")}>
            
            {/* Saving Loading Screen Overlay */}
            {isSubmitting && (
              <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-white/90 dark:bg-gray-900/90 backdrop-blur-md rounded-3xl transition-all">
                <div className="flex flex-col items-center gap-4 p-8 rounded-2xl bg-white dark:bg-gray-800 shadow-2xl border border-gray-100 dark:border-gray-700 max-w-sm mx-4 text-center animate-in fade-in zoom-in-95 duration-200">
                  <div className="relative">
                    <div className="w-16 h-16 rounded-full border-4 border-blue-100 dark:border-blue-900/50 border-t-blue-600 animate-spin" />
                    <Package className="w-7 h-7 text-blue-600 dark:text-blue-400 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-gray-900 dark:text-white">
                      {isEdit ? 'Saving Order Changes...' : 'Creating Sales Order...'}
                    </h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5 leading-relaxed">
                      Please wait while the system saves your order and allocates inventory.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-semibold">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Processing transaction...</span>
                  </div>
                </div>
              </div>
            )}

            <div className={cn("flex justify-between items-center", isMobile ? "mb-6" : "mb-4")}>
              <h2 className={cn("font-bold text-gray-900 dark:text-white", isMobile ? "text-xl" : "text-lg")}>
                {isEdit ? 'Edit Sales Order' : 'Create Sales Order'}
              </h2>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => !isSubmitting && setIsCreateOpen(false)}
                className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Select Customer *</label>
                  <SearchableSelect
                    required
                    value={customerId}
                    onChange={(val) => setCustomerId(val)}
                    placeholder="-- Choose Customer --"
                    options={customers.map((c: any) => ({ value: c.id, label: `${c.name} (${c.type})` }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Payment Terms</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => {
                      setPaymentMethod(e.target.value);
                      if (e.target.value !== 'CREDIT') {
                        setPaidAmount('');
                      }
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  >
                    <option value="CREDIT">Credit (On Account)</option>
                    <option value="CASH">Cash</option>
                    <option value="UPI">UPI / GPay</option>
                    <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS)</option>
                  </select>
                </div>
              </div>

              {paymentMethod === 'CREDIT' && (
                <div className="pt-4 border-t border-gray-100 dark:border-gray-800">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Advance / Paid Amount (₹)</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="0.00"
                        value={paidAmount}
                        onChange={(e) => {
                          if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                          const newPaid = e.target.value === '' ? '' : (e.target.value as any);
                          setPaidAmount(newPaid);
                          const remainingCredit = Math.max(0, editFormData.totalAmount - (newPaid === '' ? 0 : Number(newPaid)));
                          setEditFormData((prev) => ({
                            ...prev,
                            creditNotes: remainingCredit > 0 ? String(remainingCredit) : '0',
                          }));
                        }}
                        className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Credit Amount (₹)</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="0.00"
                        value={Math.max(0, editFormData.totalAmount - (paidAmount === '' ? 0 : Number(paidAmount)))}
                        onChange={(e) => {
                          if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                          const creditAmt = e.target.value === '' ? 0 : Number(e.target.value);
                          const newPaid = Math.max(0, editFormData.totalAmount - creditAmt);
                          setPaidAmount(newPaid);
                          setEditFormData((prev) => ({
                            ...prev,
                            creditNotes: creditAmt > 0 ? String(creditAmt) : '0',
                          }));
                        }}
                        className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                      />
                    </div>
                  </div>
                  <p className="text-[10px] text-gray-500 mt-2">Enter either the Advance Paid or the Credit Amount. They will sync automatically.</p>
                </div>
              )}

              {/* Order Details */}
              <div className="grid grid-cols-2 gap-4 pt-4 border-t border-gray-100 dark:border-gray-800">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Order Date *</label>
                  <input
                    type="date"
                    required
                    value={editFormData.orderDate}
                    onChange={(e) => setEditFormData({ ...editFormData, orderDate: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Delivery Date</label>
                  <input
                    type="date"
                    value={editFormData.deliveryDate}
                    onChange={(e) => setEditFormData({ ...editFormData, deliveryDate: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                </div>
              </div>

              {/* Product Info */}
              <div className="p-4 bg-gray-50 dark:bg-gray-800/50 rounded-2xl border border-gray-200 dark:border-gray-800 space-y-4">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Product & Pricing</h3>
                
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Select Product *</label>
                  <SearchableSelect
                    required
                    value={items[0]?.productId || ''}
                    onChange={(val) => {
                      const newItems = [...(items || [{}])];
                      newItems[0] = { ...newItems[0], productId: val };
                      setItems(newItems);
                      
                      const selectedProduct = products.find((p: any) => p.id === val);
                      if (selectedProduct) {
                        const prodCostPerUnit = selectedProduct.prodCostPerUnit || (selectedProduct.totalProdCost / (selectedProduct.qty || 1)) || 0;
                        setEditFormData({
                          ...editFormData,
                          productId: val,
                          weightPerUnit: selectedProduct.weightKg || 1,
                          productionCostPerUnit: prodCostPerUnit,
                          mrp: selectedProduct.mrp || 0,
                          regionalPrice: selectedProduct.regionalPrice || 0,
                        });
                        if (!isEdit || !newItems[0].unitPrice) {
                          newItems[0].unitPrice = selectedProduct.sellingPrice || selectedProduct.mrp || 0;
                        }
                        setItems(newItems);
                      }
                    }}
                    placeholder="-- Choose Product --"
                    options={products.map((p: any) => ({ value: p.id, label: `${p.name} (${p.sku || 'No SKU'})` }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Quantity (Units) *</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={items?.[0]?.quantity ?? ''}
                    onChange={(e) => {
                      if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                      const newItems = [...(items || [{}])];
                      newItems[0] = { ...newItems[0], quantity: e.target.value };
                      setItems(newItems);
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Total Weight (KG)</label>
                  <input
                    type="text"
                    readOnly
                    value={Number(editFormData.totalWeightKg || 0).toFixed(2)}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm bg-gray-50 text-gray-900 font-semibold dark:border-gray-800 dark:bg-gray-900 dark:text-white cursor-not-allowed"
                  />
                  <p className="text-[10px] text-gray-500 mt-1">Auto-calculated: Qty × {Number(editFormData.weightPerUnit || 0)} KG/Unit</p>
                </div>
                <div>
                  <div className="flex justify-between items-center">
                    <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Unit Production Cost (₹)</label>
                    {editFormData.productId && (
                      <button 
                        type="button" 
                        onClick={() => {
                          const selectedProduct = products.find((p: any) => p.id === editFormData.productId);
                          if (selectedProduct) {
                            const prodCostPerUnit = selectedProduct.prodCostPerUnit || (selectedProduct.totalProdCost / (selectedProduct.qty || 1)) || 0;
                            setEditFormData({ ...editFormData, productionCostPerUnit: prodCostPerUnit });
                          }
                        }}
                        className="text-[10px] text-blue-500 hover:underline font-semibold"
                      >
                        Reset to Default
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={editFormData.productionCostPerUnit ?? ''}
                    onChange={(e) => {
                      if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                      setEditFormData({ ...editFormData, productionCostPerUnit: e.target.value === '' ? '' : e.target.value as any });
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                  <p className="text-[10px] text-gray-500 mt-1">Editable (Default from Product Pricing Engine)</p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Total Production Cost (₹)</label>
                  <input
                    type="text"
                    readOnly
                    value={editFormData.productionCost || '0.00'}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm bg-gray-50 text-gray-900 font-semibold dark:border-gray-800 dark:bg-gray-900 dark:text-white cursor-not-allowed"
                  />
                  <p className="text-[10px] text-gray-500 mt-1">Auto-calculated: {items?.[0]?.quantity || 1} Units × ₹{Number(editFormData.productionCostPerUnit || 0).toFixed(2)}/Unit</p>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Unit Selling Price (₹)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={items?.[0]?.unitPrice ?? ''}
                    onChange={(e) => {
                      if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                      const newItems = [...(items || [{}])];
                      newItems[0] = { ...newItems[0], unitPrice: e.target.value === '' ? '' : (e.target.value as any) };
                      setItems(newItems);
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                </div>

                {isEdit && items.length > 1 && (
                  <div className="space-y-2 rounded-xl border border-gray-200 dark:border-gray-700 p-3 bg-white dark:bg-gray-900">
                    <div className="text-xs font-semibold text-gray-700 dark:text-gray-300">Order Line Items ({items.length})</div>
                    {items.map((lineItem: any, idx: number) => {
                      const prodMatch = products.find((p: any) => p.id === lineItem.productId);
                      return (
                        <div key={lineItem.id || idx} className="grid grid-cols-12 gap-2 items-center text-xs">
                          <div className="col-span-5 font-medium truncate text-gray-800 dark:text-gray-200">
                            {prodMatch?.name || `Item #${idx + 1}`}
                          </div>
                          <div className="col-span-3">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`Item ${idx + 1} quantity`}
                              value={lineItem.quantity ?? ''}
                              onChange={(e) => {
                                if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                                const next = [...items];
                                next[idx] = { ...next[idx], quantity: e.target.value === '' ? '' : Number(e.target.value) };
                                setItems(next);
                              }}
                              className="w-full rounded-lg border border-gray-200 p-1.5 text-xs dark:border-gray-700 dark:bg-gray-950 dark:text-white"
                              placeholder="Qty"
                            />
                          </div>
                          <div className="col-span-4">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`Item ${idx + 1} unit price`}
                              value={lineItem.unitPrice ?? ''}
                              onChange={(e) => {
                                if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                                const next = [...items];
                                next[idx] = { ...next[idx], unitPrice: e.target.value === '' ? '' : Number(e.target.value) };
                                setItems(next);
                              }}
                              className="w-full rounded-lg border border-gray-200 p-1.5 text-xs dark:border-gray-700 dark:bg-gray-950 dark:text-white"
                              placeholder="Rate"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Order Discount (₹)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={editFormData.discount ?? 0}
                    onChange={(e) => {
                      if (e.target.value !== '' && !/^\d*\.?\d*$/.test(e.target.value)) return;
                      setEditFormData({
                        ...editFormData,
                        discount: e.target.value === '' ? ('' as any) : Number(e.target.value),
                      });
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Total Selling Amount (₹)</label>
                  <input
                    type="text"
                    readOnly
                    value={editFormData.totalAmount || 0}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm bg-gray-50 text-gray-900 font-semibold dark:border-gray-800 dark:bg-gray-900 dark:text-white cursor-not-allowed"
                  />
                  <p className="text-[10px] text-gray-500 mt-1">Auto-calculated: Sum(Qty × Unit Price) − Discount + Tax</p>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Margin % & Amount</label>
                  <input
                    type="text"
                    readOnly
                    value={String(editFormData.margin || '-').replace(/â,¹/g, '₹')}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm bg-gray-50 text-gray-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400 cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Order Status</label>
                  <select
                    value={editFormData.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value;
                      const orderedQty = Number(items?.[0]?.quantity) || 0;
                      const nextReturned =
                        nextStatus === 'RETURNED' || nextStatus === 'CANCELLED'
                          ? orderedQty
                          : nextStatus === 'PARTIALLY_RETURNED'
                          ? editFormData.returnedQty
                          : 0;
                      setEditFormData({ ...editFormData, status: nextStatus, returnedQty: nextReturned });
                    }}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                  >
                    <option value="PENDING">Pending</option>
                    <option value="CONFIRMED">Confirmed</option>
                    <option value="IN_PRODUCTION">In Production</option>
                    <option value="READY">Ready</option>
                    <option value="DISPATCHED">Dispatched</option>
                    <option value="DELIVERED">Delivered</option>
                    <option value="PARTIALLY_RETURNED">Partially Returned</option>
                    <option value="RETURNED">Returned</option>
                    <option value="CANCELLED">Cancelled</option>
                  </select>
                </div>

                {isEdit && (
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
                      Returned Units (of {Number(items?.[0]?.quantity) || 0})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={Number(items?.[0]?.quantity) || 0}
                      step="any"
                      disabled={editFormData.status === 'CANCELLED' || editFormData.status === 'RETURNED'}
                      value={editFormData.returnedQty ?? 0}
                      onChange={(e) => {
                        const raw = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value));
                        const orderedQty = Number(items?.[0]?.quantity) || 0;
                        const clamped = Math.min(raw, orderedQty);
                        setEditFormData({ ...editFormData, returnedQty: clamped });
                      }}
                      className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white disabled:opacity-50"
                    />
                    <p className="text-[10px] text-gray-500 mt-1">
                      Net Active Stock Held:{' '}
                      {(
                        (editFormData.status === 'CANCELLED' || editFormData.status === 'RETURNED'
                          ? 0
                          : Math.max(0, (Number(items?.[0]?.quantity) || 0) - (Number(editFormData.returnedQty) || 0))) *
                        (Number(editFormData.weightPerUnit) || 0)
                      ).toFixed(2)}{' '}
                      KG
                    </p>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3 pt-6 border-t border-gray-100 dark:border-gray-800">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setIsCreateOpen(false)}
                  className="rounded-xl px-5 py-2.5 text-sm font-semibold text-gray-600 hover:bg-gray-100 transition-colors dark:text-gray-300 dark:hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed min-w-[140px]"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{isEdit ? 'Saving Changes...' : 'Creating Order...'}</span>
                    </>
                  ) : (
                    <span>{isEdit ? 'Save Changes' : 'Create Order'}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Import Modal */}
      <OrderImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={() => {
          fetchData();
        }}
      />

      {/* Import History Modal */}
      <ImportHistoryModal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
      />

      {/* Official Proforma / Tax Invoice Modal */}
      <InvoiceModal
        isOpen={isInvoiceModalOpen}
        onClose={() => {
          setIsInvoiceModalOpen(false);
          setSelectedInvoiceOrder(null);
        }}
        order={selectedInvoiceOrder}
      />
    </div>
  );
}

