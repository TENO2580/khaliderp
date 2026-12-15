import React, { useState, useCallback, useMemo } from 'react';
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
import { useThemeStore } from '../../../store/themeStore';
import api from '../../../lib/api';
import { formatDate } from '../../../lib/utils';

type StatusTab = 'ACTIVE' | 'ACTION' | 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT';

interface PredictionItem {
  id: string;
  customerCode: string | null;
  name: string;
  customerType: string;
  route: string | null;
  callNumber: string | null;
  whatsappNumber: string | null;
  lastOrderDate: string;
  lastOrderQty: number;
  productSummary: string;
  daysSinceLastOrder: number;
  dailyConsumptionRate: number;
  avgCycleDays: number | null;
  estimatedStockDays: number;
  estimatedRunOutDate: string;
  daysUntilRunOut: number;
  status: 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  orderCount: number;
  nextFollowupDate: string | null;
  isReminderDue: boolean;
  isSnoozed: boolean;
  lastFollowup?: {
    type: string;
    notes: string | null;
    createdAt: string;
  } | null;
  whatsappMessage: string;
}

interface PredictionSummary {
  critical: number;
  warning: number;
  healthy: number;
  dormant: number;
  actionRequired: number;
  remindersDue: number;
  repeatCustomers: number;
}

function addDaysISO(days: number): string {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return target.toISOString().slice(0, 10);
}

function getCountdownLabel(days: number): string {
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'In 1 day';
  return `In ${days} days`;
}

