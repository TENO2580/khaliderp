import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from '@/components/Themed';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useThemeStore } from '../../../store/themeStore';
import { useAuthStore } from '../../../store/authStore';
import { hasPermission } from '../../../lib/constants';
import AiConnectorsPanel from '../../../components/AiConnectorsPanel';

export default function ConnectorsScreen() {
  const colors = useThemeStore((state) => state.getColors());
  const styles = getStyles(colors);
  const { user } = useAuthStore();
  const router = useRouter();

  const canManageConnectors = user ? hasPermission(user.role, 'settings:read') : false;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={24} color={colors.textSecondary} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.pageTitle}>AI App Connectors</Text>
            <Text style={styles.pageSubtitle}>ChatGPT Plugins, Claude Connectors & Gemini</Text>
          </View>
        </View>
      </View>

      {!canManageConnectors ? (
        <View style={styles.center}>
          <Ionicons name="lock-closed-outline" size={40} color={colors.textSecondary} />
          <Text style={styles.deniedTitle}>Admin Access Required</Text>
          <Text style={styles.deniedText}>
            Only Super Admin or Administrator accounts can manage AI connector permissions and connected apps.
          </Text>
        </View>
      ) : (
        <AiConnectorsPanel />
      )}
    </SafeAreaView>
  );
}

const getStyles = (colors: any) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    headerLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      flex: 1,
    },
    backBtn: {
      padding: 4,
    },
    pageTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      color: colors.text,
    },
    pageSubtitle: {
      fontSize: 12,
      color: colors.textSecondary,
    },
    center: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 32,
      gap: 10,
    },
    deniedTitle: {
      fontSize: 17,
      fontWeight: '700',
      color: colors.text,
    },
    deniedText: {
      fontSize: 13,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 19,
    },
  });
