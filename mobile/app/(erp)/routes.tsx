import React, { useCallback, useMemo, useState } from 'react';
import {
  StyleSheet,
  View,
  FlatList,
  ActivityIndicator,
  TouchableOpacity,
  TextInput,
  Modal,
  Linking,
  RefreshControl,
  Alert,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/Themed';
import { useThemeStore } from '../../store/themeStore';
import api from '../../lib/api';

interface RouteShop {
  id: string;
  customerId: string;
  name: string;
  ownerName: string | null;
  phone: string | null;
  callNumber: string | null;
  whatsappNumber: string | null;
  locationLabel: string;
  matchedStop?: string;
  stopOrder?: number;
  type: string;
  status: string;
  outstanding: number;
  stockStatus: 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT' | null;
  daysUntilRunOut: number | null;
  recommendedOrderKg: number | null;
  whatsappMessage: string | null;
}

interface FieldRoute {
  id: string;
  name: string;
  stops: string[];
  notes: string;
  shopCount: number;
  totalOutstanding: number;
  lowStockCount: number;
  shops: RouteShop[];
}

interface AreaLocation {
  key: string;
  label: string;
  shopCount: number;
  totalOutstanding: number;
  lowStockCount: number;
  routeNames: string[];
  shops: RouteShop[];
}

function normalizeText(val: string): string {
  return val.trim().toLowerCase().replace(/\s+/g, ' ');
}

export default function MobileRoutesScreen() {
  const colors = useThemeStore((state) => state.getColors());
  const styles = getStyles(colors);
  const router = useRouter();

  const [routes, setRoutes] = useState<FieldRoute[]>([]);
  const [areas, setAreas] = useState<AreaLocation[]>([]);
  const [unassigned, setUnassigned] = useState<RouteShop[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [activeTab, setActiveTab] = useState<'ROUTES' | 'AREAS'>('AREAS');
  const [hasChosenTab, setHasChosenTab] = useState(false);
  const [search, setSearch] = useState('');

  // Detail drilldown
  const [selectedRoute, setSelectedRoute] = useState<FieldRoute | null>(null);
  const [selectedArea, setSelectedArea] = useState<AreaLocation | null>(null);
  const [selectedStopFilter, setSelectedStopFilter] = useState<string>('ALL');

  // Create Route Modal
  const [builderOpen, setBuilderOpen] = useState(false);
  const [routeName, setRouteName] = useState('');
  const [stops, setStops] = useState<string[]>([]);
  const [customStop, setCustomStop] = useState('');
  const [saving, setSaving] = useState(false);

  const fetchRoutes = async () => {
    try {
      const res = await api.get('/routes');
      const payload = res.data?.data;
      const nextRoutes: FieldRoute[] = payload?.routes || [];
      const nextAreas: AreaLocation[] = payload?.areas || [];
      setRoutes(nextRoutes);
      setAreas(nextAreas);
      setUnassigned(payload?.unassignedCustomers || []);
      if (!hasChosenTab) {
        setActiveTab(nextRoutes.length > 0 ? 'ROUTES' : 'AREAS');
      }
      if (selectedRoute) {
        setSelectedRoute(nextRoutes.find((r) => r.id === selectedRoute.id) || null);
      }
      if (selectedArea) {
        setSelectedArea(nextAreas.find((a) => a.key === selectedArea.key) || null);
      }
    } catch (error) {
      console.error('Failed to load routes', error);
      Alert.alert('Error', 'Failed to load field routes');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchRoutes();
    }, [])
  );

  const addStop = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (stops.some((s) => normalizeText(s) === normalizeText(clean))) return;
    setStops((prev) => [...prev, clean]);
    setCustomStop('');
  };

  const handleSaveRoute = async () => {
    if (!routeName.trim() || stops.length === 0) {
      Alert.alert('Missing Details', 'Enter a route name and add at least one stop.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/routes', { name: routeName.trim(), stops });
      setBuilderOpen(false);
      setRouteName('');
      setStops([]);
      setHasChosenTab(true);
      setActiveTab('ROUTES');
      await fetchRoutes();
    } catch (err: any) {
      Alert.alert('Error', err?.response?.data?.message || 'Failed to save route');
    } finally {
      setSaving(false);
    }
  };

  const destinationMatch = useMemo(() => {
    const q = normalizeText(search);
    if (!q) return null;
    const matchedRoutes = routes.filter(
      (r) =>
        normalizeText(r.name).includes(q) ||
        r.stops.some((s) => normalizeText(s).includes(q))
    );
    const matchedAreas = areas.filter(
      (a) =>
        normalizeText(a.label).includes(q) ||
        a.shops.some((sh) => normalizeText(sh.name).includes(q))
    );
    return { matchedRoutes, matchedAreas };
  }, [search, routes, areas]);

  const renderShopRow = ({ item }: { item: RouteShop }) => {
    const waText =
      item.whatsappMessage ||
      `Hello ${item.name}, our delivery vehicle is covering ${item.locationLabel}. Would you like to place an order?`;

    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>{item.name}</Text>
            <Text style={styles.cardSub}>
              {item.matchedStop || item.locationLabel} • {item.type}
            </Text>
          </View>
          <Text style={[styles.balanceText, { color: item.outstanding > 0 ? '#EF4444' : '#10B981' }]}>
            ₹{item.outstanding}
          </Text>
        </View>

        {(item.stockStatus === 'CRITICAL' || item.stockStatus === 'WARNING') && (
          <Text style={styles.stockAlertTag}>
            {item.stockStatus === 'CRITICAL' ? 'Stock Due Now' : `Low in ${item.daysUntilRunOut}d`}
            {item.recommendedOrderKg ? ` • Suggest ~${item.recommendedOrderKg} kg` : ''}
          </Text>
        )}

        <View style={styles.actionsRow}>
          {item.callNumber && (
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: '#2563EB' }]}
              onPress={() => Linking.openURL(`tel:${item.callNumber}`).catch(() => {})}
            >
              <Ionicons name="call-outline" size={14} color="#fff" />
              <Text style={styles.actionText}>Call</Text>
            </TouchableOpacity>
          )}
          {item.whatsappNumber && (
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: '#10B981' }]}
              onPress={() =>
                Linking.openURL(`https://wa.me/${item.whatsappNumber}?text=${encodeURIComponent(waText)}`).catch(() => {})
              }
            >
              <Ionicons name="logo-whatsapp" size={14} color="#fff" />
              <Text style={styles.actionText}>WhatsApp</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  // Detail View (Selected Route or Area)
  if (selectedRoute || selectedArea) {
    const title = selectedRoute ? selectedRoute.name : selectedArea!.label;
    const subtitle = selectedRoute
      ? selectedRoute.stops.join(' → ')
      : `${selectedArea!.shopCount} shops in area`;
    const baseShops = selectedRoute ? selectedRoute.shops : selectedArea!.shops;
    const shops = baseShops.filter((s) =>
      selectedRoute && selectedStopFilter !== 'ALL'
        ? normalizeText(s.matchedStop || '') === normalizeText(selectedStopFilter)
        : true
    );

    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <TouchableOpacity
              onPress={() => {
                setSelectedRoute(null);
                setSelectedArea(null);
                setSelectedStopFilter('ALL');
              }}
              style={styles.backBtn}
            >
              <Ionicons name="arrow-back" size={24} color={colors.textSecondary} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.pageTitle} numberOfLines={1}>{title}</Text>
              <Text style={styles.pageSubtitle} numberOfLines={1}>{subtitle}</Text>
            </View>
          </View>
        </View>

        {selectedRoute && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.stopScroll} contentContainerStyle={styles.stopContent}>
            <TouchableOpacity
              style={[styles.stopPill, selectedStopFilter === 'ALL' && styles.stopPillActive]}
              onPress={() => setSelectedStopFilter('ALL')}
            >
              <Text style={[styles.stopPillText, selectedStopFilter === 'ALL' && styles.stopPillTextActive]}>
                All ({selectedRoute.shopCount})
              </Text>
            </TouchableOpacity>
            {selectedRoute.stops.map((st, idx) => (
              <TouchableOpacity
                key={st}
                style={[styles.stopPill, selectedStopFilter === st && styles.stopPillActive]}
                onPress={() => setSelectedStopFilter(st)}
              >
                <Text style={[styles.stopPillText, selectedStopFilter === st && styles.stopPillTextActive]}>
                  {idx + 1}. {st}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}

        <FlatList
          data={shops}
          keyExtractor={(item) => `${item.id}-${item.matchedStop || ''}`}
          renderItem={renderShopRow}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No shops mapped to this stop yet</Text>
            </View>
          }
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />

      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={24} color={colors.textSecondary} />
          </TouchableOpacity>
          <View>
            <Text style={styles.pageTitle}>Field Routes</Text>
            <Text style={styles.pageSubtitle}>
              {routes.length} routes • {areas.length} areas{unassigned.length > 0 ? ` • ${unassigned.length} unassigned` : ''}
            </Text>
          </View>
        </View>
        <TouchableOpacity
          style={styles.newBtn}
          onPress={() => {
            setRouteName('');
            setStops([]);
            setBuilderOpen(true);
          }}
        >
          <Text style={styles.newBtnText}>+ Route</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchRow}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color={colors.textSecondary} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search destination (e.g. Thiruvambady) or shop..."
            placeholderTextColor={colors.textSecondary}
            value={search}
            onChangeText={setSearch}
          />
          {search.length > 0 && (
            <TouchableOpacity onPress={() => setSearch('')}>
              <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <View style={styles.tabsRow}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'ROUTES' && styles.tabBtnActive]}
          onPress={() => {
            setHasChosenTab(true);
            setActiveTab('ROUTES');
          }}
        >
          <Text style={[styles.tabText, activeTab === 'ROUTES' && styles.tabTextActive]}>
            Delivery Routes ({routes.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'AREAS' && styles.tabBtnActive]}
          onPress={() => {
            setHasChosenTab(true);
            setActiveTab('AREAS');
          }}
        >
          <Text style={[styles.tabText, activeTab === 'AREAS' && styles.tabTextActive]}>
            All Areas ({areas.length})
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#2996A8" />
        </View>
      ) : activeTab === 'ROUTES' ? (
        <FlatList
          data={destinationMatch ? destinationMatch.matchedRoutes : routes}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchRoutes(); }} tintColor="#2996A8" />}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="map-outline" size={44} color={colors.textSecondary} />
              <Text style={styles.emptyText}>No corridor routes yet. Tap + Route to create one.</Text>
            </View>
          }
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.card} onPress={() => setSelectedRoute(item)}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{item.name}</Text>
                  <Text style={styles.cardSub}>{item.stops.join(' → ')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
              </View>
              <Text style={styles.metaLine}>
                {item.shopCount} shops • Balance ₹{item.totalOutstanding} • {item.lowStockCount} stock alert(s)
              </Text>
            </TouchableOpacity>
          )}
        />
      ) : (
        <FlatList
          data={destinationMatch ? destinationMatch.matchedAreas : areas}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchRoutes(); }} tintColor="#2996A8" />}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.card} onPress={() => setSelectedArea(item)}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{item.label}</Text>
                  {item.routeNames.length > 0 && (
                    <Text style={styles.cardSub}>Routes: {item.routeNames.join(', ')}</Text>
                  )}
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
              </View>
              <Text style={styles.metaLine}>
                {item.shopCount} shops • Balance ₹{item.totalOutstanding} • {item.lowStockCount} stock alert(s)
              </Text>
            </TouchableOpacity>
          )}
        />
      )}

      {/* Create Route Modal */}
      <Modal visible={builderOpen} transparent animationType="slide" onRequestClose={() => setBuilderOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Create Delivery Route</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Route Name (e.g. Thiruvambady Line)"
              placeholderTextColor={colors.textSecondary}
              value={routeName}
              onChangeText={setRouteName}
            />

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                style={[styles.modalInput, { flex: 1 }]}
                placeholder="Add stop (e.g. Areekode)"
                placeholderTextColor={colors.textSecondary}
                value={customStop}
                onChangeText={setCustomStop}
              />
              <TouchableOpacity style={styles.addStopBtn} onPress={() => addStop(customStop)}>
                <Text style={styles.newBtnText}>Add</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.pickerLabel}>Tap locations to add stops in order:</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 36 }}>
              {areas.map((a) => (
                <TouchableOpacity key={a.key} style={styles.stopPill} onPress={() => addStop(a.label)}>
                  <Text style={styles.stopPillText}>+ {a.label} ({a.shopCount})</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {stops.length > 0 && (
              <Text style={styles.selectedStopsText}>
                Route: {stops.map((s, i) => `${i + 1}. ${s}`).join(' → ')}
              </Text>
            )}

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setBuilderOpen(false)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveRoute} disabled={saving}>
                {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.newBtnText}>Save Route</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const getStyles = (colors: any) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10 },
    headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
    backBtn: { padding: 4 },
    pageTitle: { fontSize: 19, fontWeight: 'bold', color: colors.text },
    pageSubtitle: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    newBtn: { backgroundColor: '#2996A8', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
    newBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
    searchRow: { paddingHorizontal: 16, marginBottom: 8 },
    searchBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 10, paddingHorizontal: 10, height: 38, gap: 6 },
    searchInput: { flex: 1, color: colors.text, fontSize: 13 },
    tabsRow: { flexDirection: 'row', paddingHorizontal: 16, gap: 8, marginBottom: 8 },
    tabBtn: { flex: 1, paddingVertical: 8, borderRadius: 10, alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    tabBtnActive: { backgroundColor: '#2996A8', borderColor: '#2996A8' },
    tabText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
    tabTextActive: { color: '#fff' },
    stopScroll: { maxHeight: 42, marginBottom: 8 },
    stopContent: { paddingHorizontal: 16, gap: 8, alignItems: 'center' },
    stopPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, marginRight: 6 },
    stopPillActive: { backgroundColor: '#2996A8', borderColor: '#2996A8' },
    stopPillText: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
    stopPillTextActive: { color: '#fff' },
    listContent: { paddingHorizontal: 16, paddingBottom: 32, gap: 10 },
    emptyBox: { alignItems: 'center', paddingVertical: 40 },
    emptyText: { marginTop: 10, color: colors.textSecondary, textAlign: 'center', paddingHorizontal: 24 },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 8 },
    cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
    cardTitle: { fontSize: 15, fontWeight: 'bold', color: colors.text },
    cardSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    metaLine: { fontSize: 12, color: colors.textSecondary, fontWeight: '500' },
    balanceText: { fontSize: 14, fontWeight: 'bold' },
    stockAlertTag: { fontSize: 11, fontWeight: 'bold', color: '#F59E0B' },
    actionsRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
    actionBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 8, borderRadius: 8 },
    actionText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
    modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
    modalSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, gap: 10 },
    modalTitle: { fontSize: 17, fontWeight: 'bold', color: colors.text },
    modalInput: { backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, color: colors.text, fontSize: 14 },
    addStopBtn: { backgroundColor: '#2996A8', paddingHorizontal: 14, justifyContent: 'center', borderRadius: 10 },
    pickerLabel: { fontSize: 11, fontWeight: 'bold', color: colors.textSecondary },
    selectedStopsText: { fontSize: 12, fontWeight: 'bold', color: '#2996A8' },
    modalFooter: { flexDirection: 'row', gap: 10, marginTop: 6 },
    cancelBtn: { flex: 1, paddingVertical: 12, alignItems: 'center', borderRadius: 10, backgroundColor: colors.background },
    cancelText: { color: colors.text, fontWeight: 'bold' },
    saveBtn: { flex: 2, paddingVertical: 12, alignItems: 'center', borderRadius: 10, backgroundColor: '#2996A8' },
  });
