'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check, Loader2, ShieldAlert } from 'lucide-react';

interface PermittedItem {
  key: string;
  label: string;
  description: string;
  category: string;
}

interface AuthorizeInfo {
  valid: boolean;
  error?: string;
  clientName?: string;
  clientOrigin?: string;
  platform?: string;
  policyEnabled?: boolean;
  permittedItems?: PermittedItem[];
}

function AuthorizeConnectorContent() {
  const searchParams = useSearchParams();
  const clientId = searchParams.get('client_id') || '';
  const redirectUri = searchParams.get('redirect_uri') || '';
  const state = searchParams.get('state') || '';
  const codeChallenge = searchParams.get('code_challenge') || '';
  const codeChallengeMethod = searchParams.get('code_challenge_method') || 'S256';
  const scope = searchParams.get('scope') || '';

  const [info, setInfo] = useState<AuthorizeInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    try {
      const savedUser = localStorage.getItem('user');
      if (savedUser) {
        const parsed = JSON.parse(savedUser);
        if (parsed?.email) setEmail(parsed.email);
      }
    } catch {
      // Ignore storage access errors
    }

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
    });

    fetch(`/api/oauth/authorize?${params.toString()}`)
      .then(async (res) => {
        const data = await res.json();
        setInfo(data);
      })
      .catch(() => {
        setInfo({ valid: false, error: 'Failed to verify connector client details.' });
      })
      .finally(() => {
        setLoadingInfo(false);
      });
  }, [clientId, redirectUri]);

  const handleSubmit = async (decision: 'approve' | 'deny') => {
    setErrorMsg('');
    if (decision === 'approve' && (!email.trim() || !password)) {
      setErrorMsg('Please enter your Tripidio email and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/oauth/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          redirectUri,
          state,
          codeChallenge,
          codeChallengeMethod,
          scope,
          email: email.trim(),
          password,
          decision,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.message || 'Authorization failed.');
        setSubmitting(false);
        return;
      }
      if (data.redirectTo) {
        window.location.href = data.redirectTo;
      }
    } catch {
      setErrorMsg('Network error while authorizing connector.');
      setSubmitting(false);
    }
  };

  if (loadingInfo) {
    return (
      <div className="min-h-screen bg-[#080b10] flex items-center justify-center p-4">
        <div className="flex items-center gap-3 text-slate-300 text-sm">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
          <span>Loading connector request...</span>
        </div>
      </div>
    );
  }

  if (!info?.valid) {
    return (
      <div className="min-h-screen bg-[#080b10] flex items-center justify-center p-4">
        <div className="w-full max-w-[440px] rounded-2xl border border-rose-500/30 bg-[#11161d] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-white">Invalid Connector Request</h1>
          <p className="mt-2 text-sm text-slate-400">
            {info?.error || 'This OAuth authorization link is invalid or expired.'}
          </p>
        </div>
      </div>
    );
  }

  const permittedItems = info.permittedItems || [];
  const canAuthorize = Boolean(info.policyEnabled && permittedItems.length > 0);

  return (
    <div className="min-h-screen bg-[#080b10] flex items-center justify-center p-4">
      <div className="w-full max-w-[440px] rounded-2xl border border-white/[0.08] bg-[#11161d] p-7 shadow-2xl">
        {/* Header */}
        <div className="flex items-center gap-3.5 mb-5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 font-bold text-lg">
            T
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-white leading-tight">
              Authorize AI Connector
            </h1>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              <span className="font-semibold text-slate-200">{info.clientOrigin}</span>{' '}
              wants to connect to Tripidio
            </p>
          </div>
        </div>

        {/* Permitted Data Box */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0c1016] p-4 mb-5">
          <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase mb-3">
            PERMITTED DATA &amp; ACTIONS (FROM TRIPIDIO SETTINGS)
          </div>

          {!info.policyEnabled ? (
            <div className="rounded-lg bg-rose-500/10 border border-rose-500/25 p-3 text-xs text-rose-300">
              External AI Connectors are currently disabled in Tripidio Settings. Enable them in ERP Settings → AI Connectors before connecting.
            </div>
          ) : permittedItems.length === 0 ? (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 p-3 text-xs text-amber-300">
              No modules are permitted yet. Enable at least one scope in Tripidio Settings → AI Connectors.
            </div>
          ) : (
            <ul className="space-y-2">
              {permittedItems.map((item) => (
                <li key={item.key} className="flex items-start gap-2.5 text-xs text-slate-200">
                  <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-400" strokeWidth={2.5} />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Sign In Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit('approve');
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Tripidio Email
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full rounded-lg border border-white/10 bg-[#e9eff6] px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Password
            </label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-lg border border-white/10 bg-[#e9eff6] px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit('deny')}
              className="w-full rounded-lg border border-white/15 bg-transparent py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/5 transition-colors disabled:opacity-50"
            >
              Deny
            </button>
            <button
              type="submit"
              disabled={submitting || !canAuthorize}
              className="w-full rounded-lg bg-emerald-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Sign In &amp; Connect
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#080b10] flex items-center justify-center text-slate-300 text-sm">
          Loading Tripidio Connector...
        </div>
      }
    >
      <AuthorizeConnectorContent />
    </Suspense>
  );
}
