import { normalizePhoneForCall, normalizePhoneForWhatsApp } from './customer-predictions';

export interface FieldRouteDefinition {
  id: string;
  name: string;
  stops: string[];
  notes?: string;
  updatedAt: string;
}

export interface RouteCustomerSource {
  id: string;
  customerId: string;
  name: string;
  ownerName?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  district?: string | null;
  route?: string | null;
  address?: string | null;
  state?: string | null;
  type: string;
  status: string;
  outstanding: number;
  lastPurchaseDate?: Date | string | null;
  nextFollowupDate?: Date | string | null;
}

export interface CustomerStockHint {
  status: 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT';
  daysUntilRunOut: number;
  recommendedOrderKg: number;
  whatsappMessage: string;
}

export interface RouteShopItem {
  id: string;
  customerId: string;
  name: string;
  ownerName: string | null;
  phone: string | null;
  whatsapp: string | null;
  callNumber: string | null;
  whatsappNumber: string | null;
  district: string | null;
  route: string | null;
  locationKey: string;
  locationLabel: string;
  matchedStop?: string;
  stopOrder?: number;
  type: string;
  status: string;
  outstanding: number;
  lastPurchaseDate: string | null;
  stockStatus: CustomerStockHint['status'] | null;
  daysUntilRunOut: number | null;
  recommendedOrderKg: number | null;
  whatsappMessage: string | null;
}

export interface RouteStopSummary {
  stopName: string;
  stopKey: string;
  order: number;
  shopCount: number;
  totalOutstanding: number;
  lowStockCount: number;
}

export interface FieldRouteView {
  id: string;
  name: string;
  stops: string[];
  notes: string;
  updatedAt: string;
  shopCount: number;
  totalOutstanding: number;
  lowStockCount: number;
  stopSummaries: RouteStopSummary[];
  shops: RouteShopItem[];
}

export interface AreaLocationView {
  key: string;
  label: string;
  shopCount: number;
  activeShopCount: number;
  totalOutstanding: number;
  lowStockCount: number;
  routeIds: string[];
  routeNames: string[];
  shops: RouteShopItem[];
}

export interface DestinationSearchResult {
  query: string;
  matchingRoutes: FieldRouteView[];
  matchingAreas: AreaLocationView[];
  directShops: RouteShopItem[];
  corridorShops: RouteShopItem[];
}