export default function MobileStockAlertsScreen() {
  const colors = useThemeStore((state) => state.getColors());
  const styles = getStyles(colors);
  const router = useRouter();

  const [predictions, setPredictions] = useState<PredictionItem[]>([]);
  const [summary, setSummary] = useState<PredictionSummary>({
    critical: 0,
    warning: 0,
    healthy: 0,
    dormant: 0,
    actionRequired: 0,
    remindersDue: 0,
    repeatCustomers: 0,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [statusTab, setStatusTab] = useState<StatusTab>('ACTIVE');
  const [repeatOnly, setRepeatOnly] = useState(false);

  // Follow-up Modal State
  const [selected, setSelected] = useState<PredictionItem | null>(null);
  const [channel, setChannel] = useState<'CALL' | 'WHATSAPP' | 'VISIT'>('CALL');
  const [notes, setNotes] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [saving, setSaving] = useState(false);

  const fetchPredictions = async () => {
    try {
      const res = await api.get('/customers/predictions?includeMeta=true');
      const data = res.data?.data;
      if (Array.isArray(data)) {
        setPredictions(data);
      } else if (data && Array.isArray(data.predictions)) {
        setPredictions(data.predictions);
        if (data.summary) setSummary(data.summary);
      }
    } catch (error) {
      console.error('Failed to load stock predictions', error);
      Alert.alert('Error', 'Failed to load stock predictions');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchPredictions();
    }, [])
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return predictions.filter((item) => {
      if (q) {
        const hay = [item.name, item.route, item.productSummary]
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
      return item.status === statusTab;
    });
  }, [predictions, search, statusTab, repeatOnly]);

  const openModal = (item: PredictionItem, ch: 'CALL' | 'WHATSAPP' | 'VISIT') => {
    setSelected(item);
    setChannel(ch);
    setNotes(ch === 'WHATSAPP' ? `Sent WhatsApp reminder (${item.lastOrderQty} kg ${item.productSummary}).` : '');
    setNextDate(item.nextFollowupDate ? item.nextFollowupDate.slice(0, 10) : addDaysISO(7));
  };

  const handleCall = (item: PredictionItem) => {
    if (item.callNumber) {
      Linking.openURL(`tel:${item.callNumber}`).catch(() => {});
    }
    openModal(item, 'CALL');
  };

  const handleWhatsApp = (item: PredictionItem) => {
    if (item.whatsappNumber) {
      const url = `https://wa.me/${item.whatsappNumber}?text=${encodeURIComponent(item.whatsappMessage)}`;
      Linking.openURL(url).catch(() => Alert.alert('Error', 'Unable to open WhatsApp'));
    }
    openModal(item, 'WHATSAPP');
  };

  const handleSaveReminder = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await api.post('/customers/followups', {
        customerId: selected.id,
        type: channel,
        notes: notes.trim() || `${channel} follow-up logged`,
        nextDate: nextDate || null,
      });
      setSelected(null);
      await fetchPredictions();
    } catch (error: any) {
      Alert.alert('Error', error?.response?.data?.message || 'Failed to save follow-up');
    } finally {
      setSaving(false);
    }
  };

  const getStatusColor = (status: PredictionItem['status']) => {
    switch (status) {
      case 'CRITICAL':
        return '#EF4444';
      case 'WARNING':
        return '#F59E0B';
      case 'DORMANT':
        return '#64748B';
      default:
        return '#10B981';
    }
  };

  const tabs: { id: StatusTab; label: string; count: number }[] = [
    { id: 'ACTIVE', label: 'Active', count: summary.critical + summary.warning + summary.healthy },
    { id: 'ACTION', label: 'Due & Soon', count: summary.actionRequired },
    { id: 'CRITICAL', label: 'Critical', count: summary.critical },
    { id: 'WARNING', label: 'Due Soon', count: summary.warning },
    { id: 'HEALTHY', label: 'Healthy', count: summary.healthy },
    { id: 'DORMANT', label: 'Win-Back', count: summary.dormant },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />

      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={24} color={colors.textSecondary} />
          </TouchableOpacity>
          <View>
            <Text style={styles.pageTitle}>Stock Alerts &amp; Reminders</Text>
            <Text style={styles.pageSubtitle}>
              {summary.critical} critical &bull; {summary.warning} due soon &bull; {summary.remindersDue} reminder(s) due
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.searchRow}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color={colors.textSecondary} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search shop, route, or product..."
            placeholderTextColor={colors.textSecondary}
            value={search}
            onChangeText={setSearch}
          />
        </View>
        <TouchableOpacity
          style={[styles.repeatBtn, repeatOnly && styles.repeatBtnActive]}
          onPress={() => setRepeatOnly(!repeatOnly)}
        >
          <Text style={[styles.repeatBtnText, repeatOnly && styles.repeatBtnTextActive]}>
            Repeat ({summary.repeatCustomers})
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabsScroll}
        contentContainerStyle={styles.tabsContent}
      >
        {tabs.map((tab) => {
          const active = statusTab === tab.id;
          return (
            <TouchableOpacity
              key={tab.id}
              style={[styles.tabPill, active && styles.tabPillActive]}
              onPress={() => setStatusTab(tab.id)}
            >
              <Text style={[styles.tabPillText, active && styles.tabPillTextActive]}>
                {tab.label} ({tab.count})
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {loading && predictions.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#2996A8" />
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                fetchPredictions();
              }}
              tintColor="#2996A8"
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="checkmark-circle-outline" size={44} color={colors.textSecondary} />
              <Text style={styles.emptyText}>No matching stock alerts</Text>
            </View>
          }
          renderItem={({ item }) => {
            const statusColor = getStatusColor(item.status);
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.customerName}>{item.name}</Text>
                    <Text style={styles.metaText}>
                      {item.customerType}
                      {item.route ? ` • ${item.route}` : ''}
                    </Text>
                  </View>
                  <View style={[styles.badge, { backgroundColor: statusColor + '20' }]}>
                    <Text style={[styles.badgeText, { color: statusColor }]}>
                      {item.status === 'WARNING' ? 'DUE SOON' : item.status === 'DORMANT' ? 'WIN-BACK' : item.status}
                    </Text>
                  </View>
                </View>

                <View style={styles.metricsRow}>
                  <View style={styles.metricCol}>
                    <Text style={styles.metricLabel}>LAST DELIVERED</Text>
                    <Text style={styles.metricVal}>{item.lastOrderQty} kg</Text>
                    <Text style={styles.metricSub}>{formatDate(item.lastOrderDate)}</Text>
                  </View>
                  <View style={styles.metricCol}>
                    <Text style={styles.metricLabel}>EST. RUN-OUT</Text>
                    <Text style={[styles.metricVal, { color: statusColor }]}>
                      {getCountdownLabel(item.daysUntilRunOut)}
                    </Text>
                    <Text style={styles.metricSub}>{formatDate(item.estimatedRunOutDate)}</Text>
                  </View>
                  <View style={styles.metricCol}>
                    <Text style={styles.metricLabel}>USAGE</Text>
                    <Text style={styles.metricVal}>~{item.dailyConsumptionRate} kg/d</Text>
                    <Text style={styles.metricSub}>
                      {item.avgCycleDays ? `~${Math.round(item.avgCycleDays)}d cycle` : `${item.orderCount} order`}
                    </Text>
                  </View>
                </View>

                {item.nextFollowupDate && (
                  <Text style={styles.reminderTag}>
                    {item.isReminderDue ? 'Reminder Due Today' : `Reminder scheduled: ${formatDate(item.nextFollowupDate)}`}
                  </Text>
                )}

                <View style={styles.actionsRow}>
                  {item.callNumber && (
                    <TouchableOpacity style={styles.callBtn} onPress={() => handleCall(item)}>
                      <Ionicons name="call-outline" size={14} color="#fff" />
                      <Text style={styles.actionBtnText}>Call</Text>
                    </TouchableOpacity>
                  )}
                  {item.whatsappNumber && (
                    <TouchableOpacity style={styles.waBtn} onPress={() => handleWhatsApp(item)}>
                      <Ionicons name="logo-whatsapp" size={14} color="#fff" />
                      <Text style={styles.actionBtnText}>WhatsApp</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={styles.remindBtn} onPress={() => openModal(item, 'CALL')}>
                    <Ionicons name="calendar-outline" size={14} color={colors.text} />
                    <Text style={styles.remindBtnText}>Remind</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          }}
        />
      )}

      <Modal visible={Boolean(selected)} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Schedule Follow-Up Reminder</Text>
            {selected && (
              <Text style={styles.modalSubtitle}>
                {selected.name} &bull; {selected.lastOrderQty} kg ({formatDate(selected.lastOrderDate)})
              </Text>
            )}

            <View style={styles.quickRow}>
              {[3, 7, 14, 30].map((d) => (
                <TouchableOpacity key={d} style={styles.quickPill} onPress={() => setNextDate(addDaysISO(d))}>
                  <Text style={styles.quickPillText}>+{d}d</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.inputLabel}>Next Reminder Date (YYYY-MM-DD)</Text>
            <TextInput
              style={styles.modalInput}
              value={nextDate}
              onChangeText={setNextDate}
              placeholder="2026-12-22"
              placeholderTextColor={colors.textSecondary}
            />

            <Text style={styles.inputLabel}>Notes</Text>
            <TextInput
              style={[styles.modalInput, { height: 72, textAlignVertical: 'top' }]}
              multiline
              value={notes}
              onChangeText={setNotes}
              placeholder="Add call notes or follow-up details..."
              placeholderTextColor={colors.textSecondary}
            />

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setSelected(null)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveReminder} disabled={saving}>
                {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.saveText}>Save</Text>}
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
    headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    backBtn: { padding: 4 },
    pageTitle: { fontSize: 19, fontWeight: 'bold', color: colors.text },
    pageSubtitle: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    searchRow: { flexDirection: 'row', paddingHorizontal: 16, gap: 8, marginBottom: 8 },
    searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 10, paddingHorizontal: 10, height: 38, gap: 6 },
    searchInput: { flex: 1, color: colors.text, fontSize: 14 },
    repeatBtn: { justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    repeatBtnActive: { backgroundColor: '#2996A8', borderColor: '#2996A8' },
    repeatBtnText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
    repeatBtnTextActive: { color: '#fff' },
    tabsScroll: { maxHeight: 42, marginBottom: 8 },
    tabsContent: { paddingHorizontal: 16, gap: 8, alignItems: 'center' },
    tabPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    tabPillActive: { backgroundColor: '#2996A8', borderColor: '#2996A8' },
    tabPillText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
    tabPillTextActive: { color: '#fff' },
    listContent: { paddingHorizontal: 16, paddingBottom: 32, gap: 10 },
    emptyBox: { alignItems: 'center', paddingVertical: 48 },
    emptyText: { marginTop: 10, color: colors.textSecondary, fontSize: 14 },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 10 },
    cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    customerName: { fontSize: 15, fontWeight: 'bold', color: colors.text },
    metaText: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
    badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
    badgeText: { fontSize: 10, fontWeight: 'bold' },
    metricsRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
    metricCol: { flex: 1 },
    metricLabel: { fontSize: 10, fontWeight: 'bold', color: colors.textSecondary },
    metricVal: { fontSize: 13, fontWeight: 'bold', color: colors.text, marginTop: 2 },
    metricSub: { fontSize: 11, color: colors.textSecondary, marginTop: 1 },
    reminderTag: { fontSize: 11, fontWeight: '600', color: '#2996A8' },
    actionsRow: { flexDirection: 'row', gap: 8 },
    callBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: '#2563EB', borderRadius: 8, paddingVertical: 8 },
    waBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: '#10B981', borderRadius: 8, paddingVertical: 8 },
    remindBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingVertical: 8 },
    actionBtnText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
    remindBtnText: { color: colors.text, fontSize: 12, fontWeight: 'bold' },
    modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
    modalSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, gap: 10 },
    modalTitle: { fontSize: 17, fontWeight: 'bold', color: colors.text },
    modalSubtitle: { fontSize: 12, color: colors.textSecondary },
    quickRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
    quickPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border },
    quickPillText: { fontSize: 12, fontWeight: '600', color: colors.text },
    inputLabel: { fontSize: 11, fontWeight: 'bold', color: colors.textSecondary, marginTop: 4 },
    modalInput: { backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, color: colors.text, fontSize: 14 },
    modalFooter: { flexDirection: 'row', gap: 10, marginTop: 8 },
    cancelBtn: { flex: 1, paddingVertical: 12, alignItems: 'center', borderRadius: 10, backgroundColor: colors.background },
    cancelText: { color: colors.text, fontWeight: 'bold' },
    saveBtn: { flex: 2, paddingVertical: 12, alignItems: 'center', borderRadius: 10, backgroundColor: '#2996A8' },
    saveText: { color: '#fff', fontWeight: 'bold' },
  });
