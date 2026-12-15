import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text } from '@/components/Themed';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  EyeOff,
  Globe,
  KeyRound,
  Pause,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react-native';
import api from '../lib/api';
import { useThemeStore } from '../store/themeStore';

interface ScopeDef {
  key: string;
  label: string;
  description: string;
  category: 'operations' | 'sensitive' | 'actions';
}

interface ConnectorPolicy {
  id: string;
  isEnabled: boolean;
  allowedScopes: string[];
  hideSensitiveFields: boolean;
  updatedAt?: string;
}

interface ConnectorToken {
  id: string;
  name: string;
  platform: string;
  tokenType?: string;
  tokenPrefix: string;
  clientId?: string | null;
  clientOrigin?: string | null;
  allowedScopes?: string[] | null;
  isActive: boolean;
  lastUsedAt?: string | null;
  lastToolUsed?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

interface ConnectorLog {
  id: string;
  tokenId?: string | null;
  platform?: string | null;
  toolName: string;
  scopeRequired: string;
  allowed: boolean;
  summary?: string | null;
  createdAt: string;
}

interface OAuthClientCredentials {
  client_id: string;
  client_secret: string;
  client_name: string;
  redirect_uris: string[];
}

type GuideTab = 'chatgpt' | 'claude' | 'gemini';
type ApiKeyPlatform = 'CHATGPT' | 'CLAUDE' | 'GEMINI' | 'CUSTOM';

const DEFAULT_READ_SCOPES = [
  'dashboard:read',
  'inventory:read',
  'sales:read',
  'customers:read',
  'production:read',
  'pricing:read',
  'reports:read',
];

function getServerOrigin(): string {
  const raw = api.defaults.baseURL || '';
  if (raw.startsWith('/') && typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return raw.replace(/\/+$/, '').replace(/\/api$/i, '') || 'https://your-erp-domain.com';
}

function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return 'Never';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AiConnectorsPanel() {
  const colors = useThemeStore((state) => state.getColors());
  const styles = useMemo(() => getStyles(colors), [colors]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [policy, setPolicy] = useState<ConnectorPolicy>({
    id: 'default',
    isEnabled: true,
    allowedScopes: DEFAULT_READ_SCOPES,
    hideSensitiveFields: true,
  });
  const [savedPolicySnapshot, setSavedPolicySnapshot] = useState<string>('');
  const [scopesCatalog, setScopesCatalog] = useState<ScopeDef[]>([]);
  const [tokens, setTokens] = useState<ConnectorToken[]>([]);
  const [logs, setLogs] = useState<ConnectorLog[]>([]);

  const [guideTab, setGuideTab] = useState<GuideTab>('chatgpt');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [showOAuthCredentials, setShowOAuthCredentials] = useState(false);
  const [generatingOAuth, setGeneratingOAuth] = useState(false);
  const [oauthApp, setOauthApp] = useState<OAuthClientCredentials | null>(null);

  const [showDeveloper, setShowDeveloper] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyPlatform, setKeyPlatform] = useState<ApiKeyPlatform>('CHATGPT');
  const [creatingKey, setCreatingKey] = useState(false);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);

  const [busyTokenId, setBusyTokenId] = useState<string | null>(null);

  const serverOrigin = useMemo(() => getServerOrigin(), []);
  const mcpUrl = `${serverOrigin}/api/mcp`;
  const openApiUrl = `${serverOrigin}/api/connector/openapi.json`;
  const isLocalOrigin = /^http:\/\/(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.)/i.test(serverOrigin);

  const fetchConnectors = useCallback(async (isRefresh = false) => {
    try {
      if (!isRefresh) setLoading(true);
      const res = await api.get('/settings/connectors');
      const data = res.data?.data;
      if (data) {
        const nextPolicy: ConnectorPolicy = {
          id: data.policy?.id || 'default',
          isEnabled: Boolean(data.policy?.isEnabled ?? true),
          allowedScopes: Array.isArray(data.policy?.allowedScopes) ? data.policy.allowedScopes : [],
          hideSensitiveFields: Boolean(data.policy?.hideSensitiveFields ?? true),
          updatedAt: data.policy?.updatedAt,
        };
        setPolicy(nextPolicy);
        setSavedPolicySnapshot(
          JSON.stringify({
            isEnabled: nextPolicy.isEnabled,
            hideSensitiveFields: nextPolicy.hideSensitiveFields,
            allowedScopes: [...nextPolicy.allowedScopes].sort(),
          })
        );
        setScopesCatalog(Array.isArray(data.scopesCatalog) ? data.scopesCatalog : []);
        setTokens(Array.isArray(data.tokens) ? data.tokens : []);
        setLogs(Array.isArray(data.logs) ? data.logs : []);
      }
    } catch (error: any) {
      console.error('Failed to fetch AI connector settings', error);
      const msg = error?.response?.data?.message || 'Failed to load AI connector settings';
      Alert.alert('Error', msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchConnectors();
  }, [fetchConnectors]);

  const currentPolicySnapshot = useMemo(
    () =>
      JSON.stringify({
        isEnabled: policy.isEnabled,
        hideSensitiveFields: policy.hideSensitiveFields,
        allowedScopes: [...policy.allowedScopes].sort(),
      }),
    [policy]
  );

  const hasUnsavedChanges =
    savedPolicySnapshot !== '' && currentPolicySnapshot !== savedPolicySnapshot;

  const handleCopyOrShare = async (id: string, label: string, value: string) => {
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        setCopiedId(id);
        setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
        return;
      }
      await Share.share({
        title: label,
        message: value,
      });
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch (error) {
      Alert.alert(label, value);
    }
  };

  const toggleScope = (scopeKey: string) => {
    setPolicy((prev) => {
      const exists = prev.allowedScopes.includes(scopeKey);
      return {
        ...prev,
        allowedScopes: exists
          ? prev.allowedScopes.filter((s) => s !== scopeKey)
          : [...prev.allowedScopes, scopeKey],
      };
    });
  };

  const applyPreset = (mode: 'minimal' | 'operations' | 'full') => {
    if (mode === 'minimal') {
      setPolicy((prev) => ({
        ...prev,
        isEnabled: true,
        hideSensitiveFields: true,
        allowedScopes: ['dashboard:read', 'inventory:read'],
      }));
      return;
    }
    if (mode === 'operations') {
      setPolicy((prev) => ({
        ...prev,
        isEnabled: true,
        hideSensitiveFields: true,
        allowedScopes: [...DEFAULT_READ_SCOPES],
      }));
      return;
    }
    setPolicy((prev) => ({
      ...prev,
      isEnabled: true,
      allowedScopes: scopesCatalog.map((s) => s.key),
    }));
  };

  const handleSavePolicy = async () => {
    try {
      setSavingPolicy(true);
      const res = await api.put('/settings/connectors', {
        isEnabled: policy.isEnabled,
        hideSensitiveFields: policy.hideSensitiveFields,
        allowedScopes: policy.allowedScopes,
      });
      const updated = res.data?.data || policy;
      const normalized: ConnectorPolicy = {
        id: updated.id || 'default',
        isEnabled: Boolean(updated.isEnabled),
        allowedScopes: Array.isArray(updated.allowedScopes) ? updated.allowedScopes : policy.allowedScopes,
        hideSensitiveFields: Boolean(updated.hideSensitiveFields),
        updatedAt: updated.updatedAt,
      };
      setPolicy(normalized);
      setSavedPolicySnapshot(
        JSON.stringify({
          isEnabled: normalized.isEnabled,
          hideSensitiveFields: normalized.hideSensitiveFields,
          allowedScopes: [...normalized.allowedScopes].sort(),
        })
      );
      Alert.alert('Saved', 'AI visibility and permission rules updated.');
    } catch (error: any) {
      Alert.alert('Save Failed', error?.response?.data?.message || 'Could not update AI permissions.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleGenerateOAuthClient = async () => {
    try {
      setGeneratingOAuth(true);
      const res = await api.post('/settings/connectors', {
        type: 'OAUTH_CLIENT',
        name: 'ChatGPT & Claude Plugin Connector',
      });
      const app = res.data?.data?.oauthApp;
      if (app) {
        setOauthApp(app);
      }
    } catch (error: any) {
      Alert.alert('Error', error?.response?.data?.message || 'Failed to generate OAuth credentials.');
    } finally {
      setGeneratingOAuth(false);
    }
  };

  const handleCreateApiKey = async () => {
    const trimmed = keyName.trim();
    if (!trimmed) {
      Alert.alert('Missing Name', 'Please enter a name for this API key (e.g., Custom GPT).');
      return;
    }
    try {
      setCreatingKey(true);
      const res = await api.post('/settings/connectors', {
        name: trimmed,
        platform: keyPlatform,
      });
      const data = res.data?.data;
      if (data?.plainTextKey) {
        setNewlyCreatedKey(data.plainTextKey);
      }
      setKeyName('');
      await fetchConnectors(true);
    } catch (error: any) {
      Alert.alert('Error', error?.response?.data?.message || 'Failed to create API key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleToggleToken = async (token: ConnectorToken) => {
    try {
      setBusyTokenId(token.id);
      await api.patch(`/settings/connectors/tokens/${token.id}`, {
        isActive: !token.isActive,
      });
      await fetchConnectors(true);
    } catch (error: any) {
      Alert.alert('Error', error?.response?.data?.message || 'Could not update app status.');
    } finally {
      setBusyTokenId(null);
    }
  };

  const handleRevokeToken = (token: ConnectorToken) => {
    Alert.alert(
      'Disconnect AI App',
      `Revoke access for "${token.name}"? It will no longer be able to read ERP data.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: async () => {
            try {
              setBusyTokenId(token.id);
              await api.delete(`/settings/connectors/tokens/${token.id}`);
              await fetchConnectors(true);
            } catch (error: any) {
              Alert.alert('Error', error?.response?.data?.message || 'Could not revoke connection.');
            } finally {
              setBusyTokenId(null);
            }
          },
        },
      ]
    );
  };

  const operationScopes = useMemo(
    () => scopesCatalog.filter((s) => s.category === 'operations'),
    [scopesCatalog]
  );
  const sensitiveScopes = useMemo(
    () => scopesCatalog.filter((s) => s.category === 'sensitive'),
    [scopesCatalog]
  );
  const actionScopes = useMemo(
    () => scopesCatalog.filter((s) => s.category === 'actions'),
    [scopesCatalog]
  );

  if (loading) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color={colors.tint} />
        <Text style={styles.loadingText}>Loading AI connector controls...</Text>
      </View>
    );
  }

  const CopyActionIcon = (id: string) =>
    copiedId === id ? (
      <Check size={15} color="#10B981" />
    ) : Platform.OS === 'web' ? (
      <Copy size={15} color={colors.tint} />
    ) : (
      <Share2 size={15} color={colors.tint} />
    );

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            fetchConnectors(true);
          }}
          tintColor={colors.tint}
        />
      }
    >
      {/* 1. Master AI Controls */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.iconBox, { backgroundColor: colors.tint + '1A' }]}>
              <Sparkles size={18} color={colors.tint} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>AI Access Kill Switch</Text>
              <Text style={styles.cardSubtitle}>Control what external AI assistants can access</Text>
            </View>
          </View>
          <View
            style={[
              styles.statusPill,
              { backgroundColor: policy.isEnabled ? '#10B98122' : '#EF444422' },
            ]}
          >
            <Text style={[styles.statusPillText, { color: policy.isEnabled ? '#10B981' : '#EF4444' }]}>
              {policy.isEnabled ? 'ACTIVE' : 'PAUSED'}
            </Text>
          </View>
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <View style={styles.inlineLabelRow}>
              <Bot size={15} color={colors.tint} />
              <Text style={styles.switchLabel}>Enable AI App Connectors</Text>
            </View>
            <Text style={styles.switchDesc}>
              Allow authorized ChatGPT Plugins, Claude Connectors & Gemini apps
            </Text>
          </View>
          <Switch
            value={policy.isEnabled}
            onValueChange={(val) => setPolicy((p) => ({ ...p, isEnabled: val }))}
            trackColor={{ false: colors.border, true: colors.tint }}
            thumbColor="#FFFFFF"
          />
        </View>

        <View style={styles.divider} />

        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <View style={styles.inlineLabelRow}>
              <EyeOff size={15} color="#10B981" />
              <Text style={styles.switchLabel}>Mask Employee Salaries & Customer Phones</Text>
            </View>
            <Text style={styles.switchDesc}>
              Automatically redact personal phone numbers and payroll amounts in AI answers
            </Text>
          </View>
          <Switch
            value={policy.hideSensitiveFields}
            onValueChange={(val) => setPolicy((p) => ({ ...p, hideSensitiveFields: val }))}
            trackColor={{ false: colors.border, true: '#10B981' }}
            thumbColor="#FFFFFF"
          />
        </View>

        {hasUnsavedChanges && (
          <TouchableOpacity
            style={[styles.primaryBtn, { marginTop: 14, backgroundColor: colors.tint }]}
            onPress={handleSavePolicy}
            disabled={savingPolicy}
          >
            {savingPolicy ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.primaryBtnText}>Save Permission Changes</Text>
            )}
          </TouchableOpacity>
        )}
      </View>

      {/* 2. Plugin / OAuth Connection URL */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.iconBox, { backgroundColor: '#10B9811A' }]}>
              <Plug size={18} color="#10B981" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Connect ChatGPT or Claude App</Text>
              <Text style={styles.cardSubtitle}>Uses OAuth login — users sign in directly</Text>
            </View>
          </View>
        </View>

        <Text style={styles.fieldLabel}>Plugin / Remote MCP Server URL</Text>
        <View style={styles.urlBox}>
          <Text selectable style={styles.urlText}>
            {mcpUrl}
          </Text>
          <TouchableOpacity
            style={styles.iconActionBtn}
            onPress={() => handleCopyOrShare('mcp', 'Plugin MCP URL', mcpUrl)}
          >
            {CopyActionIcon('mcp')}
            <Text style={styles.iconActionText}>
              {copiedId === 'mcp' ? 'Done' : Platform.OS === 'web' ? 'Copy' : 'Share'}
            </Text>
          </TouchableOpacity>
        </View>

        {isLocalOrigin && (
          <View style={styles.warningNote}>
            <AlertTriangle size={14} color="#F59E0B" />
            <Text style={styles.warningNoteText}>
              Point EXPO_PUBLIC_API_URL to your HTTPS domain when pasting this URL into ChatGPT or Claude cloud apps.
            </Text>
          </View>
        )}

        {/* Platform Guide Selector */}
        <View style={styles.segmentRow}>
          {(
            [
              { id: 'chatgpt', label: 'ChatGPT' },
              { id: 'claude', label: 'Claude' },
              { id: 'gemini', label: 'Gemini' },
            ] as const
          ).map((tab) => {
            const active = guideTab === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                style={[styles.segmentBtn, active && { backgroundColor: colors.tint }]}
                onPress={() => setGuideTab(tab.id)}
              >
                <Text style={[styles.segmentBtnText, active && { color: '#FFFFFF' }]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.guideBox}>
          {guideTab === 'chatgpt' && (
            <>
              <Text style={styles.guideTitle}>ChatGPT → Plugins → Add ▾</Text>
              <Text style={styles.guideStep}>1. Open ChatGPT → Plugins → Add ▾ → Add custom app / MCP.</Text>
              <Text style={styles.guideStep}>2. Paste the Plugin URL above and select OAuth authentication.</Text>
              <Text style={styles.guideStep}>
                3. When Authorize AI Connector opens, log in with your Tripidio ERP email & password.
              </Text>
            </>
          )}
          {guideTab === 'claude' && (
            <>
              <Text style={styles.guideTitle}>Claude → Settings → Connectors</Text>
              <Text style={styles.guideStep}>1. Open Claude → Settings → Connectors → Add custom connector.</Text>
              <Text style={styles.guideStep}>2. Paste the Remote MCP URL above and click Connect.</Text>
              <Text style={styles.guideStep}>
                3. Approve access in the Tripidio ERP OAuth popup using your ERP credentials.
              </Text>
            </>
          )}
          {guideTab === 'gemini' && (
            <>
              <Text style={styles.guideTitle}>Gemini / OpenAPI Extension</Text>
              <Text style={styles.guideStep}>1. Register this ERP using either the MCP URL above or OpenAPI Schema URL below.</Text>
              <Text style={styles.guideStep}>2. Authenticate using OAuth 2.1 or an API key from Advanced Setup.</Text>
              <View style={[styles.urlBox, { marginTop: 8 }]}>
                <Text selectable style={styles.urlText}>
                  {openApiUrl}
                </Text>
                <TouchableOpacity
                  style={styles.iconActionBtn}
                  onPress={() => handleCopyOrShare('openapi', 'OpenAPI Schema URL', openApiUrl)}
                >
                  {CopyActionIcon('openapi')}
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>

        {/* Optional Static OAuth Client Credentials */}
        <TouchableOpacity
          style={styles.accordionHeader}
          onPress={() => setShowOAuthCredentials((v) => !v)}
        >
          <Text style={styles.accordionTitle}>
            Optional: Generate Static OAuth Client ID & Secret
          </Text>
          {showOAuthCredentials ? (
            <ChevronUp size={18} color={colors.textSecondary} />
          ) : (
            <ChevronDown size={18} color={colors.textSecondary} />
          )}
        </TouchableOpacity>

        {showOAuthCredentials && (
          <View style={styles.accordionBody}>
            <Text style={styles.switchDesc}>
              Only required if ChatGPT or Claude asks you to fill Client ID & Client Secret manually instead of auto-registering.
            </Text>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={handleGenerateOAuthClient}
              disabled={generatingOAuth}
            >
              {generatingOAuth ? (
                <ActivityIndicator size="small" color={colors.tint} />
              ) : (
                <>
                  <KeyRound size={15} color={colors.tint} />
                  <Text style={styles.secondaryBtnText}>Generate Client ID & Secret</Text>
                </>
              )}
            </TouchableOpacity>

            {oauthApp && (
              <View style={styles.secretBox}>
                <Text style={styles.secretHeading}>Copy & store these credentials now:</Text>
                <Text style={styles.fieldLabel}>OAuth Client ID</Text>
                <View style={styles.urlBox}>
                  <Text selectable style={styles.urlText}>
                    {oauthApp.client_id}
                  </Text>
                  <TouchableOpacity
                    style={styles.iconActionBtn}
                    onPress={() => handleCopyOrShare('cid', 'OAuth Client ID', oauthApp.client_id)}
                  >
                    {CopyActionIcon('cid')}
                  </TouchableOpacity>
                </View>

                <Text style={[styles.fieldLabel, { marginTop: 8 }]}>OAuth Client Secret</Text>
                <View style={styles.urlBox}>
                  <Text selectable style={styles.urlText}>
                    {oauthApp.client_secret}
                  </Text>
                  <TouchableOpacity
                    style={styles.iconActionBtn}
                    onPress={() => handleCopyOrShare('csec', 'OAuth Client Secret', oauthApp.client_secret)}
                  >
                    {CopyActionIcon('csec')}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        )}
      </View>

      {/* 3. What Connected AI Can See & Do */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.iconBox, { backgroundColor: '#8B5CF61A' }]}>
              <ShieldCheck size={18} color="#8B5CF6" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>What AI Can See & Do</Text>
              <Text style={styles.cardSubtitle}>
                {policy.allowedScopes.length} of {scopesCatalog.length} permissions enabled
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.presetRow}>
          <TouchableOpacity style={styles.presetChip} onPress={() => applyPreset('minimal')}>
            <Text style={styles.presetChipText}>Minimal</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.presetChip} onPress={() => applyPreset('operations')}>
            <Text style={styles.presetChipText}>Operations (Safe)</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.presetChip} onPress={() => applyPreset('full')}>
            <Text style={styles.presetChipText}>Full Access</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.scopeGroupHeader}>BUSINESS OPERATIONS</Text>
        {operationScopes.map((scope) => {
          const checked = policy.allowedScopes.includes(scope.key);
          return (
            <View key={scope.key} style={styles.scopeRow}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={styles.scopeLabel}>{scope.label}</Text>
                <Text style={styles.scopeDesc}>{scope.description}</Text>
                <Text style={styles.scopeKeyTag}>{scope.key}</Text>
              </View>
              <Switch
                value={checked}
                onValueChange={() => toggleScope(scope.key)}
                trackColor={{ false: colors.border, true: colors.tint }}
                thumbColor="#FFFFFF"
              />
            </View>
          );
        })}

        <Text style={[styles.scopeGroupHeader, { color: '#F59E0B', marginTop: 14 }]}>
          SENSITIVE FINANCIALS, SUPPLIERS & HR
        </Text>
        {sensitiveScopes.map((scope) => {
          const checked = policy.allowedScopes.includes(scope.key);
          return (
            <View key={scope.key} style={styles.scopeRow}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <View style={styles.inlineLabelRow}>
                  <ShieldAlert size={13} color="#F59E0B" />
                  <Text style={styles.scopeLabel}>{scope.label}</Text>
                </View>
                <Text style={styles.scopeDesc}>{scope.description}</Text>
                <Text style={styles.scopeKeyTag}>{scope.key}</Text>
              </View>
              <Switch
                value={checked}
                onValueChange={() => toggleScope(scope.key)}
                trackColor={{ false: colors.border, true: '#F59E0B' }}
                thumbColor="#FFFFFF"
              />
            </View>
          );
        })}

        {actionScopes.length > 0 && (
          <>
            <Text style={[styles.scopeGroupHeader, { color: '#10B981', marginTop: 14 }]}>
              AI WRITE ACTIONS
            </Text>
            {actionScopes.map((scope) => {
              const checked = policy.allowedScopes.includes(scope.key);
              return (
                <View key={scope.key} style={styles.scopeRow}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={styles.scopeLabel}>{scope.label}</Text>
                    <Text style={styles.scopeDesc}>{scope.description}</Text>
                    <Text style={styles.scopeKeyTag}>{scope.key}</Text>
                  </View>
                  <Switch
                    value={checked}
                    onValueChange={() => toggleScope(scope.key)}
                    trackColor={{ false: colors.border, true: '#10B981' }}
                    thumbColor="#FFFFFF"
                  />
                </View>
              );
            })}
          </>
        )}

        <TouchableOpacity
          style={[
            styles.primaryBtn,
            {
              marginTop: 14,
              backgroundColor: hasUnsavedChanges ? colors.tint : colors.background,
              borderWidth: hasUnsavedChanges ? 0 : 1,
              borderColor: colors.border,
            },
          ]}
          onPress={handleSavePolicy}
          disabled={savingPolicy}
        >
          {savingPolicy ? (
            <ActivityIndicator size="small" color={hasUnsavedChanges ? '#FFFFFF' : colors.tint} />
          ) : (
            <Text
              style={[
                styles.primaryBtnText,
                !hasUnsavedChanges && { color: colors.text },
              ]}
            >
              {hasUnsavedChanges ? 'Save AI Visibility Rules' : 'Permissions Up To Date'}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      {/* 4. Connected AI Apps */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.iconBox, { backgroundColor: '#3B82F61A' }]}>
              <Globe size={18} color="#3B82F6" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Connected AI Apps</Text>
              <Text style={styles.cardSubtitle}>
                {tokens.length === 0
                  ? 'No ChatGPT, Claude, or API connections yet'
                  : `${tokens.filter((t) => t.isActive).length} active connection(s)`}
              </Text>
            </View>
          </View>
          <TouchableOpacity onPress={() => fetchConnectors(true)} style={styles.refreshBtn}>
            <RefreshCw size={16} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {tokens.length === 0 ? (
          <Text style={styles.emptyText}>
            When you connect Tripidio inside ChatGPT Plugins or Claude Connectors, each authorized connection will appear here so you can pause or revoke it anytime.
          </Text>
        ) : (
          tokens.map((tok) => {
            const busy = busyTokenId === tok.id;
            const isOAuth = tok.tokenType === 'OAUTH';
            return (
              <View key={tok.id} style={styles.tokenCard}>
                <View style={styles.tokenTopRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.tokenName}>{tok.name}</Text>
                    <View style={styles.badgeRow}>
                      <View style={[styles.miniBadge, { backgroundColor: colors.tint + '1A' }]}>
                        <Text style={[styles.miniBadgeText, { color: colors.tint }]}>
                          {tok.platform}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.miniBadge,
                          { backgroundColor: isOAuth ? '#10B9811A' : '#64748B22' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.miniBadgeText,
                            { color: isOAuth ? '#10B981' : colors.textSecondary },
                          ]}
                        >
                          {isOAuth ? 'OAuth Plugin' : 'API Key'}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.miniBadge,
                          { backgroundColor: tok.isActive ? '#10B9811A' : '#EF44441A' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.miniBadgeText,
                            { color: tok.isActive ? '#10B981' : '#EF4444' },
                          ]}
                        >
                          {tok.isActive ? 'ACTIVE' : 'PAUSED'}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>

                <Text style={styles.tokenMeta}>
                  Prefix: {tok.tokenPrefix}… • Last used: {formatShortDate(tok.lastUsedAt)}
                </Text>
                {tok.lastToolUsed && (
                  <Text style={styles.tokenMeta}>Last tool: {tok.lastToolUsed}</Text>
                )}

                <View style={styles.tokenActions}>
                  <TouchableOpacity
                    style={styles.tokenActionBtn}
                    disabled={busy}
                    onPress={() => handleToggleToken(tok)}
                  >
                    {tok.isActive ? (
                      <Pause size={14} color="#F59E0B" />
                    ) : (
                      <Play size={14} color="#10B981" />
                    )}
                    <Text
                      style={[
                        styles.tokenActionText,
                        { color: tok.isActive ? '#F59E0B' : '#10B981' },
                      ]}
                    >
                      {tok.isActive ? 'Pause' : 'Resume'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.tokenActionBtn, { borderColor: colors.danger + '44' }]}
                    disabled={busy}
                    onPress={() => handleRevokeToken(tok)}
                  >
                    <Trash2 size={14} color={colors.danger} />
                    <Text style={[styles.tokenActionText, { color: colors.danger }]}>
                      Disconnect
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </View>

      {/* 5. Recent AI Activity Log */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.iconBox, { backgroundColor: '#10B9811A' }]}>
              <Activity size={18} color="#10B981" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Recent AI Activity</Text>
              <Text style={styles.cardSubtitle}>Every question and action logged here</Text>
            </View>
          </View>
        </View>

        {logs.length === 0 ? (
          <Text style={styles.emptyText}>No AI connector activity recorded yet.</Text>
        ) : (
          logs.slice(0, 15).map((log) => (
            <View key={log.id} style={styles.logRow}>
              <View style={styles.logTop}>
                <Text style={styles.logTool}>{log.toolName}</Text>
                <View
                  style={[
                    styles.miniBadge,
                    { backgroundColor: log.allowed ? '#10B98122' : '#EF444422' },
                  ]}
                >
                  <Text
                    style={[
                      styles.miniBadgeText,
                      { color: log.allowed ? '#10B981' : '#EF4444' },
                    ]}
                  >
                    {log.allowed ? 'ALLOWED' : 'BLOCKED'}
                  </Text>
                </View>
              </View>
              <Text style={styles.logMeta}>
                {(log.platform || 'CUSTOM').toUpperCase()} • Scope: {log.scopeRequired} •{' '}
                {formatShortDate(log.createdAt)}
              </Text>
              {!!log.summary && <Text style={styles.logSummary}>{log.summary}</Text>}
            </View>
          ))
        )}
      </View>

      {/* 6. Collapsed Advanced / Developer API Keys */}
      <View style={styles.card}>
        <TouchableOpacity
          style={[styles.accordionHeader, { marginTop: 0, paddingTop: 0, borderTopWidth: 0 }]}
          onPress={() => setShowDeveloper((v) => !v)}
        >
          <View style={styles.inlineLabelRow}>
            <Terminal size={16} color={colors.textSecondary} />
            <Text style={styles.accordionTitle}>Advanced / Developer Fallback (API Keys)</Text>
          </View>
          {showDeveloper ? (
            <ChevronUp size={18} color={colors.textSecondary} />
          ) : (
            <ChevronDown size={18} color={colors.textSecondary} />
          )}
        </TouchableOpacity>

        {showDeveloper && (
          <View style={styles.accordionBody}>
            <Text style={styles.switchDesc}>
              For Custom GPT OpenAPI schemas or scripts that require a static Bearer key instead of ChatGPT/Claude OAuth plugins.
            </Text>

            <Text style={[styles.fieldLabel, { marginTop: 12 }]}>Platform</Text>
            <View style={styles.segmentRow}>
              {(['CHATGPT', 'CLAUDE', 'GEMINI', 'CUSTOM'] as const).map((plat) => {
                const active = keyPlatform === plat;
                return (
                  <TouchableOpacity
                    key={plat}
                    style={[styles.segmentBtn, active && { backgroundColor: colors.tint }]}
                    onPress={() => setKeyPlatform(plat)}
                  >
                    <Text style={[styles.segmentBtnText, active && { color: '#FFFFFF' }]}>
                      {plat}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.fieldLabel}>Key Name</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g., Founder Custom GPT"
              placeholderTextColor={colors.textSecondary}
              value={keyName}
              onChangeText={setKeyName}
            />

            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={handleCreateApiKey}
              disabled={creatingKey}
            >
              {creatingKey ? (
                <ActivityIndicator size="small" color={colors.tint} />
              ) : (
                <>
                  <Plus size={16} color={colors.tint} />
                  <Text style={styles.secondaryBtnText}>Create API Key</Text>
                </>
              )}
            </TouchableOpacity>

            {newlyCreatedKey && (
              <View style={styles.secretBox}>
                <Text style={styles.secretHeading}>
                  Save this secret API key now (shown once):
                </Text>
                <View style={styles.urlBox}>
                  <Text selectable style={styles.urlText}>
                    {newlyCreatedKey}
                  </Text>
                  <TouchableOpacity
                    style={styles.iconActionBtn}
                    onPress={() => handleCopyOrShare('apikey', 'ERP AI API Key', newlyCreatedKey)}
                  >
                    {CopyActionIcon('apikey')}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const getStyles = (colors: any) =>
  StyleSheet.create({
    scroll: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollContent: {
      padding: 16,
      paddingBottom: 110,
      gap: 14,
    },
    loadingWrap: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.background,
      padding: 24,
      gap: 10,
    },
    loadingText: {
      color: colors.textSecondary,
      fontSize: 14,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 16,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 14,
      gap: 10,
    },
    cardTitleGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: 10,
    },
    iconBox: {
      width: 36,
      height: 36,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    cardSubtitle: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 1,
    },
    statusPill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
    },
    statusPillText: {
      fontSize: 11,
      fontWeight: '700',
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 4,
    },
    switchTextWrap: {
      flex: 1,
    },
    inlineLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    switchLabel: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
      flexShrink: 1,
    },
    switchDesc: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 3,
      lineHeight: 17,
    },
    divider: {
      height: 1,
      backgroundColor: colors.border,
      marginVertical: 12,
    },
    primaryBtn: {
      height: 44,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 16,
    },
    primaryBtnText: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '700',
    },
    secondaryBtn: {
      height: 42,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.tint + '55',
      backgroundColor: colors.tint + '12',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 14,
    },
    secondaryBtnText: {
      color: colors.tint,
      fontSize: 13,
      fontWeight: '700',
    },
    fieldLabel: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
      marginBottom: 6,
    },
    urlBox: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 10,
    },
    urlText: {
      flex: 1,
      fontSize: 12,
      color: colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    iconActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: 8,
      backgroundColor: colors.tint + '14',
    },
    iconActionText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.tint,
    },
    warningNote: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      marginTop: 10,
      padding: 10,
      borderRadius: 10,
      backgroundColor: '#F59E0B15',
      borderWidth: 1,
      borderColor: '#F59E0B40',
    },
    warningNoteText: {
      flex: 1,
      fontSize: 11,
      color: '#F59E0B',
      lineHeight: 16,
    },
    segmentRow: {
      flexDirection: 'row',
      backgroundColor: colors.background,
      borderRadius: 10,
      padding: 4,
      marginTop: 12,
      marginBottom: 10,
      gap: 4,
      borderWidth: 1,
      borderColor: colors.border,
    },
    segmentBtn: {
      flex: 1,
      paddingVertical: 8,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    segmentBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    guideBox: {
      backgroundColor: colors.background,
      borderRadius: 10,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 5,
    },
    guideTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 2,
    },
    guideStep: {
      fontSize: 12,
      color: colors.textSecondary,
      lineHeight: 18,
    },
    accordionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 14,
      paddingTop: 12,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    accordionTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    accordionBody: {
      marginTop: 10,
    },
    secretBox: {
      marginTop: 12,
      padding: 12,
      borderRadius: 10,
      backgroundColor: '#10B98114',
      borderWidth: 1,
      borderColor: '#10B98144',
    },
    secretHeading: {
      fontSize: 12,
      fontWeight: '700',
      color: '#10B981',
      marginBottom: 8,
    },
    presetRow: {
      flexDirection: 'row',
      gap: 8,
      marginBottom: 12,
      flexWrap: 'wrap',
    },
    presetChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
    },
    presetChipText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.text,
    },
    scopeGroupHeader: {
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.6,
      color: colors.textSecondary,
      marginBottom: 6,
      marginTop: 4,
    },
    scopeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border + '66',
    },
    scopeLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.text,
      flexShrink: 1,
    },
    scopeDesc: {
      fontSize: 11,
      color: colors.textSecondary,
      marginTop: 2,
      lineHeight: 16,
    },
    scopeKeyTag: {
      fontSize: 10,
      color: colors.tint,
      marginTop: 4,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    refreshBtn: {
      padding: 6,
      borderRadius: 8,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
    },
    emptyText: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 19,
    },
    tokenCard: {
      backgroundColor: colors.background,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: 10,
    },
    tokenTopRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
    },
    tokenName: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.text,
    },
    badgeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: 6,
    },
    miniBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
    },
    miniBadgeText: {
      fontSize: 10,
      fontWeight: '700',
    },
    tokenMeta: {
      fontSize: 11,
      color: colors.textSecondary,
      marginTop: 6,
    },
    tokenActions: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 10,
    },
    tokenActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    tokenActionText: {
      fontSize: 12,
      fontWeight: '600',
    },
    logRow: {
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border + '66',
    },
    logTop: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 8,
    },
    logTool: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    logMeta: {
      fontSize: 11,
      color: colors.textSecondary,
      marginTop: 3,
    },
    logSummary: {
      fontSize: 12,
      color: colors.text,
      marginTop: 4,
    },
    input: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14,
      color: colors.text,
    },
  });
