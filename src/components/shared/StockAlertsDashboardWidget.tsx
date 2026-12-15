'use client';

import React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import api from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { AlertTriangle, Bell, CalendarClock, ChevronRight, Clock, MessageCircle, Phone } from 'lucide-react';
import type { CustomerStockPrediction, PredictionSummary } from '@/lib/customer-predictions';

const fetcher = (url: string) => api.get(url).then((res) => res.data.data);

export default function StockAlertsDashboardWidget() {
  const { data, isLoading } = useSWR('/customers/predictions?includeMeta=true', fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 30000,
  });

  const predictions: CustomerStockPrediction[] = Array.isArray(data?.predictions)
    ? data.predictions
    : [];
  const summary: PredictionSummary | undefined = data?.summary;

  const urgentItems = predictions
    .filter((p) => (p.status === 'CRITICAL' || p.status === 'WARNING' || p.isReminderDue) && !p.isSnoozed)
    .slice(0, 5);

  if (isLoading && !data) {
    return (
      <div className="relative overflow-hidden rounded-2xl border border-white bg-white/60 p-5 shadow-[0_8px_30px_rgb(0,0,0,0.06)] backdrop-blur-2xl dark:border-white/[0.05] dark:bg-[#12121a]/60">
        <div className="h-5 w-52 animate-pulse rounded bg-gray-200 dark:bg-gray-800" />
        <div className="mt-3 h-16 animate-pulse rounded-xl bg-gray-100 dark:bg-gray-900" />
      </div>
    );
  }

  if (!summary || urgentItems.length === 0) {
    return null;
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-white bg-white/70 p-5 shadow-[0_8px_30px_rgb(0,0,0,0.06)] backdrop-blur-2xl dark:border-white/[0.06] dark:border-t-white/[0.15] dark:bg-[#12121a]/60">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-amber-100 p-2.5 dark:bg-amber-500/20">
            <Bell className="h-5 w-5 text-amber-600 dark:text-amber-400" />
          </div>
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white">
              Customer Restock &amp; Follow-Up Reminders
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {summary.critical} critical due &bull; {summary.warning} running low within 10 days &bull;{' '}
              {summary.remindersDue} scheduled reminder(s) due
            </p>
          </div>
        </div>

        <Link
          href="/dashboard/customers/followups"
          className="inline-flex items-center gap-1 self-start rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors sm:self-auto"
        >
          View All Stock Alerts <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="mt-4 grid gap-2.5 md:grid-cols-2 lg:grid-cols-5">
        {urgentItems.map((item) => {
          const isCritical = item.status === 'CRITICAL' || item.isReminderDue;
          return (
            <div
              key={item.id}
              className="flex flex-col justify-between rounded-xl border border-gray-200/80 bg-white/80 p-3 dark:border-white/[0.08] dark:bg-gray-900/60"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-xs font-bold uppercase text-gray-900 dark:text-white" title={item.name}>
                    {item.name}
                  </span>
                  <span
                    className={`shrink-0 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      isCritical
                        ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    }`}
                  >
                    {isCritical ? <AlertTriangle className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
                    {item.isReminderDue
                      ? 'Reminder'
                      : item.daysUntilRunOut < 0
                        ? `${Math.abs(item.daysUntilRunOut)}d overdue`
                        : item.daysUntilRunOut === 0
                          ? 'Due today'
                          : `${item.daysUntilRunOut}d left`}
                  </span>
                </div>
                <p className="mt-1 truncate text-[11px] text-gray-600 dark:text-gray-300">
                  Last: {item.lastOrderQty} kg ({formatDate(item.lastOrderDate)})
                </p>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  Est. out: {formatDate(item.estimatedRunOutDate)}
                </p>
              </div>

              <div className="mt-2.5 flex items-center gap-1.5">
                {item.callNumber && (
                  <a
                    href={`tel:${item.callNumber}`}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-500/20 dark:text-blue-300"
                  >
                    <Phone className="h-3 w-3" /> Call
                  </a>
                )}
                {item.whatsappNumber && (
                  <a
                    href={`https://wa.me/${item.whatsappNumber}?text=${encodeURIComponent(item.whatsappMessage)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/20 dark:text-emerald-300"
                  >
                    <MessageCircle className="h-3 w-3" /> WA
                  </a>
                )}
                {!item.callNumber && !item.whatsappNumber && (
                  <Link
                    href={`/dashboard/customers/followups?search=${encodeURIComponent(item.name)}`}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-gray-100 px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300"
                  >
                    <CalendarClock className="h-3 w-3" /> Follow Up
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
