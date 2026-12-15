'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import DataTable, { Column } from '@/components/shared/DataTable';
import { formatDate } from '@/lib/utils';
import {
  Phone,
  AlertTriangle,
  CheckCircle,
  Clock,
  MessageCircle,
  Bell,
  CalendarClock,
  History,
  Archive,
  X,
  Send,
  RefreshCw,
  Copy,
} from 'lucide-react';
import api from '@/lib/api';
import { toast } from 'sonner';
import type {
  CustomerStockPrediction,
  PredictionSummary,
} from '@/lib/customer-predictions';

type StatusTab = 'ACTIVE' | 'ACTION' | 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT' | 'REMINDERS' | 'ALL';

const EMPTY_SUMMARY: PredictionSummary = {
  total: 0,
  critical: 0,
  warning: 0,
  healthy: 0,
  dormant: 0,
  actionRequired: 0,
  remindersDue: 0,
  scheduledReminders: 0,
  repeatCustomers: 0,
  singleOrderCustomers: 0,
  baselineDailyKgRate: 0.9,
};

function addDaysISO(days: number): string {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return target.toISOString().slice(0, 10);
}

function getRunOutCountdownText(daysUntilRunOut: number): string {
  if (daysUntilRunOut < 0) {
    const abs = Math.abs(daysUntilRunOut);
    return abs === 1 ? '1 day overdue' : `${abs} days overdue`;
  }
  if (daysUntilRunOut === 0) return 'Due today';
  if (daysUntilRunOut === 1) return 'In 1 day';
  return `In ${daysUntilRunOut} days`;
}

