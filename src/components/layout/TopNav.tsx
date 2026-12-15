'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Search, Bell, Command, Menu, CheckCircle2, RefreshCw } from 'lucide-react';
import { cn, getInitials } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import useSWR from 'swr';
import api from '@/lib/api';
import { NotificationCard, Notification } from '@/components/shared/NotificationCard';
import { useRouter } from 'next/navigation';

const fetcher = (url: string) => api.get(url).then((res) => res.data.data);
const STOCK_ALERT_SYNC_KEY = 'tripidio_last_stock_alert_sync_at';
const SYNC_COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours per browser session

interface TopNavProps {
  sidebarCollapsed: boolean;
  onSearchOpen: () => void;
  onMobileMenuClick?: () => void;
}

export default function TopNav({ sidebarCollapsed, onSearchOpen, onMobileMenuClick }: TopNavProps) {
  const { user } = useAuth();
  const router = useRouter();
  const [showNotifications, setShowNotifications] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const { data: notifRes, mutate } = useSWR(
    user ? '/notifications?limit=15' : null,
    fetcher,
    {
      revalidateOnFocus: false,
      dedupingInterval: 60000,
    }
  );

  const notifications: Notification[] = notifRes?.data || [];
  const unreadCount: number = notifRes?.pagination?.unreadCount || 0;

  // Automatically check customer run-out predictions once every 4 hours on login/page load
  useEffect(() => {
    if (!user || typeof window === 'undefined') return;
    const lastSync = Number(localStorage.getItem(STOCK_ALERT_SYNC_KEY) || '0');
    if (Date.now() - lastSync < SYNC_COOLDOWN_MS) return;

    localStorage.setItem(STOCK_ALERT_SYNC_KEY, String(Date.now()));
    api
      .post('/customers/predictions', { includeWarning: true, includeDigest: true })
      .then((res) => {
        const created = Number(res.data?.data?.createdCount || 0);
        if (created > 0 || res.data?.data?.digestCreated) {
          mutate();
        }
      })
      .catch(() => {
        // Non-blocking background sync
      });
  }, [user, mutate]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!showNotifications) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowNotifications(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showNotifications]);

  const handleMarkRead = async (id: string) => {
    mutate(
      {
        ...notifRes,
        data: notifications.map((n) => (n.id === id ? { ...n, isRead: true } : n)),
        pagination: {
          ...notifRes?.pagination,
          unreadCount: Math.max(0, unreadCount - 1),
        },
      },
      false
    );

    try {
      await api.patch(`/notifications/${id}`, { action: 'read' });
    } catch {
      mutate();
    }
  };

  const handleMarkAllRead = async () => {
    mutate(
      {
        ...notifRes,
        data: notifications.map((n) => ({ ...n, isRead: true })),
        pagination: { ...notifRes?.pagination, unreadCount: 0 },
      },
      false
    );

    try {
      await api.patch('/notifications', { action: 'markAllRead' });
    } catch {
      mutate();
    }
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      await api.post('/customers/predictions', { includeWarning: true, includeDigest: true });
      if (typeof window !== 'undefined') {
        localStorage.setItem(STOCK_ALERT_SYNC_KEY, String(Date.now()));
      }
      await mutate();
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <header
      className={cn(
        'fixed top-0 right-0 z-50 flex h-16 items-center justify-between border-b border-white bg-white/60 px-4 md:px-6 shadow-[0_8px_30px_rgb(0,0,0,0.04)] backdrop-blur-2xl transition-all duration-300 dark:border-white/[0.05] dark:bg-[#12121a]/60',
        'left-0',
        sidebarCollapsed ? 'lg:left-[72px]' : 'lg:left-[280px]'
      )}
    >
      {/* Left side: Mobile Menu + Search Bar */}
      <div className="flex items-center gap-3">
        <button
          onClick={onMobileMenuClick}
          className="lg:hidden rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
        >
          <Menu className="h-5 w-5" />
        </button>
        <button
          onClick={onSearchOpen}
          className="flex items-center gap-3 rounded-xl border border-white bg-white/60 px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-white/90 shadow-[0_4px_15px_rgb(0,0,0,0.02)] backdrop-blur-md dark:border-white/[0.08] dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
        >
          <Search className="h-4 w-4" />
          <span className="hidden md:inline">Search customers, invoices, batches...</span>
          <kbd className="hidden rounded bg-gray-200 px-1.5 py-0.5 text-xs font-medium text-gray-500 dark:bg-gray-800 md:inline">
            <Command className="inline h-3 w-3" />K
          </kbd>
        </button>
      </div>

      {/* Right side */}
      <div className="flex items-center gap-3">
        {user && (
          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setShowNotifications((prev) => !prev)}
              aria-label="Notifications"
              className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-white/80 bg-white/70 text-gray-600 shadow-xs hover:bg-white dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-gray-300 dark:hover:bg-white/[0.08] transition-colors"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white shadow-sm">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {showNotifications && (
              <div className="absolute right-0 mt-2 w-[360px] max-w-[92vw] overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-800 dark:bg-[#14141f]">
                <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3 dark:border-gray-800">
                  <div>
                    <h3 className="text-sm font-bold text-gray-900 dark:text-white">Notifications</h3>
                    <p className="text-[11px] text-gray-500">
                      {unreadCount} unread alert{unreadCount === 1 ? '' : 's'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleManualSync}
                      disabled={isSyncing}
                      title="Check customer stock alerts now"
                      className="inline-flex items-center gap-1 rounded-lg bg-gray-100 px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300"
                    >
                      <RefreshCw className={cn('h-3 w-3', isSyncing && 'animate-spin')} />
                      Check Stock
                    </button>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-300"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Read all
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-96 overflow-y-auto p-2 space-y-1">
                  {notifications.length === 0 ? (
                    <div className="py-10 text-center text-xs text-gray-500">
                      All caught up! No notifications yet.
                    </div>
                  ) : (
                    notifications.slice(0, 8).map((n) => (
                      <NotificationCard
                        key={n.id}
                        notification={n}
                        onRead={handleMarkRead}
                        onClose={() => setShowNotifications(false)}
                      />
                    ))
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-gray-100 bg-gray-50/80 px-4 py-2.5 dark:border-gray-800 dark:bg-gray-900/60">
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifications(false);
                      router.push('/dashboard/customers/followups');
                    }}
                    className="text-xs font-semibold text-amber-600 hover:underline dark:text-amber-400"
                  >
                    Stock Alerts &rarr;
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifications(false);
                      router.push('/dashboard/notifications');
                    }}
                    className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    View all notifications
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* User Avatar */}
        {user && (
          <div className="flex items-center gap-3">
            <div className="hidden text-right md:block">
              <p className="text-sm font-medium text-gray-900 dark:text-white">{user.name}</p>
              <p className="text-xs text-gray-500">{user.role.replace('_', ' ')}</p>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-blue-700 text-sm font-semibold text-white overflow-hidden shadow-sm">
              {user.avatar ? (
                <img loading="lazy" src={user.avatar} alt={user.name} className="h-full w-full object-cover" />
              ) : (
                getInitials(user.name)
              )}
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
