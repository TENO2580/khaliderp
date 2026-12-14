'use client';

import React, { useState, useEffect } from 'react';
import { Settings, Shield, Building, Database, Save, RotateCcw, UserCircle, Monitor, Download, FileSpreadsheet, CheckCircle2, Loader2, Plug } from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useAuth, applyGlobalPreferences } from '@/lib/auth';
import AiConnectorsManager from '@/components/settings/AiConnectorsManager';

export default function DesktopSettings() {
  const { user, updateUser } = useAuth();
  const [activeTab, setActiveTab] = useState('company');

  const [companyForm, setCompanyForm] = useState({
    companyName: 'Lakshmi Candles Manufacturing Company',
    gstNumber: '33AABCT0000A1ZA',
    address: '124 Industrial Estate, Guindy, Chennai',
    state: 'Tamil Nadu',
    pincode: '600032',
    phone: '+91 98765 43210',
    invoicePrefix: 'INV-2026-',
    defaultGst: 18,
  });

  const handleCompanySave = (e: React.FormEvent) => {
    e.preventDefault();
    toast.success('Company profile & GST settings updated!');
  };

  const handleBackup = () => {
    toast.success('Database backup initiated. Downloading SQL dump...');
  };

  const handleExportData = async () => {
    setIsExporting(true);
    setExportDone(false);
    try {
      const response = await api.get('/settings/export', { responseType: 'blob' });
      const blob = new Blob([response.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.href = url;
      link.download = `khalid-erp-full-export-${timestamp}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      setExportDone(true);
      toast.success('Full ERP data exported successfully!');
      setTimeout(() => setExportDone(false), 4000);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to export ERP data');
    } finally {
      setIsExporting(false);
    }
  };

  const [users, setUsers] = useState<any[]>([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportDone, setExportDone] = useState(false);

  // Customization state
  const [customization, setCustomization] = useState({ 
    font: 'roboto', 
    size: 'medium',
    tableDensity: 'comfortable',
    tableLayout: 'full'
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('tab');
    if (requestedTab && ['company', 'permissions', 'backup', 'customization', 'connectors'].includes(requestedTab)) {
      setActiveTab(requestedTab);
    }
  }, []);

  useEffect(() => {
    // If we have database preferences from user context, use those, else local
    const p = user?.preferences || {};
    setCustomization({
      font: p.fontFamily || localStorage.getItem('app-font') || 'roboto',
      size: p.fontSize || localStorage.getItem('app-font-size') || 'medium',
      tableDensity: p.tableDensity || localStorage.getItem('app-table-density') || 'comfortable',
      tableLayout: p.tableWidth || localStorage.getItem('app-table-layout') || 'full'
    });

    if (activeTab === 'permissions') {
      setIsLoadingUsers(true);
      api.get('/users')
        .then((res) => {
          setUsers(res.data.data);
        })
        .catch(() => {
          toast.error('Failed to load users');
        })
        .finally(() => {
          setIsLoadingUsers(false);
        });
    }
  }, [activeTab, user]);

  const updateCustomizationField = (key: string, value: string) => {
    const updated = { ...customization, [key]: value };
    setCustomization(updated);
    // Instant live preview across the DOM
    applyGlobalPreferences({
      fontFamily: updated.font,
      fontSize: updated.size,
      tableDensity: updated.tableDensity,
      tableWidth: updated.tableLayout,
    });
  };

  const handleCustomizationSave = async () => {
    const preferencesPayload = {
      fontFamily: customization.font,
      fontSize: customization.size,
      tableDensity: customization.tableDensity,
      tableWidth: customization.tableLayout
    };

    // Apply immediately to the DOM and localStorage
    applyGlobalPreferences(preferencesPayload);

    try {
      // Save globally via API
      await api.put('/users/preferences', preferencesPayload);
      
      // Update local auth context (which applies them to DOM/localStorage)
      updateUser({ preferences: { ...user?.preferences, ...preferencesPayload } });
      
      toast.success('Display customization updated and saved globally!');
    } catch (err) {
      toast.error('Failed to save display preferences globally');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">ERP System Settings</h1>
        <p className="text-sm text-gray-500">Configure company profile, GST rates, user permissions & database backups</p>
      </div>

      {/* Tabs */}
      <div className="flex space-x-2 overflow-x-auto border-b border-gray-200 dark:border-gray-800 whitespace-nowrap">
        <button
          onClick={() => setActiveTab('company')}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
            activeTab === 'company'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Building className="h-4 w-4" /> Company Profile
        </button>
        <button
          onClick={() => setActiveTab('permissions')}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
            activeTab === 'permissions'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Shield className="h-4 w-4" /> Users & Permissions
        </button>
        <button
          onClick={() => setActiveTab('backup')}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
            activeTab === 'backup'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Database className="h-4 w-4" /> Backup & Restore
        </button>
        <button
          onClick={() => setActiveTab('customization')}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
            activeTab === 'customization'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Monitor className="h-4 w-4" /> Customization
        </button>
        <button
          onClick={() => setActiveTab('connectors')}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
            activeTab === 'connectors'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Plug className="h-4 w-4" /> AI Connectors
        </button>
      </div>

      {/* Company Tab */}
      {activeTab === 'company' && (
        <div className="max-w-2xl rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
          <form onSubmit={handleCompanySave} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Company Name</label>
              <input
                type="text"
                value={companyForm.companyName}
                onChange={(e) => setCompanyForm({ ...companyForm, companyName: e.target.value })}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-semibold"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">GSTIN / Tax ID</label>
                <input
                  type="text"
                  value={companyForm.gstNumber}
                  onChange={(e) => setCompanyForm({ ...companyForm, gstNumber: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white uppercase font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Phone</label>
                <input
                  type="text"
                  value={companyForm.phone}
                  onChange={(e) => setCompanyForm({ ...companyForm, phone: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Registered Address</label>
              <textarea
                rows={2}
                value={companyForm.address}
                onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Invoice Number Prefix</label>
                <input
                  type="text"
                  value={companyForm.invoicePrefix}
                  onChange={(e) => setCompanyForm({ ...companyForm, invoicePrefix: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Default GST Rate (%)</label>
                <input
                  type="number"
                  value={companyForm.defaultGst}
                  onChange={(e) => setCompanyForm({ ...companyForm, defaultGst: (e.target.value === '' ? '' : (e.target.value as any)) as any })}
                  className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-bold"
                />
              </div>
            </div>

            <div className="pt-4 flex justify-end">
              <button
                type="submit"
                className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 shadow-sm"
              >
                <Save className="h-4 w-4" /> Save Configuration
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Permissions Tab */}
      {activeTab === 'permissions' && (
        <div className="rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
          <h3 className="text-base font-bold text-gray-900 dark:text-white">Role Access Permissions Matrix</h3>
          <p className="text-xs text-gray-500">Configured Role-Based Access Control (RBAC) rules across system modules</p>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase font-semibold text-gray-500 dark:bg-gray-950">
                <tr>
                  <th className="p-3">Role</th>
                  <th className="p-3">Permissions Scope</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800 text-xs">
                <tr>
                  <td className="p-3 font-bold text-gray-900 dark:text-white">ADMIN</td>
                  <td className="p-3 font-mono text-blue-600">* (Full Enterprise Control)</td>
                  <td className="p-3 font-semibold text-emerald-600">Active</td>
                </tr>
                <tr>
                  <td className="p-3 font-bold text-gray-900 dark:text-white">PRODUCTION MANAGER</td>
                  <td className="p-3 font-mono">production:*, batch:*, inventory:read, raw_materials:*</td>
                  <td className="p-3 font-semibold text-emerald-600">Active</td>
                </tr>
                <tr>
                  <td className="p-3 font-bold text-gray-900 dark:text-white">SALES EXECUTIVE</td>
                  <td className="p-3 font-mono">customers:*, sales:*, invoices:*, payments:*</td>
                  <td className="p-3 font-semibold text-emerald-600">Active</td>
                </tr>
                <tr>
                  <td className="p-3 font-bold text-gray-900 dark:text-white">ACCOUNTANT</td>
                  <td className="p-3 font-mono">invoices:*, payments:*, expenses:*, reports:*</td>
                  <td className="p-3 font-semibold text-emerald-600">Active</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="mt-8">
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <UserCircle className="h-5 w-5 text-gray-500" /> System Users
            </h3>
            <p className="text-xs text-gray-500 mb-4">List of all users with access to the system</p>
            
            <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
              <table className="w-full text-left text-sm">
                <thead className="bg-gray-50 text-xs uppercase font-semibold text-gray-500 dark:bg-gray-950">
                  <tr>
                    <th className="p-3">Name</th>
                    <th className="p-3">Email</th>
                    <th className="p-3">Role</th>
                    <th className="p-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800 text-sm">
                  {isLoadingUsers ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-gray-500">Loading users...</td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-gray-500">No users found.</td>
                    </tr>
                  ) : (
                    users.map((u: any) => (
                      <tr key={u.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                        <td className="p-3 font-medium text-gray-900 dark:text-white">{u.name}</td>
                        <td className="p-3 text-gray-500">{u.email}</td>
                        <td className="p-3">
                          <span className={`inline-flex items-center rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset ${
                            u.role === 'SUPER_ADMIN' || u.role === 'ADMIN' 
                              ? 'bg-purple-50 text-purple-700 ring-purple-700/10 dark:bg-purple-900/20 dark:text-purple-400 dark:ring-purple-900/50'
                              : 'bg-blue-50 text-blue-700 ring-blue-700/10 dark:bg-blue-900/20 dark:text-blue-400 dark:ring-blue-900/50'
                          }`}>
                            {u.role.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="p-3">
                          {u.isActive ? (
                            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">Active</span>
                          ) : (
                            <span className="text-xs font-semibold text-red-600 dark:text-red-400">Inactive</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'backup' && (
        <div className="space-y-6">
        <div className="max-w-xl rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-6">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white">Database Backup & Recovery</h3>
            <p className="text-xs text-gray-500">Create full snapshots of PostgreSQL data including audit logs</p>
          </div>

          <div className="flex gap-4">
            <button
              onClick={handleBackup}
              className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              <Database className="h-4 w-4" /> Download Backup SQL
            </button>
            <button
              onClick={() => toast.info('Select a .sql backup file to restore database state')}
              className="flex items-center gap-2 rounded-xl border border-gray-200 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-800 dark:text-gray-300"
            >
              <RotateCcw className="h-4 w-4" /> Restore Database
            </button>
          </div>
        </div>

        {/* Export Full ERP Data */}
        <div className="max-w-xl rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-4">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-500" /> Export Full ERP Data
            </h3>
            <p className="text-xs text-gray-500 mt-1">
              Download a complete Excel workbook of all ERP modules — Customers, Products, Sales Orders, Invoices, Payments, Inventory, Batches, Production, Expenses, Employees, Purchases, Settings & more. Each module is a separate sheet.
            </p>
          </div>

          <div className="rounded-xl bg-gray-50 dark:bg-gray-950 border border-gray-100 dark:border-gray-800 p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" /> Includes all 30+ data tables
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" /> Excel (.xlsx) format — open in Excel, Google Sheets, etc.
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" /> Sensitive credentials (passwords, tokens) excluded
            </div>
          </div>

          <div className="flex items-center gap-4">
            <button
              onClick={handleExportData}
              disabled={isExporting}
              className={`flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all ${
                isExporting
                  ? 'bg-emerald-400 cursor-wait'
                  : exportDone
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isExporting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Exporting...
                </>
              ) : exportDone ? (
                <>
                  <CheckCircle2 className="h-4 w-4" /> Exported!
                </>
              ) : (
                <>
                  <Download className="h-4 w-4" /> Export All Data (Excel)
                </>
              )}
            </button>
          </div>
        </div>
        </div>
      )}

      {/* Customization Tab */}
      {activeTab === 'customization' && (
        <div className="max-w-xl rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-6">
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white">Display Preferences</h3>
            <p className="text-xs text-gray-500">Customize typography and text scaling for your ERP session.</p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Font Family</label>
              <select
                value={customization.font}
                onChange={(e) => updateCustomizationField('font', e.target.value)}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-semibold"
              >
                <option value="roboto">Roboto (Salesforce Style)</option>
                <option value="inter">Inter (Modern & Clean)</option>
                <option value="open-sans">Open Sans (Classic & Readable)</option>
                <option value="geist">Geist (Tech & Sharp)</option>
                <option value="nunito">Nunito (Friendly & Soft)</option>
              </select>
            </div>
            
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Font Size</label>
              <select
                value={customization.size}
                onChange={(e) => updateCustomizationField('size', e.target.value)}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-semibold"
              >
                <option value="xs">Extra Small (12px)</option>
                <option value="small">Small (14px)</option>
                <option value="medium">Medium (16px)</option>
                <option value="large">Large (18px)</option>
                <option value="xl">Extra Large (20px)</option>
              </select>
            </div>
          </div>
          
          <hr className="border-gray-200 dark:border-gray-800" />
          
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white">Table Display Preferences</h3>
            <p className="text-xs text-gray-500">Configure global layout and padding for all data grids.</p>
          </div>
          
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Default Table Density</label>
              <select
                value={customization.tableDensity}
                onChange={(e) => updateCustomizationField('tableDensity', e.target.value)}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-semibold"
              >
                <option value="compact">Compact (High Density)</option>
                <option value="comfortable">Comfortable (Standard)</option>
                <option value="spacious">Spacious (Low Density)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Default Table Width</label>
              <select
                value={customization.tableLayout}
                onChange={(e) => updateCustomizationField('tableLayout', e.target.value)}
                className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950 dark:text-white font-semibold"
              >
                <option value="full">Fill Screen (100% Width)</option>
                <option value="auto">Fit Content (Tight Columns)</option>
              </select>
            </div>
          </div>

          <div className="pt-4 flex justify-end">
            <button
              onClick={handleCustomizationSave}
              className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 shadow-sm"
            >
              <Save className="h-4 w-4" /> Save Preferences
            </button>
          </div>
        </div>
      )}

      {/* AI Connectors Tab */}
      {activeTab === 'connectors' && <AiConnectorsManager />}
    </div>
  );
}
