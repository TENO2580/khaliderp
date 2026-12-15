'use client';

import React, { useMemo, useState } from 'react';
import useSWR from 'swr';
import api from '@/lib/api';
import { formatCurrency, formatDate } from '@/lib/utils';
import {
  MapPin,
  IndianRupee,
  ArrowLeft,
  ChevronRight,
  Store,
  Search,
  Plus,
  Route as RouteIcon,
  Phone,
  MessageCircle,
  Edit3,
  Trash2,
  ArrowUp,
  ArrowDown,
  Copy,
  X,
  AlertTriangle,
  Clock,
  Navigation,
  MapPinned,
  CheckCircle2,
} from 'lucide-react';
import StatusBadge from '@/components/shared/StatusBadge';
import { toast } from 'sonner';
import {
  AreaLocationView,
  buildDriverTripSheet,
  FieldRouteView,
  findByDestination,
  formatLocationLabel,
  normalizeLocationKey,
  RouteShopItem,
} from '@/lib/field-routes';

const fetcher = (url: string) => api.get(url).then((res) => res.data.data);

interface RoutesApiResponse {
  routes: FieldRouteView[];
  areas: AreaLocationView[];
  unassignedCustomers: RouteShopItem[];
  summary: {
    definedRouteCount: number;
    areaCount: number;
    mappedShopCount: number;
    unassignedShopCount: number;
  };
}

type ActiveTab = 'ROUTES' | 'AREAS' | 'UNASSIGNED';