function StockAlertsContent() {
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get('search') || '';

  const [allPredictions, setAllPredictions] = useState<CustomerStockPrediction[]>([]);
  const [summary, setSummary] = useState<PredictionSummary>(EMPTY_SUMMARY);
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncingAlerts, setIsSyncingAlerts] = useState(false);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(15);
  const [search, setSearch] = useState(initialSearch);
  const [statusTab, setStatusTab] = useState<StatusTab>(initialSearch ? 'ALL' : 'ACTIVE');
  const [repeatOnly, setRepeatOnly] = useState(false);

  // Follow-up & Reminder Modal State
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerStockPrediction | null>(null);
  const [followupType, setFollowupType] = useState<'CALL' | 'WHATSAPP' | 'VISIT' | 'OTHER'>('CALL');
  const [followupNotes, setFollowupNotes] = useState('');
  const [followupNextDate, setFollowupNextDate] = useState('');
  const [isSavingFollowup, setIsSavingFollowup] = useState(false);

  // History Inspection Modal
  const [historyCustomer, setHistoryCustomer] = useState<CustomerStockPrediction | null>(null);

  const fetchPredictions = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await api.get('/customers/predictions?includeMeta=true');
      const payload = res.data?.data;
      if (Array.isArray(payload)) {
        setAllPredictions(payload);
      } else if (payload && Array.isArray(payload.predictions)) {
        setAllPredictions(payload.predictions);
        setSummary(payload.summary || EMPTY_SUMMARY);
      } else {
        setAllPredictions([]);
      }
    } catch (err) {
      toast.error('Failed to load stock predictions');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPredictions();
  }, [fetchPredictions]);

  useEffect(() => {
    if (initialSearch) {
      setSearch(initialSearch);
      setStatusTab('ALL');
    }
  }, [initialSearch]);

  const filteredPredictions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allPredictions.filter((item) => {
      if (q) {
        const hay = [item.name, item.customerCode, item.route, item.district, item.productSummary]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (repeatOnly && item.orderCount < 2) return false;

      if (statusTab === 'ACTIVE') return item.status !== 'DORMANT';
      if (statusTab === 'ACTION') {
        return item.status === 'CRITICAL' || item.status === 'WARNING' || item.isReminderDue;
      }
      if (statusTab === 'REMINDERS') return Boolean(item.nextFollowupDate);
      if (statusTab !== 'ALL') return item.status === statusTab;

      return true;
    });
  }, [allPredictions, search, repeatOnly, statusTab]);

  const totalItems = filteredPredictions.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  const safePage = Math.min(page, totalPages);
  const paginatedData = filteredPredictions.slice((safePage - 1) * limit, safePage * limit);

  const openFollowupModal = (
    customer: CustomerStockPrediction,
    defaultType: 'CALL' | 'WHATSAPP' | 'VISIT' | 'OTHER' = 'CALL'
  ) => {
    setSelectedCustomer(customer);
    setFollowupType(defaultType);
    setFollowupNotes(
      defaultType === 'WHATSAPP'
        ? `Sent WhatsApp stock reminder (${customer.lastOrderQty} kg ${customer.productSummary}).`
        : ''
    );
    setFollowupNextDate(
      customer.nextFollowupDate ? customer.nextFollowupDate.slice(0, 10) : addDaysISO(7)
    );
  };

  const handleSaveFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;

    setIsSavingFollowup(true);
    try {
      await api.post('/customers/followups', {
        customerId: selectedCustomer.id,
        type: followupType,
        notes: followupNotes.trim() || `${followupType} follow-up logged from Stock Alerts`,
        nextDate: followupNextDate || null,
      });
      toast.success(
        followupNextDate
          ? `Reminder scheduled for ${formatDate(followupNextDate)}`
          : 'Follow-up logged successfully!'
      );
      setSelectedCustomer(null);
      await fetchPredictions();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to save follow-up reminder');
    } finally {
      setIsSavingFollowup(false);
    }
  };

  const handleClearReminder = async (customer: CustomerStockPrediction) => {
    try {
      await api.patch('/customers/followups', {
        customerId: customer.id,
        action: 'clearReminder',
      });
      toast.success(`Cleared scheduled reminder for ${customer.name}`);
      await fetchPredictions();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to clear reminder');
    }
  };

  const handleCopyReminder = async (customer: CustomerStockPrediction) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(customer.whatsappMessage);
        toast.success(`Copied stock reminder message for ${customer.name}`);
      } else {
        toast.error('Clipboard is not supported in this browser');
      }
    } catch {
      toast.error('Failed to copy reminder message');
    }
  };

  const handleSyncNotifications = async () => {
    setIsSyncingAlerts(true);
    try {
      const res = await api.post('/customers/predictions', { includeWarning: true });
      const msg = res.data?.message || 'Alerts synced to notifications';
      toast.success(msg);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to sync alert notifications');
    } finally {
      setIsSyncingAlerts(false);
    }
  };

  const columns: Column<CustomerStockPrediction>[] = [
    {
      header: 'Customer',
      accessorKey: 'name',
      cell: (i) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-gray-900 dark:text-white uppercase">{i.name}</span>
            <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              {i.customerType}
            </span>
            {i.vipSlipping && (
              <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700 dark:bg-purple-500/20 dark:text-purple-300">
                Repeat Delay
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            {i.route && <span>Route: {i.route}</span>}
            {i.isReminderDue && (
              <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                <Bell className="h-3 w-3" /> Reminder Due
              </span>
            )}
            {i.isSnoozed && i.nextFollowupDate && (
              <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                <CalendarClock className="h-3 w-3" /> Remind {formatDate(i.nextFollowupDate)}
              </span>
            )}
          </div>
          {i.lastFollowup?.notes && (
            <p className="max-w-[240px] truncate text-[11px] text-gray-500 dark:text-gray-400" title={i.lastFollowup.notes}>
              Note ({i.lastFollowup.type}): {i.lastFollowup.notes}
            </p>
          )}
        </div>
      ),
    },
    {
      header: 'Last Delivered',
      cell: (i) => (
        <div className="space-y-0.5">
          <span className="block text-sm font-semibold text-gray-900 dark:text-white">
            {i.lastOrderQty} kg
          </span>
          <span className="block max-w-[190px] truncate text-xs text-gray-600 dark:text-gray-300" title={i.productSummary}>
            {i.productSummary}
          </span>
          <span className="block text-xs text-gray-500">
            {formatDate(i.lastOrderDate)} ({i.daysSinceLastOrder}d ago)
          </span>
        </div>
      ),
    },
    {
      header: 'Usage & Cycle',
      cell: (i) => (
        <div className="space-y-0.5">
          <span className="block text-sm font-medium text-gray-900 dark:text-gray-100">
            {i.avgCycleDays ? `Every ~${Math.round(i.avgCycleDays)}d` : `Est. ~${i.estimatedStockDays}d cycle`}
          </span>
          <span className="block text-xs text-gray-500">
            ~{i.dailyConsumptionRate} kg/day &bull; Suggest: ~{i.recommendedOrderKg} kg
          </span>
          <button
            type="button"
            onClick={() => setHistoryCustomer(i)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            <History className="h-3 w-3" />
            {i.orderCount} {i.orderCount === 1 ? 'order (Baseline)' : 'orders'}
          </button>
        </div>
      ),
    },
    {
      header: 'Run-Out Estimate',
      cell: (i) => {
        let colorClass = 'text-emerald-600 dark:text-emerald-400 font-medium';
        if (i.status === 'CRITICAL') colorClass = 'text-red-600 dark:text-red-400 font-bold';
        else if (i.status === 'WARNING') colorClass = 'text-amber-600 dark:text-amber-400 font-bold';
        else if (i.status === 'DORMANT') colorClass = 'text-slate-600 dark:text-slate-400 font-semibold';

        return (
          <div className="space-y-0.5">
            <span className={`block text-sm ${colorClass}`}>
              {getRunOutCountdownText(i.daysUntilRunOut)}
            </span>
            <span className="block text-xs text-gray-500">
              {formatDate(i.estimatedRunOutDate)}
            </span>
          </div>
        );
      },
    },
    {
      header: 'Status',
      cell: (i) => {
        if (i.status === 'CRITICAL') {
          return (
            <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-600/15 dark:bg-red-500/15 dark:text-red-300">
              <AlertTriangle className="h-3 w-3" /> Critical
            </span>
          );
        }
        if (i.status === 'WARNING') {
          return (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-600/20 dark:bg-amber-500/15 dark:text-amber-300">
              <Clock className="h-3 w-3" /> Due Soon
            </span>
          );
        }
        if (i.status === 'DORMANT') {
          return (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300">
              <Archive className="h-3 w-3" /> Win-Back
            </span>
          );
        }
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/15 dark:bg-emerald-500/15 dark:text-emerald-300">
            <CheckCircle className="h-3 w-3" /> Healthy
          </span>
        );
      },
    },
    {
      header: 'Action',
      cell: (i) => {
        const encodedMessage = encodeURIComponent(i.whatsappMessage);
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            {i.callNumber ? (
              <a
                href={`tel:${i.callNumber}`}
                onClick={() => openFollowupModal(i, 'CALL')}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors"
              >
                <Phone className="h-3.5 w-3.5" /> Call
              </a>
            ) : null}

            {i.whatsappNumber ? (
              <a
                href={`https://wa.me/${i.whatsappNumber}?text=${encodedMessage}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => openFollowupModal(i, 'WHATSAPP')}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-600 transition-colors"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            ) : null}

            <button
              type="button"
              onClick={() => openFollowupModal(i, 'CALL')}
              className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-700 shadow-xs hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 transition-colors"
            >
              <CalendarClock className="h-3.5 w-3.5" /> Remind
            </button>

            <button
              type="button"
              onClick={() => handleCopyReminder(i)}
              title="Copy customer reminder message for WhatsApp / SMS"
              className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-xs font-medium text-gray-600 shadow-xs hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700 transition-colors"
            >
              <Copy className="h-3.5 w-3.5" /> Copy
            </button>
          </div>
        );
      },
    },
  ];

  const tabs: { id: StatusTab; label: string; count: number }[] = [
    { id: 'ACTIVE', label: 'All Active', count: summary.critical + summary.warning + summary.healthy },
    { id: 'ACTION', label: 'Due & Soon', count: summary.actionRequired },
    { id: 'CRITICAL', label: 'Critical', count: summary.critical },
    { id: 'WARNING', label: 'Due Soon', count: summary.warning },
    { id: 'HEALTHY', label: 'Healthy', count: summary.healthy },
    { id: 'DORMANT', label: 'Win-Back (30d+)', count: summary.dormant },
    { id: 'REMINDERS', label: 'Reminders Set', count: summary.scheduledReminders },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            Stock Alerts &amp; Reorder Reminders
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Smart restock predictions built from delivered KG weight, purchase cadence, and scheduled follow-ups
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchPredictions}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-semibold text-gray-700 shadow-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleSyncNotifications}
            disabled={isSyncingAlerts || isLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            <Send className="h-3.5 w-3.5" />
            {isSyncingAlerts ? 'Sending Alerts...' : 'Send Due Reminders to Alerts'}
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => { setStatusTab('CRITICAL'); setPage(1); }}
          className={`text-left relative overflow-hidden rounded-2xl border p-5 shadow-[0_8px_30px_rgb(0,0,0,0.08)] backdrop-blur-2xl transition-all hover:shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:bg-[#12121a]/60 ${
            statusTab === 'CRITICAL'
              ? 'border-red-400 bg-red-50/70 dark:border-red-500/60'
              : 'border-white bg-white/60 dark:border-white/[0.05] dark:border-t-white/[0.15]'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-red-100 p-2.5 dark:bg-red-500/20">
              <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                Critical (Due Now / &le;30d Overdue)
              </p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{summary.critical}</h3>
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStatusTab('WARNING'); setPage(1); }}
          className={`text-left relative overflow-hidden rounded-2xl border p-5 shadow-[0_8px_30px_rgb(0,0,0,0.08)] backdrop-blur-2xl transition-all hover:shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:bg-[#12121a]/60 ${
            statusTab === 'WARNING'
              ? 'border-amber-400 bg-amber-50/70 dark:border-amber-500/60'
              : 'border-white bg-white/60 dark:border-white/[0.05] dark:border-t-white/[0.15]'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-amber-100 p-2.5 dark:bg-amber-500/20">
              <Clock className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                Due Soon (Next 10 Days)
              </p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{summary.warning}</h3>
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStatusTab('HEALTHY'); setPage(1); }}
          className={`text-left relative overflow-hidden rounded-2xl border p-5 shadow-[0_8px_30px_rgb(0,0,0,0.08)] backdrop-blur-2xl transition-all hover:shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:bg-[#12121a]/60 ${
            statusTab === 'HEALTHY'
              ? 'border-emerald-400 bg-emerald-50/70 dark:border-emerald-500/60'
              : 'border-white bg-white/60 dark:border-white/[0.05] dark:border-t-white/[0.15]'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-emerald-100 p-2.5 dark:bg-emerald-500/20">
              <CheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                Healthy Stock
              </p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{summary.healthy}</h3>
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStatusTab('DORMANT'); setPage(1); }}
          className={`text-left relative overflow-hidden rounded-2xl border p-5 shadow-[0_8px_30px_rgb(0,0,0,0.08)] backdrop-blur-2xl transition-all hover:shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:bg-[#12121a]/60 ${
            statusTab === 'DORMANT'
              ? 'border-slate-400 bg-slate-50/70 dark:border-slate-500/60'
              : 'border-white bg-white/60 dark:border-white/[0.05] dark:border-t-white/[0.15]'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-slate-100 p-2.5 dark:bg-slate-700/40">
              <Archive className="h-5 w-5 text-slate-600 dark:text-slate-300" />
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                Win-Back / Inactive (30d+ Overdue)
              </p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{summary.dormant}</h3>
            </div>
          </div>
        </button>
      </div>

      {/* Filter Pills + Metadata Strip */}
      <div className="flex flex-col gap-3 rounded-2xl border border-gray-200/70 bg-white/70 p-3.5 backdrop-blur-xl dark:border-white/[0.06] dark:bg-[#12121a]/60 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setStatusTab(tab.id);
                setPage(1);
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                statusTab === tab.id
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-800'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={repeatOnly}
              onChange={(e) => {
                setRepeatOnly(e.target.checked);
                setPage(1);
              }}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            Repeat buyers only ({summary.repeatCustomers})
          </label>
          {summary.remindersDue > 0 && (
            <span className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
              <Bell className="h-3.5 w-3.5" /> {summary.remindersDue} reminder(s) due today
            </span>
          )}
        </div>
      </div>

      <DataTable
        totalItems={totalItems}
        page={safePage}
        limit={limit}
        onLimitChange={(l) => {
          setLimit(l);
          setPage(1);
        }}
        columns={columns}
        data={paginatedData}
        searchValue={search}
        searchPlaceholder="Search customer, route, or product..."
        onSearch={(q) => {
          setSearch(q);
          setPage(1);
        }}
        totalPages={totalPages}
        onPageChange={(p) => setPage(p)}
        isLoading={isLoading}
      />

      {/* Follow-up & Reminder Modal */}
      {selectedCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl dark:border-gray-800 dark:bg-[#14141f]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  Log Follow-Up &amp; Reminder
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {selectedCustomer.name} &bull; Last order {selectedCustomer.lastOrderQty} kg on{' '}
                  {formatDate(selectedCustomer.lastOrderDate)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomer(null)}
                className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveFollowup} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Contact Channel
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {(['CALL', 'WHATSAPP', 'VISIT', 'OTHER'] as const).map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      onClick={() => setFollowupType(channel)}
                      className={`rounded-xl py-2 text-xs font-semibold transition-all ${
                        followupType === channel
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'
                      }`}
                    >
                      {channel}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Notes
                </label>
                <textarea
                  rows={3}
                  value={followupNotes}
                  onChange={(e) => setFollowupNotes(e.target.value)}
                  placeholder="e.g., Shop still has 20 kg remaining, asked to call back next Monday..."
                  className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Next Reminder Date
                </label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {[3, 7, 14, 30].map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setFollowupNextDate(addDaysISO(days))}
                      className="rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-blue-900/30"
                    >
                      +{days} days
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setFollowupNextDate('')}
                    className="rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400"
                  >
                    No reminder
                  </button>
                </div>
                <input
                  type="date"
                  value={followupNextDate}
                  onChange={(e) => setFollowupNextDate(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-2">
                {selectedCustomer.nextFollowupDate ? (
                  <button
                    type="button"
                    onClick={() => {
                      handleClearReminder(selectedCustomer);
                      setSelectedCustomer(null);
                    }}
                    className="text-xs font-medium text-red-600 hover:underline dark:text-red-400"
                  >
                    Clear existing reminder
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCustomer(null)}
                    className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingFollowup}
                    className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {isSavingFollowup ? 'Saving...' : 'Save Reminder'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Order History Breakdown Modal */}
      {historyCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl dark:border-gray-800 dark:bg-[#14141f]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  {historyCustomer.name} &mdash; Restock History
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  Usage: ~{historyCustomer.dailyConsumptionRate} kg/day &bull; Expected cycle:{' '}
                  {historyCustomer.avgCycleDays
                    ? `Every ~${Math.round(historyCustomer.avgCycleDays)} days`
                    : `~${historyCustomer.estimatedStockDays} days baseline`}{' '}
                  ({historyCustomer.confidence} confidence)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryCustomer(null)}
                className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 max-h-72 space-y-2 overflow-y-auto pr-1">
              {historyCustomer.recentVisits.map((visit, idx) => (
                <div
                  key={`${visit.date}-${idx}`}
                  className="flex items-center justify-between rounded-xl border border-gray-100 bg-gray-50/70 px-3.5 py-2.5 dark:border-gray-800 dark:bg-gray-900/60"
                >
                  <div>
                    <p className="text-xs font-semibold text-gray-900 dark:text-white">
                      {formatDate(visit.date)}
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                      {visit.productSummary}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-blue-600 dark:text-blue-400">
                      {visit.kg} kg
                    </p>
                    {visit.orderCount > 1 && (
                      <p className="text-[10px] text-gray-400">
                        {visit.orderCount} combined orders
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = historyCustomer;
                  setHistoryCustomer(null);
                  openFollowupModal(target, 'CALL');
                }}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Schedule Reminder
              </button>
              <button
                type="button"
                onClick={() => setHistoryCustomer(null)}
                className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function StockAlertsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading stock alerts...</div>}>
      <StockAlertsContent />
    </Suspense>
  );
}