const LOCATION_ALIAS_MAP: Record<string, { key: string; label: string }> = {
  areekode: { key: 'areekode', label: 'Areekode' },
  areacode: { key: 'areekode', label: 'Areekode' },
  edavannapara: { key: 'edavannapara', label: 'Edavannapara' },
  edavannappara: { key: 'edavannapara', label: 'Edavannapara' },
  kodanchery: { key: 'kodanchery', label: 'Kodanchery' },
  kodanjery: { key: 'kodanchery', label: 'Kodanchery' },
  koodarangi: { key: 'koodarangi', label: 'Koodarangi' },
  kodaranji: { key: 'koodarangi', label: 'Koodarangi' },
  koodaranji: { key: 'koodarangi', label: 'Koodarangi' },
  mukkam: { key: 'mukkam', label: 'Mukkam' },
  mukkom: { key: 'mukkam', label: 'Mukkam' },
  omassery: { key: 'omassery', label: 'Omassery' },
  ommassery: { key: 'omassery', label: 'Omassery' },
  thiruvambady: { key: 'thiruvambady', label: 'Thiruvambady' },
  thiruvamady: { key: 'thiruvambady', label: 'Thiruvambady' },
  thamarassery: { key: 'thamarassery', label: 'Thamarassery' },
  'big bazar calicut': { key: 'big bazar calicut', label: 'Big Bazar, Calicut' },
  'mp road calicut': { key: 'mp road calicut', label: 'MP Road, Calicut' },
  'karulai aie kuttimala': { key: 'karulai aie kuttimala', label: 'Karulai' },
  'karulai(aie kuttimala': { key: 'karulai aie kuttimala', label: 'Karulai' },
  'vallakath karuvarakkundu': { key: 'vallakath karuvarakkundu', label: 'Vallakath, Karuvarakkundu' },
};

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (word === 'mp') return 'MP';
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function cleanRawLocation(raw: string): string {
  return raw
    .trim()
    .replace(/\s*,\s*/g, ' ')
    .replace(/\(/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeLocationKey(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return '';
  const cleaned = cleanRawLocation(raw).toLowerCase();
  if (!cleaned) return '';
  return LOCATION_ALIAS_MAP[cleaned]?.key ?? cleaned;
}

export function formatLocationLabel(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return 'Unassigned';
  const key = normalizeLocationKey(raw);
  if (!key) return 'Unassigned';
  if (LOCATION_ALIAS_MAP[key]?.label) {
    return LOCATION_ALIAS_MAP[key].label;
  }
  return toTitleCase(cleanRawLocation(raw));
}

function getCustomerLocationKeys(c: RouteCustomerSource): {
  primaryKey: string;
  primaryLabel: string;
  allKeys: Set<string>;
} {
  const allKeys = new Set<string>();
  const primaryRaw = c.district?.trim() || c.route?.trim() || '';
  const primaryKey = normalizeLocationKey(primaryRaw);
  const primaryLabel = formatLocationLabel(primaryRaw);

  for (const field of [c.district, c.route]) {
    if (!field || !field.trim()) continue;
    const fullKey = normalizeLocationKey(field);
    if (fullKey) allKeys.add(fullKey);
    // Support comma-separated locations (e.g. "Vallakath, Karuvarakkundu")
    for (const part of field.split(',')) {
      const partKey = normalizeLocationKey(part);
      if (partKey) allKeys.add(partKey);
    }
  }

  return { primaryKey, primaryLabel, allKeys };
}

function toShopItem(
  c: RouteCustomerSource,
  stockHints: Map<string, CustomerStockHint>,
  matchedStop?: string,
  stopOrder?: number
): RouteShopItem {
  const { primaryKey, primaryLabel } = getCustomerLocationKeys(c);
  const hint = stockHints.get(c.id) || null;
  const rawCall = c.phone || c.whatsapp;
  const rawWa = c.whatsapp || c.phone;

  return {
    id: c.id,
    customerId: c.customerId,
    name: c.name.trim(),
    ownerName: c.ownerName || null,
    phone: c.phone || null,
    whatsapp: c.whatsapp || null,
    callNumber: normalizePhoneForCall(rawCall),
    whatsappNumber: normalizePhoneForWhatsApp(rawWa),
    district: c.district?.trim() || null,
    route: c.route?.trim() || null,
    locationKey: primaryKey,
    locationLabel: primaryLabel,
    matchedStop,
    stopOrder,
    type: c.type,
    status: c.status,
    outstanding: Math.round((Number(c.outstanding || 0) + Number.EPSILON) * 100) / 100,
    lastPurchaseDate: c.lastPurchaseDate ? new Date(c.lastPurchaseDate).toISOString() : null,
    stockStatus: hint ? hint.status : null,
    daysUntilRunOut: hint ? hint.daysUntilRunOut : null,
    recommendedOrderKg: hint ? hint.recommendedOrderKg : null,
    whatsappMessage: hint ? hint.whatsappMessage : null,
  };
}

function isLowStockHint(hint: CustomerStockHint | undefined): boolean {
  return Boolean(hint && (hint.status === 'CRITICAL' || hint.status === 'WARNING'));
}

export function sanitizeRouteStops(stops: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of stops) {
    const label = formatLocationLabel(raw);
    const key = normalizeLocationKey(raw);
    if (!key || label === 'Unassigned' || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(label);
  }

  return cleaned;
}

export function buildFieldRoutesData(params: {
  routeDefinitions: FieldRouteDefinition[];
  customers: RouteCustomerSource[];
  stockHints?: Map<string, CustomerStockHint>;
}): {
  routes: FieldRouteView[];
  areas: AreaLocationView[];
  unassignedCustomers: RouteShopItem[];
} {
  const { routeDefinitions, customers, stockHints = new Map() } = params;
  const visibleCustomers = customers.filter((c) => c.status !== 'LOST');

  // 1. Build route views with automatic stop-ordered shop matching
  const areaToRoutes = new Map<string, Array<{ id: string; name: string }>>();

  const routes: FieldRouteView[] = routeDefinitions.map((def) => {
    const cleanStops = sanitizeRouteStops(def.stops || []);
    const stopKeys = cleanStops.map((s) => normalizeLocationKey(s));

    for (let i = 0; i < stopKeys.length; i++) {
      const k = stopKeys[i];
      if (!areaToRoutes.has(k)) areaToRoutes.set(k, []);
      areaToRoutes.get(k)!.push({ id: def.id, name: def.name });
    }

    const routeNameKey = normalizeLocationKey(def.name);
    const matchedShops: RouteShopItem[] = [];
    const seenShopIds = new Set<string>();

    for (const c of visibleCustomers) {
      const { allKeys } = getCustomerLocationKeys(c);
      let matchedIndex = -1;

      for (let i = 0; i < stopKeys.length; i++) {
        if (allKeys.has(stopKeys[i])) {
          matchedIndex = i;
          break;
        }
      }

      // Also support explicit Customer.route matching the route name itself
      const explicitRouteKey = normalizeLocationKey(c.route);
      const matchesRouteName = explicitRouteKey && explicitRouteKey === routeNameKey;

      if (matchedIndex === -1 && !matchesRouteName) continue;
      if (seenShopIds.has(c.id)) continue;
      seenShopIds.add(c.id);

      const stopLabel = matchedIndex >= 0 ? cleanStops[matchedIndex] : def.name;
      const order = matchedIndex >= 0 ? matchedIndex : cleanStops.length;
      matchedShops.push(toShopItem(c, stockHints, stopLabel, order));
    }

    // Order shops sequentially along the route stops, then alphabetically
    matchedShops.sort((a, b) => {
      const stopDiff = (a.stopOrder ?? 999) - (b.stopOrder ?? 999);
      if (stopDiff !== 0) return stopDiff;
      return a.name.localeCompare(b.name);
    });

    const stopSummaries: RouteStopSummary[] = cleanStops.map((stopName, idx) => {
      const stopKey = stopKeys[idx];
      const shopsAtStop = matchedShops.filter((s) => s.stopOrder === idx);
      return {
        stopName,
        stopKey,
        order: idx + 1,
        shopCount: shopsAtStop.length,
        totalOutstanding:
          Math.round(
            (shopsAtStop.reduce((sum, s) => sum + s.outstanding, 0) + Number.EPSILON) * 100
          ) / 100,
        lowStockCount: shopsAtStop.filter(
          (s) => s.stockStatus === 'CRITICAL' || s.stockStatus === 'WARNING'
        ).length,
      };
    });

    const totalOutstanding =
      Math.round(
        (matchedShops.reduce((sum, s) => sum + s.outstanding, 0) + Number.EPSILON) * 100
      ) / 100;

    const lowStockCount = matchedShops.filter(
      (s) => s.stockStatus === 'CRITICAL' || s.stockStatus === 'WARNING'
    ).length;

    return {
      id: def.id,
      name: def.name,
      stops: cleanStops,
      notes: def.notes || '',
      updatedAt: def.updatedAt,
      shopCount: matchedShops.length,
      totalOutstanding,
      lowStockCount,
      stopSummaries,
      shops: matchedShops,
    };
  });

  // 2. Build normalized Area / Location directory directly from all customer records
  const areaMap = new Map<string, { label: string; customers: RouteCustomerSource[] }>();
  const unassignedCustomers: RouteShopItem[] = [];

  for (const c of visibleCustomers) {
    const { primaryKey, primaryLabel } = getCustomerLocationKeys(c);
    if (!primaryKey) {
      unassignedCustomers.push(toShopItem(c, stockHints));
      continue;
    }
    if (!areaMap.has(primaryKey)) {
      areaMap.set(primaryKey, { label: primaryLabel, customers: [] });
    }
    areaMap.get(primaryKey)!.customers.push(c);
  }

  // Ensure locations present only in defined routes (not yet assigned to any shop) also appear cleanly
  for (const r of routes) {
    for (const stop of r.stops) {
      const k = normalizeLocationKey(stop);
      if (k && !areaMap.has(k)) {
        areaMap.set(k, { label: stop, customers: [] });
      }
    }
  }

  const areas: AreaLocationView[] = Array.from(areaMap.entries())
    .map(([key, bucket]) => {
      const shops = bucket.customers
        .map((c) => toShopItem(c, stockHints, bucket.label, 0))
        .sort((a, b) => a.name.localeCompare(b.name));

      const linkedRoutes = areaToRoutes.get(key) || [];
      return {
        key,
        label: bucket.label,
        shopCount: shops.length,
        activeShopCount: shops.filter((s) => s.status === 'ACTIVE').length,
        totalOutstanding:
          Math.round((shops.reduce((sum, s) => sum + s.outstanding, 0) + Number.EPSILON) * 100) /
          100,
        lowStockCount: bucket.customers.filter((c) => isLowStockHint(stockHints.get(c.id))).length,
        routeIds: linkedRoutes.map((r) => r.id),
        routeNames: linkedRoutes.map((r) => r.name),
        shops,
      };
    })
    .sort((a, b) => b.shopCount - a.shopCount || a.label.localeCompare(b.label));

  unassignedCustomers.sort((a, b) => a.name.localeCompare(b.name));

  return { routes, areas, unassignedCustomers };
}

/**
 * Resolves which routes pass through a destination location (e.g. "Thiruvambady")
 * and gathers both direct area shops and all corridor shops along matching routes.
 */
export function findByDestination(
  query: string,
  routes: FieldRouteView[],
  areas: AreaLocationView[]
): DestinationSearchResult {
  const qRaw = query.trim();
  const qKey = normalizeLocationKey(qRaw);
  const qLower = qRaw.toLowerCase();

  if (!qRaw) {
    return {
      query: '',
      matchingRoutes: [],
      matchingAreas: [],
      directShops: [],
      corridorShops: [],
    };
  }

  const matchingAreas = areas.filter(
    (a) => a.key === qKey || a.key.includes(qKey) || a.label.toLowerCase().includes(qLower)
  );

  const matchingAreaKeys = new Set(matchingAreas.map((a) => a.key));

  const matchingRoutes = routes.filter(
    (r) =>
      normalizeLocationKey(r.name) === qKey ||
      r.name.toLowerCase().includes(qLower) ||
      r.stops.some((stop) => {
        const sk = normalizeLocationKey(stop);
        return sk === qKey || matchingAreaKeys.has(sk) || stop.toLowerCase().includes(qLower);
      })
  );

  const directShopsMap = new Map<string, RouteShopItem>();
  for (const area of matchingAreas) {
    for (const shop of area.shops) {
      if (!directShopsMap.has(shop.id)) directShopsMap.set(shop.id, shop);
    }
  }

  const corridorShopsMap = new Map<string, RouteShopItem>();
  for (const route of matchingRoutes) {
    for (const shop of route.shops) {
      if (!corridorShopsMap.has(shop.id)) corridorShopsMap.set(shop.id, shop);
    }
  }

  return {
    query: qRaw,
    matchingRoutes,
    matchingAreas,
    directShops: Array.from(directShopsMap.values()),
    corridorShops: Array.from(corridorShopsMap.values()),
  };
}

export function buildDriverTripSheet(params: {
  title: string;
  stops?: string[];
  shops: RouteShopItem[];
}): string {
  const lines: string[] = [];
  lines.push(`*${params.title}*`);
  if (params.stops && params.stops.length > 0) {
    lines.push(`Route: ${params.stops.join(' -> ')}`);
  }
  lines.push(`Total Shops: ${params.shops.length}`);
  lines.push('');

  let lastStop = '';
  params.shops.forEach((shop, idx) => {
    const stopLabel = shop.matchedStop || shop.locationLabel;
    if (stopLabel && stopLabel !== lastStop) {
      lines.push(`[${stopLabel.toUpperCase()}]`);
      lastStop = stopLabel;
    }
    const phonePart = shop.phone || shop.whatsapp || 'No Phone';
    const balancePart = shop.outstanding > 0 ? ` | Bal: Rs.${shop.outstanding}` : '';
    const stockPart =
      shop.stockStatus === 'CRITICAL'
        ? ' | *STOCK DUE*'
        : shop.stockStatus === 'WARNING'
          ? ' | *LOW SOON*'
          : '';
    lines.push(`${idx + 1}. ${shop.name} (${phonePart})${balancePart}${stockPart}`);
  });

  return lines.join('\n');
}