export default function RoutesWorkspace({ compact = false }: { compact?: boolean }) {
  const { data, isLoading, mutate } = useSWR<RoutesApiResponse>('/routes', fetcher);

  const routes = data?.routes || [];
  const areas = data?.areas || [];
  const unassignedCustomers = data?.unassignedCustomers || [];

  const [userSelectedTab, setUserSelectedTab] = useState<ActiveTab | null>(null);
  const activeTab: ActiveTab =
    userSelectedTab ?? (routes.length > 0 ? 'ROUTES' : 'AREAS');

  const [destinationQuery, setDestinationQuery] = useState('');
  const [listSearch, setListSearch] = useState('');

  // Detail drilldown state
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [selectedAreaKey, setSelectedAreaKey] = useState<string | null>(null);
  const [selectedStopKey, setSelectedStopKey] = useState<string>('ALL');
  const [detailSearch, setDetailSearch] = useState('');

  // Route Builder Modal state
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [routeName, setRouteName] = useState('');
  const [routeNotes, setRouteNotes] = useState('');
  const [routeStops, setRouteStops] = useState<string[]>([]);
  const [customStopInput, setCustomStopInput] = useState('');
  const [stopPickerSearch, setStopPickerSearch] = useState('');
  const [isSavingRoute, setIsSavingRoute] = useState(false);

  // Assign Customer Location Modal
  const [assigningShop, setAssigningShop] = useState<RouteShopItem | null>(null);
  const [assignLocationInput, setAssignLocationInput] = useState('');
  const [isAssigning, setIsAssigning] = useState(false);

  const activeRoute = useMemo(
    () => (selectedRouteId ? routes.find((r) => r.id === selectedRouteId) || null : null),
    [routes, selectedRouteId]
  );

  const activeArea = useMemo(
    () => (selectedAreaKey ? areas.find((a) => a.key === selectedAreaKey) || null : null),
    [areas, selectedAreaKey]
  );

  const destinationMatch = useMemo(
    () => findByDestination(destinationQuery, routes, areas),
    [destinationQuery, routes, areas]
  );

  const previewAutoMatchCount = useMemo(() => {
    const keys = new Set(routeStops.map((s) => normalizeLocationKey(s)).filter(Boolean));
    const uniqueShops = new Set<string>();
    for (const a of areas) {
      if (keys.has(a.key)) {
        for (const s of a.shops) uniqueShops.add(s.id);
      }
    }
    return uniqueShops.size;
  }, [routeStops, areas]);

  const openCreateModal = (prefillStops: string[] = [], suggestedName = '') => {
    setEditingRouteId(null);
    setRouteName(suggestedName);
    setRouteNotes('');
    setRouteStops(prefillStops);
    setCustomStopInput('');
    setStopPickerSearch('');
    setIsBuilderOpen(true);
  };

  const openEditModal = (route: FieldRouteView) => {
    setEditingRouteId(route.id);
    setRouteName(route.name);
    setRouteNotes(route.notes || '');
    setRouteStops([...route.stops]);
    setCustomStopInput('');
    setStopPickerSearch('');
    setIsBuilderOpen(true);
  };

  const addStop = (rawStop: string) => {
    const label = formatLocationLabel(rawStop);
    const key = normalizeLocationKey(rawStop);
    if (!key || label === 'Unassigned') return;
    if (routeStops.some((s) => normalizeLocationKey(s) === key)) {
      toast.info(`${label} is already in this route`);
      return;
    }
    setRouteStops((prev) => [...prev, label]);
    setCustomStopInput('');
  };

  const removeStop = (idx: number) => {
    setRouteStops((prev) => prev.filter((_, i) => i !== idx));
  };

  const moveStop = (idx: number, direction: -1 | 1) => {
    setRouteStops((prev) => {
      const next = [...prev];
      const target = idx + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleSaveRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!routeName.trim()) {
      toast.error('Please enter a route name');
      return;
    }
    if (routeStops.length === 0) {
      toast.error('Add at least one location stop');
      return;
    }

    setIsSavingRoute(true);
    try {
      if (editingRouteId) {
        await api.put('/routes', {
          id: editingRouteId,
          name: routeName.trim(),
          stops: routeStops,
          notes: routeNotes.trim(),
        });
        toast.success('Delivery route updated');
      } else {
        const res = await api.post('/routes', {
          name: routeName.trim(),
          stops: routeStops,
          notes: routeNotes.trim(),
        });
        toast.success('Delivery route created! Matching shops loaded automatically.');
        if (res.data?.data?.id) {
          setUserSelectedTab('ROUTES');
        }
      }
      setIsBuilderOpen(false);
      await mutate();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to save route');
    } finally {
      setIsSavingRoute(false);
    }
  };

  const handleDeleteRoute = async (route: FieldRouteView) => {
    if (!window.confirm(`Delete route "${route.name}"? Customer records will NOT be deleted.`)) {
      return;
    }
    try {
      await api.delete(`/routes?id=${encodeURIComponent(route.id)}`);
      toast.success(`Deleted route "${route.name}"`);
      if (selectedRouteId === route.id) setSelectedRouteId(null);
      await mutate();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to delete route');
    }
  };

  const handleAssignLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningShop || !assignLocationInput.trim()) return;
    setIsAssigning(true);
    try {
      await api.patch('/routes', {
        customerId: assigningShop.id,
        location: assignLocationInput.trim(),
      });
      toast.success(`Updated location for ${assigningShop.name}`);
      setAssigningShop(null);
      setAssignLocationInput('');
      await mutate();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to assign location');
    } finally {
      setIsAssigning(false);
    }
  };

  const handleCopyTripSheet = async (title: string, stops: string[], shops: RouteShopItem[]) => {
    const text = buildDriverTripSheet({ title, stops, shops });
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied driver trip sheet to clipboard!');
    } catch {
      toast.error('Unable to copy trip sheet');
    }
  };

  const renderShopCard = (shop: RouteShopItem, showStopTag = false) => {
    const isLow = shop.stockStatus === 'CRITICAL' || shop.stockStatus === 'WARNING';
    const waText =
      shop.whatsappMessage ||
      `Hello ${shop.name}, we have a delivery trip covering ${shop.locationLabel}. Let us know if you need any candle stock today.`;

    return (
      <div
        key={`${shop.id}-${shop.matchedStop || ''}`}
        className="flex flex-col justify-between gap-3 rounded-2xl border border-gray-200/80 bg-white/80 p-4 shadow-xs transition-all hover:border-blue-300 dark:border-white/[0.08] dark:bg-gray-900/70"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="font-bold text-gray-900 dark:text-white uppercase">{shop.name}</h4>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {shop.customerId} &bull; {shop.type}
                {shop.ownerName ? ` • ${shop.ownerName}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {showStopTag && shop.matchedStop && (
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                  <MapPin className="h-3 w-3" />
                  {shop.stopOrder !== undefined && shop.stopOrder >= 0 ? `#${shop.stopOrder + 1} ` : ''}
                  {shop.matchedStop}
                </span>
              )}
              <StatusBadge status={shop.status} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <span className="text-gray-600 dark:text-gray-300">
              Location: <strong>{shop.locationLabel}</strong>
            </span>
            <span className={shop.outstanding > 0 ? 'font-bold text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}>
              Bal: {formatCurrency(shop.outstanding)}
            </span>
            <span className="text-gray-500">
              Last: {shop.lastPurchaseDate ? formatDate(shop.lastPurchaseDate) : 'Never'}
            </span>
          </div>

          {shop.stockStatus && (
            <div className="pt-0.5">
              {shop.stockStatus === 'CRITICAL' ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-500/20 dark:text-red-300">
                  <AlertTriangle className="h-3 w-3" />
                  Stock Due ({shop.recommendedOrderKg ? `Suggest ~${shop.recommendedOrderKg} kg` : 'Check order'})
                </span>
              ) : shop.stockStatus === 'WARNING' ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  <Clock className="h-3 w-3" />
                  Low in {shop.daysUntilRunOut}d ({shop.recommendedOrderKg ? `Suggest ~${shop.recommendedOrderKg} kg` : ''})
                </span>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2.5 dark:border-gray-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {shop.callNumber && (
              <a
                href={`tel:${shop.callNumber}`}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
              >
                <Phone className="h-3.5 w-3.5" /> Call
              </a>
            )}
            {shop.whatsappNumber && (
              <a
                href={`https://wa.me/${shop.whatsappNumber}?text=${encodeURIComponent(waText)}`}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white transition-colors ${
                  isLow ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-emerald-500 hover:bg-emerald-600'
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setAssigningShop(shop);
              setAssignLocationInput(shop.locationLabel === 'Unassigned' ? '' : shop.locationLabel);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <MapPinned className="h-3 w-3" /> Set Location
          </button>
        </div>
      </div>
    );
  };

  // ==================== 1. ROUTE DETAIL VIEW ====================
  if (activeRoute) {
    const filteredShops = activeRoute.shops.filter((s) => {
      if (selectedStopKey !== 'ALL' && normalizeLocationKey(s.matchedStop) !== selectedStopKey) {
        return false;
      }
      if (detailSearch.trim()) {
        const q = detailSearch.trim().toLowerCase();
        return (
          s.name.toLowerCase().includes(q) ||
          s.locationLabel.toLowerCase().includes(q) ||
          (s.phone || '').includes(q)
        );
      }
      return true;
    });

    return (
      <div className={compact ? 'space-y-4 pb-20' : 'p-4 md:p-6 lg:p-8 max-w-7xl mx-auto space-y-6'}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedRouteId(null);
                setSelectedStopKey('ALL');
                setDetailSearch('');
              }}
              className="rounded-xl p-2 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              <ArrowLeft className="h-5 w-5 text-gray-600 dark:text-gray-400" />
            </button>
            <div>
              <h1 className="text-xl md:text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <RouteIcon className="h-5 w-5 text-blue-600" />
                {activeRoute.name}
              </h1>
              <p className="text-xs md:text-sm text-gray-500 mt-0.5">
                {activeRoute.stops.join(' → ')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyTripSheet(activeRoute.name, activeRoute.stops, filteredShops)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Copy className="h-3.5 w-3.5" /> Copy Driver Trip Sheet
            </button>
            <button
              type="button"
              onClick={() => openEditModal(activeRoute)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
            >
              <Edit3 className="h-3.5 w-3.5" /> Edit Stops
            </button>
          </div>
        </div>

        {/* Route Summary Strip */}
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <p className="text-xs text-gray-500">Total Shops on Route</p>
            <p className="text-xl font-bold text-gray-900 dark:text-white mt-0.5">{activeRoute.shopCount}</p>
          </div>
          <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <p className="text-xs text-gray-500">Collectable Balance</p>
            <p className="text-xl font-bold text-red-600 dark:text-red-400 mt-0.5">
              {formatCurrency(activeRoute.totalOutstanding)}
            </p>
          </div>
          <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <p className="text-xs text-gray-500">Low Stock Shops</p>
            <p className="text-xl font-bold text-amber-600 dark:text-amber-400 mt-0.5">
              {activeRoute.lowStockCount}
            </p>
          </div>
        </div>

        {/* Stop Sequence Selector */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-gray-900">
          <button
            type="button"
            onClick={() => setSelectedStopKey('ALL')}
            className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
              selectedStopKey === 'ALL'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'
            }`}
          >
            All Stops ({activeRoute.shopCount})
          </button>
          {activeRoute.stopSummaries.map((stop) => (
            <button
              key={stop.stopKey}
              type="button"
              onClick={() => setSelectedStopKey(stop.stopKey)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                selectedStopKey === stop.stopKey
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'
              }`}
            >
              {stop.order}. {stop.stopName} ({stop.shopCount})
            </button>
          ))}
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Search shop or phone..."
              value={detailSearch}
              onChange={(e) => setDetailSearch(e.target.value)}
              className="w-full rounded-xl border border-gray-200 bg-gray-50 py-1.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-950 dark:text-white"
            />
          </div>
        </div>

        {filteredShops.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center text-sm text-gray-500 dark:border-gray-800 dark:bg-gray-900">
            No shops assigned to this stop yet. Assign customers to this area in Customer Management or Set Location.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredShops.map((shop) => renderShopCard(shop, true))}
          </div>
        )}
      </div>
    );
  }

  // ==================== 2. AREA DETAIL VIEW ====================
  if (activeArea) {
    const filteredShops = activeArea.shops.filter((s) => {
      if (!detailSearch.trim()) return true;
      const q = detailSearch.trim().toLowerCase();
      return s.name.toLowerCase().includes(q) || (s.phone || '').includes(q);
    });

    return (
      <div className={compact ? 'space-y-4 pb-20' : 'p-4 md:p-6 lg:p-8 max-w-7xl mx-auto space-y-6'}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedAreaKey(null);
                setDetailSearch('');
              }}
              className="rounded-xl p-2 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              <ArrowLeft className="h-5 w-5 text-gray-600 dark:text-gray-400" />
            </button>
            <div>
              <h1 className="text-xl md:text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <MapPin className="h-5 w-5 text-blue-600" />
                Location: {activeArea.label}
              </h1>
              <p className="text-xs md:text-sm text-gray-500 mt-0.5">
                {activeArea.routeNames.length > 0
                  ? `Covered by route(s): ${activeArea.routeNames.join(', ')}`
                  : 'Not assigned to a multi-stop corridor route yet'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyTripSheet(`Area: ${activeArea.label}`, [activeArea.label], filteredShops)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Copy className="h-3.5 w-3.5" /> Copy Shop List
            </button>
            <button
              type="button"
              onClick={() => openCreateModal([activeArea.label], `${activeArea.label} Line`)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" /> Build Route via {activeArea.label}
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-gray-600 dark:text-gray-300">
            {filteredShops.length} shop(s) &bull; Total Balance: <strong className="text-red-600 dark:text-red-400">{formatCurrency(activeArea.totalOutstanding)}</strong>
          </span>
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Search shop..."
              value={detailSearch}
              onChange={(e) => setDetailSearch(e.target.value)}
              className="w-full rounded-xl border border-gray-200 bg-white py-1.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredShops.map((shop) => renderShopCard(shop, false))}
        </div>
      </div>
    );
  }

  // ==================== 3. MAIN FIELD ROUTES DASHBOARD ====================
  const visibleAreas = areas.filter((a) =>
    !listSearch.trim()
      ? true
      : a.label.toLowerCase().includes(listSearch.trim().toLowerCase()) ||
        a.shops.some((s) => s.name.toLowerCase().includes(listSearch.trim().toLowerCase()))
  );

  const visibleRoutes = routes.filter((r) =>
    !listSearch.trim()
      ? true
      : r.name.toLowerCase().includes(listSearch.trim().toLowerCase()) ||
        r.stops.some((s) => s.toLowerCase().includes(listSearch.trim().toLowerCase())) ||
        r.shops.some((sh) => sh.name.toLowerCase().includes(listSearch.trim().toLowerCase()))
  );

  return (
    <div className={compact ? 'space-y-5 pb-20' : 'p-4 md:p-6 lg:p-8 max-w-7xl mx-auto space-y-6'}>
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <MapPin className="w-6 h-6 text-blue-500" />
            Field Routes &amp; Area Directory
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Browse shops by location, search a delivery destination, or build multi-stop routes (e.g. Areekode &rarr; Mukkam &rarr; Omassery &rarr; Thiruvambady)
          </p>
        </div>

        <button
          type="button"
          onClick={() => openCreateModal()}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors"
        >
          <Plus className="h-4 w-4" /> Create Delivery Route
        </button>
      </div>

      {/* Trip / Order Destination Finder */}
      <div className="rounded-2xl border border-blue-200/70 bg-gradient-to-br from-blue-50/80 to-indigo-50/40 p-4 md:p-5 dark:border-blue-500/20 dark:from-blue-950/30 dark:to-[#12121a]">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
              <Navigation className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              Order Destination Finder (Find Routes &amp; Shops Along the Way)
            </h2>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">
              Enter or pick a delivery location (e.g. <strong>Thiruvambady</strong>) to see which routes go there and every shop on the way
            </p>
          </div>
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              list="khalid-areas-datalist"
              placeholder="Where are you delivering? (e.g. Thiruvambady)"
              value={destinationQuery}
              onChange={(e) => setDestinationQuery(e.target.value)}
              className="w-full rounded-xl border border-blue-200 bg-white py-2 pl-9 pr-8 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
            />
            {destinationQuery && (
              <button
                type="button"
                onClick={() => setDestinationQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <datalist id="khalid-areas-datalist">
              {areas.map((a) => (
                <option key={a.key} value={a.label} />
              ))}
            </datalist>
          </div>
        </div>

        {/* Quick Destination Chips */}
        {!destinationQuery && areas.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-gray-500 mr-1">Popular Areas:</span>
            {areas.slice(0, 8).map((a) => (
              <button
                key={a.key}
                type="button"
                onClick={() => setDestinationQuery(a.label)}
                className="rounded-lg bg-white/90 px-2.5 py-1 text-xs font-medium text-gray-700 shadow-2xs hover:bg-blue-600 hover:text-white dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-blue-600 transition-colors"
              >
                {a.label} ({a.shopCount})
              </button>
            ))}
          </div>
        )}

        {/* Destination Results */}
        {destinationQuery && (
          <div className="mt-4 space-y-4 border-t border-blue-200/60 pt-4 dark:border-blue-800/40">
            {destinationMatch.matchingRoutes.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                  Matching Corridor Routes ({destinationMatch.matchingRoutes.length})
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  {destinationMatch.matchingRoutes.map((route) => (
                    <div
                      key={route.id}
                      onClick={() => {
                        setSelectedRouteId(route.id);
                        setSelectedStopKey('ALL');
                      }}
                      className="cursor-pointer rounded-xl border border-blue-200 bg-white p-3.5 hover:border-blue-500 dark:border-blue-800/60 dark:bg-gray-900"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-gray-900 dark:text-white">{route.name}</span>
                        <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                          {route.shopCount} shops &rarr;
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-gray-500">{route.stops.join(' → ')}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2 rounded-xl border border-dashed border-blue-300 bg-white/70 p-3 dark:border-blue-800 dark:bg-gray-900/50 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  No multi-stop corridor route saved yet for <strong>{destinationMatch.query}</strong>. Want to set up stops leading here (e.g. Areekode &rarr; Mukkam &rarr; Omassery &rarr; {formatLocationLabel(destinationMatch.query)})?
                </p>
                <button
                  type="button"
                  onClick={() =>
                    openCreateModal(
                      [formatLocationLabel(destinationMatch.query)],
                      `${formatLocationLabel(destinationMatch.query)} Line`
                    )
                  }
                  className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  + Create Route to {formatLocationLabel(destinationMatch.query)}
                </button>
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-300">
                  {destinationMatch.corridorShops.length > 0
                    ? `All Shops Along Matching Route(s) (${destinationMatch.corridorShops.length})`
                    : `Shops in "${destinationMatch.query}" (${destinationMatch.directShops.length})`}
                </p>
                {(destinationMatch.corridorShops.length > 0 || destinationMatch.directShops.length > 0) && (
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyTripSheet(
                        `Destination: ${destinationMatch.query}`,
                        destinationMatch.matchingRoutes[0]?.stops || [destinationMatch.query],
                        destinationMatch.corridorShops.length > 0
                          ? destinationMatch.corridorShops
                          : destinationMatch.directShops
                      )
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy Trip List
                  </button>
                )}
              </div>

              {destinationMatch.corridorShops.length === 0 && destinationMatch.directShops.length === 0 ? (
                <p className="text-xs text-gray-500">No customers matched this destination yet.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {(destinationMatch.corridorShops.length > 0
                    ? destinationMatch.corridorShops
                    : destinationMatch.directShops
                  ).map((shop) => renderShopCard(shop, true))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setUserSelectedTab('ROUTES')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition-all ${
              activeTab === 'ROUTES'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50 dark:bg-gray-900 dark:border-gray-800 dark:text-gray-300'
            }`}
          >
            Delivery Routes ({routes.length})
          </button>
          <button
            type="button"
            onClick={() => setUserSelectedTab('AREAS')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition-all ${
              activeTab === 'AREAS'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50 dark:bg-gray-900 dark:border-gray-800 dark:text-gray-300'
            }`}
          >
            All Locations / Areas ({areas.length})
          </button>
          {unassignedCustomers.length > 0 && (
            <button
              type="button"
              onClick={() => setUserSelectedTab('UNASSIGNED')}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition-all ${
                activeTab === 'UNASSIGNED'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 dark:bg-amber-500/15 dark:border-amber-500/30 dark:text-amber-300'
              }`}
            >
              Unassigned Shops ({unassignedCustomers.length})
            </button>
          )}
        </div>

        {activeTab !== 'UNASSIGNED' && (
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder={activeTab === 'ROUTES' ? 'Filter routes or shops...' : 'Filter location or shop...'}
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              className="w-full rounded-xl border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </div>
        )}
      </div>

      {/* Main Content */}
      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : activeTab === 'ROUTES' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {visibleRoutes.length === 0 && (
            <div className="col-span-full py-12 px-6 text-center bg-white dark:bg-gray-900 rounded-2xl border border-dashed border-gray-200 dark:border-gray-800">
              <RouteIcon className="w-12 h-12 mx-auto mb-3 text-blue-400" />
              <p className="text-lg font-semibold text-gray-900 dark:text-white">
                {routes.length === 0 ? 'Create Your First Corridor Route' : 'No Matching Routes'}
              </p>
              <p className="text-sm text-gray-500 mt-1 max-w-md mx-auto">
                Add locations along a delivery line (for example: <strong>Areekode &rarr; Mukkam &rarr; Omassery &rarr; Thiruvambady</strong>) and all shops in those areas will automatically appear in order.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openCreateModal()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <Plus className="h-4 w-4" /> Create Delivery Route
                </button>
                <button
                  type="button"
                  onClick={() => setUserSelectedTab('AREAS')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200"
                >
                  Browse {areas.length} Areas First
                </button>
              </div>
            </div>
          )}

          {visibleRoutes.map((route) => (
            <div
              key={route.id}
              onClick={() => {
                setSelectedRouteId(route.id);
                setSelectedStopKey('ALL');
                setDetailSearch('');
              }}
              className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 p-5 shadow-sm hover:shadow-md hover:border-blue-500 transition-all cursor-pointer flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2.5 bg-blue-50 dark:bg-blue-900/25 text-blue-600 dark:text-blue-400 rounded-xl">
                      <RouteIcon className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white line-clamp-1">
                        {route.name}
                      </h3>
                      <p className="text-xs text-gray-500">{route.stops.length} stops</p>
                    </div>
                  </div>
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => openEditModal(route)}
                      className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-blue-600 dark:hover:bg-gray-800"
                      title="Edit route"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRoute(route)}
                      className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"
                      title="Delete route"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Ordered Stop Flow Chips */}
                <div className="mt-3 flex flex-wrap items-center gap-1 text-xs">
                  {route.stops.map((stop, idx) => (
                    <React.Fragment key={stop}>
                      <span className="rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">
                        {idx + 1}. {stop}
                      </span>
                      {idx < route.stops.length - 1 && (
                        <span className="text-gray-400">&rarr;</span>
                      )}
                    </React.Fragment>
                  ))}
                </div>

                {route.notes && (
                  <p className="mt-2 text-xs text-gray-500 line-clamp-1">{route.notes}</p>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
                <div>
                  <span className="text-[11px] text-gray-500 block">Shops</span>
                  <span className="font-bold text-gray-900 dark:text-white">{route.shopCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-gray-500 block">Balance</span>
                  <span className="font-bold text-red-600 dark:text-red-400">
                    {formatCurrency(route.totalOutstanding)}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-gray-500 block">Low Stock</span>
                  <span className="font-bold text-amber-600 dark:text-amber-400">
                    {route.lowStockCount}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : activeTab === 'AREAS' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {visibleAreas.map((area) => (
            <div
              key={area.key}
              onClick={() => {
                setSelectedAreaKey(area.key);
                setDetailSearch('');
              }}
              className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 p-5 shadow-sm hover:shadow-md hover:border-blue-500 transition-all cursor-pointer group flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex justify-between items-start">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2.5 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 rounded-xl">
                      <MapPin className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white line-clamp-1">
                        {area.label}
                      </h3>
                      <p className="text-xs text-gray-500">
                        {area.activeShopCount} active &bull; {area.shopCount} total shops
                      </p>
                    </div>
                  </div>
                  <div className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-50 dark:bg-gray-800 group-hover:bg-blue-50 group-hover:text-blue-600 transition-colors">
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </div>

                {area.routeNames.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {area.routeNames.map((rn) => (
                      <span
                        key={rn}
                        className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-900/30 dark:text-blue-300"
                      >
                        Route: {rn}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
                <div>
                  <div className="text-[11px] text-gray-500 flex items-center gap-1">
                    <Store className="w-3 h-3" /> Shops
                  </div>
                  <div className="font-bold text-gray-900 dark:text-white">{area.shopCount}</div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 flex items-center gap-1">
                    <IndianRupee className="w-3 h-3" /> Balance
                  </div>
                  <div className="font-bold text-red-600 dark:text-red-400">
                    {formatCurrency(area.totalOutstanding)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500">Stock Due</div>
                  <div className="font-bold text-amber-600 dark:text-amber-400">
                    {area.lowStockCount}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-gray-500">
            These customers do not have a town/location assigned yet. Set their location so they appear automatically in areas and delivery routes.
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {unassignedCustomers.map((shop) => renderShopCard(shop, false))}
          </div>
        </div>
      )}

      {/* Create / Edit Corridor Route Modal */}
      {isBuilderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-800 dark:bg-[#14141f]">
            <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 dark:border-gray-800">
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  {editingRouteId ? 'Edit Delivery Route' : 'Create Delivery Route'}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Add location stops in travel order &mdash; shops in those areas automatically load into the route
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBuilderOpen(false)}
                className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveRoute} className="flex-1 overflow-y-auto p-6 space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Route Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={routeName}
                    onChange={(e) => setRouteName(e.target.value)}
                    placeholder="e.g., Thiruvambady Line"
                    className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Route Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={routeNotes}
                    onChange={(e) => setRouteNotes(e.target.value)}
                    placeholder="e.g., Tuesday van route"
                    className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Selected Ordered Stops */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                    Ordered Stops ({routeStops.length})
                  </label>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Auto-matches {previewAutoMatchCount} shop(s)
                  </span>
                </div>

                {routeStops.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-gray-300 p-4 text-center text-xs text-gray-500 dark:border-gray-700">
                    Click locations below or type a town name to build your route sequence (e.g. Areekode &rarr; Mukkam &rarr; Omassery &rarr; Thiruvambady)
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {routeStops.map((stop, idx) => {
                      const areaInfo = areas.find((a) => a.key === normalizeLocationKey(stop));
                      return (
                        <div
                          key={stop}
                          className="flex items-center justify-between rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 dark:border-gray-800 dark:bg-gray-900"
                        >
                          <div className="flex items-center gap-2">
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
                              {idx + 1}
                            </span>
                            <span className="text-sm font-semibold text-gray-900 dark:text-white">
                              {stop}
                            </span>
                            <span className="text-xs text-gray-500">
                              ({areaInfo ? `${areaInfo.shopCount} shops` : '0 shops'})
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveStop(idx, -1)}
                              className="rounded p-1 text-gray-500 hover:bg-gray-200 disabled:opacity-30 dark:hover:bg-gray-800"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === routeStops.length - 1}
                              onClick={() => moveStop(idx, 1)}
                              className="rounded p-1 text-gray-500 hover:bg-gray-200 disabled:opacity-30 dark:hover:bg-gray-800"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeStop(idx)}
                              className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Add Existing or Custom Location Stop */}
              <div className="space-y-2.5">
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
                  Add Existing Location or New Place Name
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customStopInput}
                    onChange={(e) => setCustomStopInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addStop(customStopInput);
                      }
                    }}
                    placeholder="Type a custom place name (e.g. Koduvally) and click Add..."
                    className="flex-1 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => addStop(customStopInput)}
                    disabled={!customStopInput.trim()}
                    className="rounded-xl bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40 dark:bg-blue-600"
                  >
                    + Add Stop
                  </button>
                </div>

                <input
                  type="text"
                  value={stopPickerSearch}
                  onChange={(e) => setStopPickerSearch(e.target.value)}
                  placeholder="Quick search existing customer locations..."
                  className="w-full rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 focus:border-blue-500 focus:outline-none dark:border-gray-800 dark:bg-gray-950 dark:text-gray-300"
                />

                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-gray-100 bg-gray-50/70 p-2.5 dark:border-gray-800 dark:bg-gray-900/40">
                  {areas
                    .filter((a) =>
                      !stopPickerSearch.trim()
                        ? true
                        : a.label.toLowerCase().includes(stopPickerSearch.trim().toLowerCase())
                    )
                    .map((area) => {
                      const added = routeStops.some((s) => normalizeLocationKey(s) === area.key);
                      return (
                        <button
                          key={area.key}
                          type="button"
                          onClick={() => addStop(area.label)}
                          disabled={added}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                            added
                              ? 'bg-blue-100 text-blue-700 opacity-60 dark:bg-blue-900/40 dark:text-blue-300'
                              : 'bg-white text-gray-700 border border-gray-200 hover:border-blue-500 hover:text-blue-600 dark:bg-gray-800 dark:border-gray-700 dark:text-gray-200'
                          }`}
                        >
                          {added ? '✓ ' : '+ '}
                          {area.label} ({area.shopCount})
                        </button>
                      );
                    })}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-gray-100 pt-4 dark:border-gray-800">
                <button
                  type="button"
                  onClick={() => setIsBuilderOpen(false)}
                  className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingRoute}
                  className="rounded-xl bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {isSavingRoute ? 'Saving...' : editingRouteId ? 'Save Changes' : 'Save Delivery Route'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Shop Location Modal */}
      {assigningShop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl dark:border-gray-800 dark:bg-[#14141f]">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                Set Shop Location
              </h2>
              <button
                type="button"
                onClick={() => setAssigningShop(null)}
                className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Assign a town/area for <strong>{assigningShop.name}</strong> so it links automatically into Field Routes.
            </p>

            <form onSubmit={handleAssignLocation} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Location / Town *
                </label>
                <input
                  type="text"
                  required
                  list="assign-location-list"
                  value={assignLocationInput}
                  onChange={(e) => setAssignLocationInput(e.target.value)}
                  placeholder="e.g., Areekode, Mukkam, Omassery..."
                  className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                />
                <datalist id="assign-location-list">
                  {areas.map((a) => (
                    <option key={a.key} value={a.label} />
                  ))}
                </datalist>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssigningShop(null)}
                  className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 dark:border-gray-700 dark:text-gray-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAssigning}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {isAssigning ? 'Saving...' : 'Save Location'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
