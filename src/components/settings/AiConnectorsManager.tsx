'use client';

import React, { useEffect, useState } from 'react';
import {
  Activity,
  Check,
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

export default function AiConnectorsManager() {
  const [policy, setPolicy] = useState<PolicyState | null>(null);
  const [savedPolicy, setSavedPolicy] = useState<PolicyState | null>(null);
  const [scopesCatalog, setScopesCatalog] = useState<ScopeDef[]>([]);
  const [tokens, setTokens] = useState<ConnectorToken[]>([]);
  const [logs, setLogs] = useState<ConnectorLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [guideTab, setGuideTab] = useState<'claude' | 'chatgpt' | 'gemini'>('claude');
  const [origin, setOrigin] = useState('https://your-erp-domain.vercel.app');

  // Create API Key Form State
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
      toast.success(`${label} copied to clipboard`);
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
      toast.success('AI connector permissions saved!');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to save connector permissions');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) {
      toast.error('Please enter a name for this key');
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
      toast.success('API Key generated! Copy it now — it will not be shown again.');
      fetchConnectorsData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to generate API key');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleToggleToken = async (tok: ConnectorToken) => {
    try {
      await api.patch(`/settings/connectors/tokens/${tok.id}`, { isActive: !tok.isActive });
      toast.success(tok.isActive ? 'Connector paused' : 'Connector re-enabled');
      fetchConnectorsData();
    } catch {
      toast.error('Failed to update connector state');
    }
  };

  const handleRevokeToken = async (tok: ConnectorToken) => {
    if (!confirm(`Revoke "${tok.name}" permanently? Any AI using it will lose access immediately.`)) return;
    try {
      await api.delete(`/settings/connectors/tokens/${tok.id}`);
      toast.success('Connector access revoked');
      fetchConnectorsData();
    } catch {
      toast.error('Failed to revoke connector');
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

  const mcpUrl = `${origin}/api/mcp`;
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
              External AI Connectors (ChatGPT, Claude &amp; Gemini)
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">
              Control what AI assistants can see and connect your ERP via OAuth 2.1 MCP or OpenAPI Keys.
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
                Enable AI Connectors
              </div>
              <div className="text-xs text-gray-500 mt-0.5">
                Master switch for ChatGPT, Claude, and Gemini OAuth &amp; API Key access.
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
                Extra safeguard hiding personal phone numbers and salary values even if those modules are enabled.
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

      {/* What AI Can See Scope Matrix */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Shield className="h-4 w-4 text-blue-500" />
              What Connected AI Can See &amp; Do
            </h3>
            <p className="text-xs text-gray-500">
              Shown directly on the &ldquo;Authorize AI Connector&rdquo; screen and enforced live on every AI request.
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

      {/* Platform Setup Endpoints & Guide */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
        <div>
          <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-purple-500" />
            Connect ChatGPT, Claude or Gemini
          </h3>
          <p className="text-xs text-gray-500">
            Copy your Remote MCP Connector URL (OAuth 2.1) or OpenAPI Schema URL (API Key).
          </p>
        </div>

        {/* Copy URLs */}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950 p-3.5">
            <div className="text-[11px] font-semibold uppercase text-gray-500">
              MCP Connector URL (OAuth 2.1 — Claude / ChatGPT / Gemini)
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <code className="text-xs font-mono text-blue-600 dark:text-blue-400 truncate">
                {mcpUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText(mcpUrl, 'MCP Connector URL')}
                className="shrink-0 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-2.5 py-1 text-xs font-medium hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center gap-1"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950 p-3.5">
            <div className="text-[11px] font-semibold uppercase text-gray-500">
              OpenAPI 3.1 Schema URL (Custom GPT Actions / Gemini API)
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <code className="text-xs font-mono text-emerald-600 dark:text-emerald-400 truncate">
                {openapiUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText(openapiUrl, 'OpenAPI Schema URL')}
                className="shrink-0 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-2.5 py-1 text-xs font-medium hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center gap-1"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
            </div>
          </div>
        </div>

        {/* Platform Switcher */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 dark:border-gray-800 pb-3">
          {(['claude', 'chatgpt', 'gemini'] as const).map((tab) => (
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
              {tab === 'chatgpt' ? 'ChatGPT' : tab === 'claude' ? 'Claude' : 'Gemini'}
            </button>
          ))}
        </div>

        {guideTab === 'claude' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              Claude Web / Claude Desktop Custom Connector (OAuth 2.1):
            </div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>Open Claude → Settings → Connectors → <strong>Add custom connector</strong>.</li>
              <li>Paste <code className="font-mono text-blue-600 dark:text-blue-400">{mcpUrl}</code> as the Remote MCP Server URL.</li>
              <li>Click <strong>Connect</strong> — Tripidio&apos;s &ldquo;Authorize AI Connector&rdquo; popup opens showing your Settings permissions. Sign in once!</li>
            </ol>
            <div className="pt-2 font-semibold text-gray-900 dark:text-white">
              Or Claude Code / Desktop JSON Config (with API Key below):
            </div>
            <pre className="overflow-x-auto rounded-lg bg-gray-900 text-gray-100 p-3 text-[11px]">
{JSON.stringify(
  {
    mcpServers: {
      'tripidio-erp': {
        type: 'http',
        url: mcpUrl,
        headers: { Authorization: 'Bearer YOUR_TRIPIDIO_API_KEY' },
      },
    },
  },
  null,
  2
)}
            </pre>
          </div>
        )}

        {guideTab === 'chatgpt' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              Option A — ChatGPT Apps / MCP Connector (OAuth 2.1):
            </div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>Open ChatGPT → Settings → Apps &amp; Connectors (Developer / Workspace) → <strong>Create Connector</strong>.</li>
              <li>Enter MCP Server URL: <code className="font-mono text-blue-600 dark:text-blue-400">{mcpUrl}</code> and leave auth on OAuth.</li>
              <li>Approve via Tripidio&apos;s &ldquo;Authorize AI Connector&rdquo; popup.</li>
            </ol>
            <div className="pt-2 font-semibold text-gray-900 dark:text-white">
              Option B — Custom GPT Actions (No OAuth required):
            </div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>Create a Custom GPT → Configure → Actions → <strong>Import from URL</strong>.</li>
              <li>Paste <code className="font-mono text-emerald-600 dark:text-emerald-400">{openapiUrl}</code>.</li>
              <li>Set Authentication to <strong>API Key → Bearer</strong> and paste a key generated below.</li>
            </ol>
          </div>
        )}

        {guideTab === 'gemini' && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200 dark:border-gray-800 p-4 text-xs space-y-2 text-gray-600 dark:text-gray-300">
            <div className="font-semibold text-gray-900 dark:text-white">
              Gemini Web / Gemini CLI / Antigravity MCP:
            </div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>In Gemini Connected Apps or Gemini CLI (<code className="font-mono">settings.json</code>), add the Remote MCP URL <code className="font-mono text-blue-600 dark:text-blue-400">{mcpUrl}</code>.</li>
              <li>Sign in with OAuth 2.1, or attach a generated Bearer API Key in the config header.</li>
              <li>For Vertex AI / Gemini API Agents, import the OpenAPI Schema URL <code className="font-mono text-emerald-600 dark:text-emerald-400">{openapiUrl}</code>.</li>
            </ol>
          </div>
        )}
      </div>

      {/* API Keys & Active Connections */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-5 sm:p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Key className="h-4 w-4 text-blue-500" />
              API Keys &amp; Connected AI Sessions
            </h3>
            <p className="text-xs text-gray-500">
              View every OAuth connection (ChatGPT / Claude / Gemini) and manual API key. Pause or revoke anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowKeyForm((prev) => !prev)}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Plus className="h-3.5 w-3.5" /> Generate API Key
          </button>
        </div>

        {revealedKey && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 p-4 space-y-2">
            <div className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
              New Connector API Key Created — Copy it now! For security, it will never be displayed again.
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-gray-950 border border-emerald-200 dark:border-emerald-800 px-3 py-2">
              <code className="text-xs font-mono text-gray-900 dark:text-white break-all">{revealedKey}</code>
              <button
                type="button"
                onClick={() => copyText(revealedKey, 'API Key')}
                className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 flex items-center gap-1"
              >
                <Copy className="h-3.5 w-3.5" /> Copy Key
              </button>
            </div>
          </div>
        )}

        {showKeyForm && (
          <form
            onSubmit={handleCreateKey}
            className="rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/20 p-4 space-y-3"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Connector Label *
                </label>
                <input
                  type="text"
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="e.g. Owner Custom GPT"
                  className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Target AI Platform
                </label>
                <select
                  value={newKeyPlatform}
                  onChange={(e) => setNewKeyPlatform(e.target.value as any)}
                  className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2 text-xs"
                >
                  <option value="CHATGPT">ChatGPT</option>
                  <option value="CLAUDE">Claude</option>
                  <option value="GEMINI">Gemini</option>
                  <option value="CUSTOM">Custom / API</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useCustomScopesForKey}
                onChange={(e) => setUseCustomScopesForKey(e.target.checked)}
                className="accent-blue-600"
              />
              Restrict this key to a narrower subset of modules (default follows global Settings dynamically)
            </label>

            {useCustomScopesForKey && (
              <div className="flex flex-wrap gap-2 pt-1">
                {scopesCatalog.map((s) => {
                  const selected = customKeyScopes.includes(s.key);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() =>
                        setCustomKeyScopes((prev) =>
                          prev.includes(s.key) ? prev.filter((k) => k !== s.key) : [...prev, s.key]
                        )
                      }
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border ${
                        selected
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700'
                      }`}
                    >
                      {s.key}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowKeyForm(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingKey}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                {creatingKey ? 'Generating...' : 'Create Key'}
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 dark:bg-gray-950 uppercase font-semibold text-gray-500">
              <tr>
                <th className="p-3">Connection</th>
                <th className="p-3">Type</th>
                <th className="p-3">Scopes</th>
                <th className="p-3">Last Activity</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {activeTokens.map((tok) => (
                <tr key={tok.id} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/30">
                  <td className="p-3">
                    <div className="font-semibold text-gray-900 dark:text-white">{tok.name}</div>
                    <div className="text-[11px] text-gray-500 font-mono">
                      {tok.tokenPrefix}... {tok.clientOrigin ? `• ${tok.clientOrigin}` : ''}
                    </div>
                  </td>
                  <td className="p-3">
                    <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                      {tok.platform} • {tok.tokenType === 'OAUTH' ? 'OAuth' : 'Key'}
                    </span>
                  </td>
                  <td className="p-3 text-gray-600 dark:text-gray-300">
                    {Array.isArray(tok.allowedScopes)
                      ? `Custom (${tok.allowedScopes.length})`
                      : 'Follows Settings'}
                  </td>
                  <td className="p-3 text-gray-500">
                    {tok.lastUsedAt
                      ? `${new Date(tok.lastUsedAt).toLocaleString()} (${tok.lastToolUsed || 'MCP'})`
                      : 'Never used'}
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
                        title="Revoke access"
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
                    No active AI connections yet. Connect ChatGPT, Claude, or Gemini above, or generate an API key.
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
            Recent AI Connector Activity Log
          </h3>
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
                <th className="p-3">Time</th>
                <th className="p-3">Client</th>
                <th className="p-3">Tool</th>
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
                    No AI connector tool calls recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
