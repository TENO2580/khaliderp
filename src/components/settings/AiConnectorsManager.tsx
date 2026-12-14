'use client';

import React, { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  Copy,
  Key,
  Loader2,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';

interface ScopeDef {
  key: string;
  label: string;
  description: string;
  category: 'operations' | 'sensitive' | 'actions';
  defaultEnabled: boolean;
}

interface PolicyState {
  id: string;
  isEnabled: boolean;
  allowedScopes: string[];
  hideSensitiveFields: boolean;
}

interface ConnectorToken {
  id: string;
  name: string;
  platform: string;
  tokenType: string;
  tokenPrefix: string;
  clientOrigin: string | null;
  allowedScopes: string[] | null;
  isActive: boolean;
  lastUsedAt: string | null;
  lastToolUsed: string | null;
  createdAt: string;
  revokedAt: string | null;
  user?: { name: string; email: string };
}

interface ConnectorLog {
  id: string;
  platform: string | null;
  toolName: string;
  scopeRequired: string;
  allowed: boolean;
  summary: string | null;
  createdAt: string;
  token?: { name: string; tokenPrefix: string } | null;
}

interface CreatedOAuthApp {
  client_id: string;
  client_secret?: string;
  client_name: string;
  redirect_uris: string[];
}

export default function AiConnectorsManager() {
  const [policy, setPolicy] = useState<PolicyState | null>(null);
  const [savedPolicy, setSavedPolicy] = useState<PolicyState | null>(null);
  const [scopesCatalog, setScopesCatalog] = useState<ScopeDef[]>([]);
  const [tokens, setTokens] = useState<ConnectorToken[]>([]);
  const [logs, setLogs] = useState<ConnectorLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [guideTab, setGuideTab] = useState<'chatgpt' | 'claude' | 'gemini'>('chatgpt');
  const [origin, setOrigin] = useState('https://your-erp-domain.vercel.app');

  // Optional pre-registered OAuth App credentials (for ChatGPT/Claude "Advanced OAuth Settings" if needed)
  const [showOAuthCreds, setShowOAuthCreds] = useState(false);
  const [creatingOAuthApp, setCreatingOAuthApp] = useState(false);
  const [createdOAuthApp, setCreatedOAuthApp] = useState<CreatedOAuthApp | null>(null);

  // Collapsed Advanced Developer API Keys (optional fallback)
  const [showDeveloperSection, setShowDeveloperSection] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyPlatform, setNewKeyPlatform] = useState<'CHATGPT' | 'CLAUDE' | 'GEMINI' | 'CUSTOM'>('CHATGPT');
  const [useCustomScopesForKey, setUseCustomScopesForKey] = useState(false);
  const [customKeyScopes, setCustomKeyScopes] = useState<string[]>([]);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
    }
    fetchConnectorsData();
  }, []);

  const fetchConnectorsData = async () => {
    setLoading(true);
    try {
      const res = await api.get('/settings/connectors');
      const data = res.data.data;
      setPolicy(data.policy);
      setSavedPolicy(data.policy);
      setScopesCatalog(data.scopesCatalog || []);
      setTokens(data.tokens || []);
      setLogs(data.logs || []);
      setCustomKeyScopes(data.policy?.allowedScopes || []);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to load AI connector settings');
    } finally {
      setLoading(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Clipboard copy failed');
    }
  };

  const toggleScope = (key: string) => {
    if (!policy) return;
    const exists = policy.allowedScopes.includes(key);
    setPolicy({
      ...policy,
      allowedScopes: exists
        ? policy.allowedScopes.filter((s) => s !== key)
        : [...policy.allowedScopes, key],
    });
  };

  const handleSavePolicy = async () => {
    if (!policy) return;
    setSaving(true);
    try {
      const res = await api.put('/settings/connectors', {
        isEnabled: policy.isEnabled,
        hideSensitiveFields: policy.hideSensitiveFields,
        allowedScopes: policy.allowedScopes,
      });
      setPolicy(res.data.data);
      setSavedPolicy(res.data.data);
      toast.success('AI Connector permissions saved!');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to save connector permissions');
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateOAuthApp = async () => {
    setCreatingOAuthApp(true);
    try {
      const res = await api.post('/settings/connectors', {
        type: 'OAUTH_CLIENT',
        name: 'ChatGPT & Claude Plugin Connector',
      });
      setCreatedOAuthApp(res.data.data.oauthApp);
      setShowOAuthCreds(true);
      toast.success('Plugin OAuth Client ID & Secret generated!');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to create OAuth Client credentials');
    } finally {
      setCreatingOAuthApp(false);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) {
      toast.error('Please enter a label for this key');
      return;
    }
    setCreatingKey(true);
    try {
      const res = await api.post('/settings/connectors', {
        name: newKeyName.trim(),
        platform: newKeyPlatform,
        allowedScopes: useCustomScopesForKey ? customKeyScopes : undefined,
      });
      setRevealedKey(res.data.data.plainTextKey);
      setShowKeyForm(false);
      setNewKeyName('');
      toast.success('Key generated! Copy it now.');
      fetchConnectorsData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to generate key');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleToggleToken = async (tok: ConnectorToken) => {
    try {
      await api.patch(`/settings/connectors/tokens/${tok.id}`, { isActive: !tok.isActive });
      toast.success(tok.isActive ? 'Connection paused' : 'Connection active');
      fetchConnectorsData();
    } catch {
      toast.error('Failed to update connection state');
    }
  };

  const handleRevokeToken = async (tok: ConnectorToken) => {
    if (!confirm(`Disconnect "${tok.name}"? The AI app will immediately lose access.`)) return;
    try {
      await api.delete(`/settings/connectors/tokens/${tok.id}`);
      toast.success('AI app disconnected');
      fetchConnectorsData();
    } catch {
      toast.error('Failed to disconnect app');
    }
  };

  if (loading || !policy) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
      </div>
    );
  }

  const isDirty =
    savedPolicy !== null &&
    (policy.isEnabled !== savedPolicy.isEnabled ||
      policy.hideSensitiveFields !== savedPolicy.hideSensitiveFields ||
      JSON.stringify([...policy.allowedScopes].sort()) !==
        JSON.stringify([...savedPolicy.allowedScopes].sort()));

  const connectorUrl = `${origin}/api/mcp`;
  const openapiUrl = `${origin}/api/connector/openapi.json`;

  const groupedScopes = {
    operations: scopesCatalog.filter((s) => s.category === 'operations'),
    sensitive: scopesCatalog.filter((s) => s.category === 'sensitive'),
    actions: scopesCatalog.filter((s) => s.category === 'actions'),
  };

  const activeTokens = tokens.filter((t) => !t.revokedAt);

  return (
    <div className="space-y-6">
      {/* Header + Master Switches */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Plug className="h-5 w-5 text-emerald-500" />
              AI Plugins &amp; App Connectors (ChatGPT, Claude &amp; Gemini)
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">
              Connect Tripidio ERP inside ChatGPT Plugins or Claude Connectors using OAuth sign-in, and control what data AI can see.
            </p>
          </div>
          <button
            onClick={handleSavePolicy}
            disabled={saving || !isDirty}
            className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all ${
              isDirty
                ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm'
                : 'bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500 cursor-not-allowed'
            }`}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isDirty ? 'Save Permissions' : 'Permissions Saved'}
          </button>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <label className="flex items-start justify-between gap-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4 cursor-pointer hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
            <div>
              <div className="text-sm font-semibold text-gray-900 dark:text-white">
                Enable AI App Connectors
              </div>
              <div className="text-xs text-gray-500 mt-0.5">
                Allow ChatGPT, Claude, and Gemini plugins to connect with your Tripidio login.
              </div>
            </div>
            <input
              type="checkbox"
              checked={policy.isEnabled}
              onChange={(e) => setPolicy({ ...policy, isEnabled: e.target.checked })}
              className="mt-1 h-4 w-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4 cursor-pointer hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
            <div>
              <div className="text-sm font-semibold text-gray-900 dark:text-white flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-amber-500" />
                Mask Employee Salaries &amp; Customer Phones
              </div>
              <div className="text-xs text-gray-500 mt-0.5">
                Hide personal phone numbers and staff salary figures even if those modules are enabled.
              </div>
            </div>
            <input
              type="checkbox"
              checked={policy.hideSensitiveFields}
              onChange={(e) => setPolicy({ ...policy, hideSensitiveFields: e.target.checked })}
              className="mt-1 h-4 w-4 accent-emerald-600"
            />
          </label>
        </div>
      </div>

      {/* Connect Plugin / App Guide (No API Key Required) */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
        <div>
          <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-500" />
            Connect Inside ChatGPT, Claude or Gemini (OAuth App Login)
          </h3>
          <p className="text-xs text-gray-500">
            No API key needed — copy this Connector URL into ChatGPT Plugins or Claude Connectors, then sign in on the Tripidio Authorize popup.
          </p>
        </div>

        {/* Single Prominent Plugin Connector URL */}
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-50/50 dark:bg-emerald-950/20 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Tripidio Plugin / Connector URL
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <code className="text-xs sm:text-sm font-mono font-semibold text-gray-900 dark:text-white break-all">
              {connectorUrl}
            </code>
            <button
              type="button"
              onClick={() => copyText(connectorUrl, 'Plugin Connector URL')}
              className="shrink-0 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 flex items-center gap-1.5 shadow-sm"
            >
              <Copy className="h-3.5 w-3.5" /> Copy URL
            </button>
          </div>
        </div>

        {/* Platform Switcher */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 dark:border-gray-800 pb-3">
          {(['chatgpt', 'claude', 'gemini'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setGuideTab(tab)}
              className={`rounded-xl px-4 py-1.5 text-xs font-semibold capitalize transition-colors ${
                guideTab === tab
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'
              }`}
            >
              {tab === 'chatgpt' ? 'ChatGPT (Plugins)' : tab === 'claude' ? 'Claude (Connectors)' : 'Gemini'}
            </button>
          ))}
        </div>

        {guideTab === 'chatgpt' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2.5 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              How to connect in ChatGPT (Plugins → Add):
            </div>
            <ol className="list-decimal pl-5 space-y-1.5">
              <li>
                Open <strong>ChatGPT</strong> → click <strong>Plugins</strong> in the left sidebar → click <strong>Add ▾</strong> (top right) → select <strong>Add custom MCP server / App</strong>.
              </li>
              <li>
                Enter Name: <strong>Tripidio ERP</strong> and paste the URL: <code className="font-mono text-emerald-600 dark:text-emerald-400">{connectorUrl}</code>.
              </li>
              <li>
                Set Authentication to <strong>OAuth</strong> and click Create / Connect.
              </li>
              <li>
                Tripidio opens <strong>Authorize AI Connector</strong> showing your permitted modules from Settings — enter your Tripidio Email &amp; Password and click <strong>Sign In &amp; Connect</strong>.
              </li>
            </ol>
          </div>
        )}

        {guideTab === 'claude' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2.5 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              How to connect in Claude (Custom Connector):
            </div>
            <ol className="list-decimal pl-5 space-y-1.5">
              <li>
                Open <strong>Claude</strong> → go to <strong>Settings → Connectors</strong> → click <strong>Add custom connector</strong>.
              </li>
              <li>
                Enter Name: <strong>Tripidio ERP</strong> and paste <code className="font-mono text-emerald-600 dark:text-emerald-400">{connectorUrl}</code> as the Remote MCP Server URL.
              </li>
              <li>
                Click <strong>Add / Connect</strong> → Tripidio&apos;s <strong>Authorize AI Connector</strong> login popup opens automatically showing your active Settings scopes.
              </li>
            </ol>
          </div>
        )}

        {guideTab === 'gemini' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              How to connect in Gemini:
            </div>
            <ol className="list-decimal pl-5 space-y-1.5">
              <li>
                Open <strong>Gemini → Connected Apps / Extensions</strong> (or Gemini CLI MCP settings) and add Remote MCP URL <code className="font-mono text-emerald-600 dark:text-emerald-400">{connectorUrl}</code>.
              </li>
              <li>
                Sign in with OAuth on Tripidio&apos;s <strong>Authorize AI Connector</strong> screen.
              </li>
            </ol>
          </div>
        )}

        {/* Optional Pre-Registered OAuth Client ID & Secret helper */}
        <div className="border-t border-gray-100 dark:border-gray-800 pt-3">
          <button
            type="button"
            onClick={() => setShowOAuthCreds((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showOAuthCreds ? 'rotate-180' : ''}`} />
            Did ChatGPT or Claude ask you for a Client ID &amp; Client Secret? (Optional)
          </button>

          {showOAuthCreds && (
            <div className="mt-3 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950 p-4 space-y-3 text-xs">
              <p className="text-gray-600 dark:text-gray-300">
                Most ChatGPT &amp; Claude apps register automatically without a Client ID. Only if the app&apos;s &ldquo;Advanced OAuth Settings&rdquo; asks you to enter a <strong>Client ID</strong> and <strong>Client Secret</strong>, generate a pair here:
              </p>
              <button
                type="button"
                onClick={handleGenerateOAuthApp}
                disabled={creatingOAuthApp}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 px-3.5 py-2 text-xs font-semibold hover:opacity-90"
              >
                {creatingOAuthApp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Generate OAuth Client ID &amp; Secret
              </button>

              {createdOAuthApp && (
                <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-950/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-gray-700 dark:text-gray-300">Client ID: </span>
                      <code className="font-mono text-gray-900 dark:text-white">{createdOAuthApp.client_id}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(createdOAuthApp.client_id, 'OAuth Client ID')}
                      className="rounded px-2 py-1 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-[11px]"
                    >
                      Copy
                    </button>
                  </div>
                  {createdOAuthApp.client_secret && (
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-gray-700 dark:text-gray-300">Client Secret: </span>
                        <code className="font-mono text-gray-900 dark:text-white">{createdOAuthApp.client_secret}</code>
                      </div>
                      <button
                        type="button"
                        onClick={() => copyText(createdOAuthApp.client_secret!, 'OAuth Client Secret')}
                        className="rounded px-2 py-1 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-[11px]"
                      >
                        Copy
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* What AI Can See Scope Matrix */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Shield className="h-4 w-4 text-blue-500" />
              What Connected AI Can See &amp; Do
            </h3>
            <p className="text-xs text-gray-500">
              Shown directly on the &ldquo;Authorize AI Connector&rdquo; popup when ChatGPT or Claude connects, and enforced live on every query.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            <Check className="h-3.5 w-3.5" />
            {policy.allowedScopes.length} of {scopesCatalog.length} enabled
          </span>
        </div>

        {/* Operations */}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2.5">
            Operations &amp; Catalog
          </h4>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {groupedScopes.operations.map((scope) => {
              const checked = policy.allowedScopes.includes(scope.key);
              return (
                <button
                  key={scope.key}
                  type="button"
                  onClick={() => toggleScope(scope.key)}
                  className={`text-left rounded-xl border p-3.5 transition-all flex items-start gap-3 ${
                    checked
                      ? 'border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20'
                      : 'border-gray-200 dark:border-gray-800 opacity-75 hover:opacity-100'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                      checked
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'border-gray-300 dark:border-gray-700'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-gray-900 dark:text-white">
                      {scope.label}
                    </div>
                    <div className="text-[11px] text-gray-500 mt-0.5">{scope.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Sensitive Financials & HR */}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-500 mb-2.5">
            Sensitive Costs, Financials &amp; HR
          </h4>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {groupedScopes.sensitive.map((scope) => {
              const checked = policy.allowedScopes.includes(scope.key);
              return (
                <button
                  key={scope.key}
                  type="button"
                  onClick={() => toggleScope(scope.key)}
                  className={`text-left rounded-xl border p-3.5 transition-all flex items-start gap-3 ${
                    checked
                      ? 'border-amber-500/50 bg-amber-50/60 dark:bg-amber-950/20'
                      : 'border-gray-200 dark:border-gray-800 opacity-75 hover:opacity-100'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                      checked
                        ? 'bg-amber-600 border-amber-600 text-white'
                        : 'border-gray-300 dark:border-gray-700'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-gray-900 dark:text-white">
                      {scope.label}
                    </div>
                    <div className="text-[11px] text-gray-500 mt-0.5">{scope.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Write Actions */}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-purple-500 mb-2.5">
            AI Write Actions
          </h4>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {groupedScopes.actions.map((scope) => {
              const checked = policy.allowedScopes.includes(scope.key);
              return (
                <button
                  key={scope.key}
                  type="button"
                  onClick={() => toggleScope(scope.key)}
                  className={`text-left rounded-xl border p-3.5 transition-all flex items-start gap-3 ${
                    checked
                      ? 'border-purple-500/50 bg-purple-50/60 dark:bg-purple-950/20'
                      : 'border-gray-200 dark:border-gray-800 opacity-75 hover:opacity-100'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                      checked
                        ? 'bg-purple-600 border-purple-600 text-white'
                        : 'border-gray-300 dark:border-gray-700'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-gray-900 dark:text-white">
                      {scope.label}
                    </div>
                    <div className="text-[11px] text-gray-500 mt-0.5">{scope.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Connected AI Apps & Sessions */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Plug className="h-4 w-4 text-emerald-500" />
              Connected AI Apps
            </h3>
            <p className="text-xs text-gray-500">
              Every ChatGPT, Claude, or Gemini session authorized for your ERP. Pause or disconnect anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={fetchConnectorsData}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-200 dark:border-gray-800 px-2.5 py-1 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 dark:bg-gray-950 uppercase font-semibold text-gray-500">
              <tr>
                <th className="p-3">Connected App</th>
                <th className="p-3">Auth</th>
                <th className="p-3">Visibility</th>
                <th className="p-3">Last Used</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {activeTokens.map((tok) => (
                <tr key={tok.id} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/30">
                  <td className="p-3">
                    <div className="font-semibold text-gray-900 dark:text-white">{tok.name}</div>
                    <div className="text-[11px] text-gray-500">
                      {tok.clientOrigin || tok.platform}
                    </div>
                  </td>
                  <td className="p-3">
                    <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                      {tok.platform} • {tok.tokenType === 'OAUTH' ? 'OAuth Login' : 'Key'}
                    </span>
                  </td>
                  <td className="p-3 text-gray-600 dark:text-gray-300">
                    {Array.isArray(tok.allowedScopes)
                      ? `Custom (${tok.allowedScopes.length})`
                      : 'Follows Settings'}
                  </td>
                  <td className="p-3 text-gray-500">
                    {tok.lastUsedAt
                      ? `${new Date(tok.lastUsedAt).toLocaleString()} (${tok.lastToolUsed || 'Connected'})`
                      : 'Ready'}
                  </td>
                  <td className="p-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleToken(tok)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                          tok.isActive
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : 'bg-gray-200 text-gray-600 dark:bg-gray-800 dark:text-gray-400'
                        }`}
                      >
                        {tok.isActive ? 'Active' : 'Paused'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRevokeToken(tok)}
                        className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        title="Disconnect"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {activeTokens.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-gray-500">
                    No AI apps connected yet. Copy the Plugin URL above and sign in from ChatGPT or Claude.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Access Audit Logs */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-500" />
            Recent AI Activity Log
          </h3>
        </div>

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 dark:bg-gray-950 uppercase font-semibold text-gray-500">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">AI App</th>
                <th className="p-3">Data Viewed</th>
                <th className="p-3">Status</th>
                <th className="p-3">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="p-3 text-gray-500 whitespace-nowrap">
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                  <td className="p-3 font-medium text-gray-800 dark:text-gray-200">
                    {log.platform || log.token?.name || 'AI'}
                  </td>
                  <td className="p-3 font-mono text-[11px] text-blue-600 dark:text-blue-400">
                    {log.toolName}
                  </td>
                  <td className="p-3">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        log.allowed
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                      }`}
                    >
                      {log.allowed ? 'ALLOWED' : 'BLOCKED'}
                    </span>
                  </td>
                  <td className="p-3 text-gray-600 dark:text-gray-400">{log.summary}</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-gray-500">
                    No AI connector queries recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Collapsed Advanced Developer Options (Hidden by default) */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-4 sm:p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <button
          type="button"
          onClick={() => setShowDeveloperSection((v) => !v)}
          className="flex w-full items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
        >
          <span className="flex items-center gap-2">
            <Key className="h-3.5 w-3.5" />
            Advanced / Developer Fallback (Optional Manual Key or OpenAPI for Custom GPT Actions)
          </span>
          <ChevronDown className={`h-4 w-4 transition-transform ${showDeveloperSection ? 'rotate-180' : ''}`} />
        </button>

        {showDeveloperSection && (
          <div className="mt-4 space-y-4 border-t border-gray-100 dark:border-gray-800 pt-4 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-950 p-3">
              <div>
                <div className="font-semibold text-gray-700 dark:text-gray-300">OpenAPI 3.1 Schema URL</div>
                <code className="font-mono text-emerald-600 dark:text-emerald-400 break-all">{openapiUrl}</code>
              </div>
              <button
                type="button"
                onClick={() => copyText(openapiUrl, 'OpenAPI Schema URL')}
                className="shrink-0 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 font-medium"
              >
                Copy Schema URL
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowKeyForm((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" /> Generate Manual Key
              </button>
            </div>

            {revealedKey && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 p-3 space-y-2">
                <div className="font-bold text-emerald-800 dark:text-emerald-300">
                  Copy this key now — it will not be shown again:
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-gray-950 px-3 py-2 border border-emerald-200 dark:border-emerald-800">
                  <code className="font-mono break-all">{revealedKey}</code>
                  <button
                    type="button"
                    onClick={() => copyText(revealedKey, 'Key')}
                    className="shrink-0 rounded bg-emerald-600 px-2.5 py-1 text-white font-semibold"
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            {showKeyForm && (
              <form onSubmit={handleCreateKey} className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    required
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="Label (e.g. Custom GPT Action)"
                    className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2"
                  />
                  <select
                    value={newKeyPlatform}
                    onChange={(e) => setNewKeyPlatform(e.target.value as any)}
                    className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2"
                  >
                    <option value="CHATGPT">ChatGPT</option>
                    <option value="CLAUDE">Claude</option>
                    <option value="GEMINI">Gemini</option>
                    <option value="CUSTOM">Custom</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useCustomScopesForKey}
                    onChange={(e) => setUseCustomScopesForKey(e.target.checked)}
                  />
                  Limit this key to specific scopes (default follows Settings)
                </label>
                {useCustomScopesForKey && (
                  <div className="flex flex-wrap gap-1.5">
                    {scopesCatalog.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        onClick={() =>
                          setCustomKeyScopes((prev) =>
                            prev.includes(s.key) ? prev.filter((k) => k !== s.key) : [...prev, s.key]
                          )
                        }
                        className={`rounded-lg px-2 py-1 border ${
                          customKeyScopes.includes(s.key)
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'border-gray-200 dark:border-gray-700'
                        }`}
                      >
                        {s.key}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowKeyForm(false)} className="px-3 py-1.5 rounded-lg">
                    Cancel
                  </button>
                  <button type="submit" disabled={creatingKey} className="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white font-semibold">
                    {creatingKey ? 'Generating...' : 'Create Key'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
