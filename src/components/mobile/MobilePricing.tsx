'use client';

import { useState, useEffect } from 'react';
import { Scale, Package, Battery, Save, Search, Plus, FileSpreadsheet, Edit, Trash2, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import Link from 'next/link';
import api from '@/lib/api';
import { computeBulkPricingSummary, computeGlobalCostPerKg, calculateProductPricing } from '@/lib/pricing-engine';
import MobileFilterBar from './MobileFilterBar';

export default function MobilePricing() {
  const [profile, setProfile] = useState<any>(null);
  const [savedProfile, setSavedProfile] = useState<any>(null);
  const [stockSummary, setStockSummary] = useState<any>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [search, setSearch] = useState('');

  // Create Product Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProduct, setNewProduct] = useState({
    name: '',
    category: 'CANDLES',
    weightKg: 0,
    qty: 1,
    sellingPrice: 0,
    mrp: 0,
    regionalPrice: 0,
    extraPackagingCost: 0,
    prodCostPerUnit: '' // Optional override
  });

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setIsLoading(true);
    try {
      const [profileRes, productsRes] = await Promise.all([
        api.get('/pricing'),
        api.get('/products?limit=100') // Fetching all for now
      ]);

      const { stockSummary: liveStock, ...profileData } = profileRes.data.data || {};
      setProfile(profileData);
      setSavedProfile(profileData);
      if (liveStock) setStockSummary(liveStock);
      setProducts(productsRes.data.data.products);
    } catch (error) {
      toast.error('Failed to fetch pricing data');
    } finally {
      setIsLoading(false);
    }
  };

  const handleBaseCostChange = (field: string, value: string) => {
    setProfile({ ...profile, [field]: value === '' ? '' : Number(value) });
  };

  const handleSaveProfile = async () => {
    setIsSaving(true);
    try {
      await api.put('/pricing', profile);
      toast.success('Global pricing saved & products synced!');
      fetchData(); // Refresh everything
    } catch (error) {
      toast.error('Failed to save profile');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/products', {
        ...newProduct,
        weightKg: Number(newProduct.weightKg),
        qty: Number(newProduct.qty || 1),
        sellingPrice: Number(newProduct.sellingPrice),
        extraPackagingCost: Number(newProduct.extraPackagingCost || 0),
        prodCostPerUnit: newProduct.prodCostPerUnit === '' ? null : Number(newProduct.prodCostPerUnit),
      });
      toast.success('Product created successfully!');
      setShowCreateModal(false);
      setNewProduct({
        name: '',
        category: 'CANDLES',
        weightKg: 0,
        qty: 1,
        sellingPrice: 0,
        mrp: 0,
        regionalPrice: 0,
        extraPackagingCost: 0,
        prodCostPerUnit: ''
      });
      fetchData();
    } catch (error) {
      toast.error('Failed to create product');
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!confirm('Are you sure you want to delete this product?')) return;
    try {
      await api.delete(`/products/${id}`);
      toast.success('Product deleted');
      setProducts(products.filter(p => p.id !== id));
    } catch (error) {
      toast.error('Failed to delete product');
    }
  };

  if (isLoading || !profile) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-blue-600"></div>
      </div>
    );
  }

  const bulkSummaryCheck = computeBulkPricingSummary(profile);
  const totalCostPerKg = bulkSummaryCheck.baseCostPerKg;
  const totalVariantCostPerKg = bulkSummaryCheck.bulkTotalCostPerKg;
  const profitMarginPerKg = bulkSummaryCheck.bulkMarginAmtPerKg;
  const profitMarginPercent = bulkSummaryCheck.bulkMarginPct;
  const savedGlobalCost = savedProfile ? computeGlobalCostPerKg(savedProfile) : totalCostPerKg;
  const isDirty = savedProfile ? (
    Number(profile.waxCost || 0) !== Number(savedProfile.waxCost || 0) ||
    Number(profile.otherMaterials || 0) !== Number(savedProfile.otherMaterials || 0) ||
    Number(profile.labourCost || 0) !== Number(savedProfile.labourCost || 0) ||
    Number(profile.electricityCost || 0) !== Number(savedProfile.electricityCost || 0) ||
    Number(profile.energyCost || 0) !== Number(savedProfile.energyCost || 0) ||
    Number(profile.transportCost || 0) !== Number(savedProfile.transportCost || 0) ||
    Number(profile.packagingOverhead || 0) !== Number(savedProfile.packagingOverhead || 0) ||
    Number(profile.sellingPrice || 0) !== Number(savedProfile.sellingPrice || 0)
  ) : false;

  const outOfSyncCount = products.filter((p) => {
    const isManual = p.prodCostPerUnit !== null && p.prodCostPerUnit !== undefined && Number(p.prodCostPerUnit) > 0;
    if (isManual) return false;
    const expected = calculateProductPricing(p, profile).totalProdCost;
    return Math.abs(Number(p.totalProdCost || 0) - expected) > 0.01;
  }).length;

  const previewNewProduct = calculateProductPricing({
    weightKg: Number(newProduct.weightKg || 0),
    qty: Number(newProduct.qty || 1),
    sellingPrice: Number(newProduct.sellingPrice || 0),
    extraPackagingCost: Number(newProduct.extraPackagingCost || 0),
    prodCostPerUnit: newProduct.prodCostPerUnit === '' ? null : Number(newProduct.prodCostPerUnit),
  }, profile);

  const filteredProducts = products.filter(p => p.name.toLowerCase().includes(search.toLowerCase()) || p.category?.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">

      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-2 px-2">
        <div className="min-w-0 flex-1 pr-2">
          <h1 className="text-xl font-bold text-gray-900 dark:text-white truncate">Unit Economics & Pricing</h1>
          <p className="text-xs text-gray-500 line-clamp-1">Manage global 1 KG costs and product pricing</p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">

        {/* Left Column: Global Costing Profile & Live Stock */}
        <div className="xl:col-span-1 space-y-6">
          <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-gray-900 shadow-sm">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Scale className="h-5 w-5 text-blue-500" />
                1 KG Global Costs
              </h2>
              <button
                onClick={handleSaveProfile}
                disabled={isSaving}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  isDirty || outOfSyncCount > 0
                    ? 'bg-blue-600 text-white hover:bg-blue-700'
                    : 'bg-blue-50 text-blue-600 hover:bg-blue-100'
                }`}
                title="Save & Recalculate All"
              >
                <Save className="h-3.5 w-3.5" />
                {isSaving ? 'Syncing...' : 'Save & Sync'}
              </button>
            </div>
            {(isDirty || outOfSyncCount > 0) && (
              <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
                <span>
                  {isDirty
                    ? `Unsaved changes (₹${totalCostPerKg.toFixed(2)}/KG vs ₹${savedGlobalCost.toFixed(2)}/KG). Tap "Save & Sync" to recalculate products.`
                    : `${outOfSyncCount} auto product${outOfSyncCount === 1 ? '' : 's'} out of sync with ₹${totalCostPerKg.toFixed(2)}/KG. Tap "Save & Sync" to recalculate.`}
                </span>
              </div>
            )}

            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Wax Cost (₹)</label>
                  <input type="number" step="any" value={profile.waxCost} onChange={(e) => handleBaseCostChange('waxCost', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Other Mat. (₹)</label>
                  <input type="number" step="any" value={profile.otherMaterials} onChange={(e) => handleBaseCostChange('otherMaterials', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Labour (₹)</label>
                  <input type="number" step="any" value={profile.labourCost} onChange={(e) => handleBaseCostChange('labourCost', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Electricity (₹)</label>
                  <input type="number" step="any" value={profile.electricityCost} onChange={(e) => handleBaseCostChange('electricityCost', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Energy (₹)</label>
                  <input type="number" step="any" value={profile.energyCost} onChange={(e) => handleBaseCostChange('energyCost', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Transport (₹)</label>
                  <input type="number" step="any" value={profile.transportCost} onChange={(e) => handleBaseCostChange('transportCost', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
                    Pkg. Overhead (₹/KG) <span className="font-normal text-gray-400">(Bulk Margin Only)</span>
                  </label>
                  <input type="number" step="any" value={profile.packagingOverhead} onChange={(e) => handleBaseCostChange('packagingOverhead', e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 p-2 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
              </div>

              <div className="pt-4 border-t border-gray-100 dark:border-gray-800">
                <div className="flex justify-between items-center py-2">
                  <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">Total Cost per KG</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-white">₹{totalCostPerKg.toFixed(2)}</span>
                </div>
                <div className="flex justify-between items-center py-2">
                  <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">Bulk Selling Price/KG</span>
                  <input type="number" step="any" value={profile.sellingPrice} onChange={(e) => handleBaseCostChange('sellingPrice', e.target.value)} className="w-24 text-right font-bold rounded-xl border border-gray-200 p-1.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                {bulkSummaryCheck.packagingOverheadPerKg > 0 && (
                  <div className="flex justify-between items-center py-1 text-xs text-gray-500 dark:text-gray-400">
                    <span>Bulk Cost (incl. ₹{bulkSummaryCheck.packagingOverheadPerKg.toFixed(2)} Pkg)</span>
                    <span className="font-semibold text-gray-700 dark:text-gray-200">₹{totalVariantCostPerKg.toFixed(2)}</span>
                  </div>
                )}
                <div className="mt-2 flex justify-between items-center rounded-xl border border-gray-100 bg-gray-50/80 px-3 py-2.5 dark:border-gray-800 dark:bg-gray-950/60">
                  <div>
                    <span className="block text-xs font-bold uppercase tracking-wide text-gray-600 dark:text-gray-300">Bulk Profit Margin</span>
                    <span className="text-[10px] text-gray-400">Based on selling price/KG</span>
                  </div>
                  <div className={`text-right font-bold ${profitMarginPerKg >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                    <div className="text-sm">₹{profitMarginPerKg.toFixed(2)}/KG</div>
                    <div className="text-xs">{profitMarginPercent.toFixed(2)}%</div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-gray-200 bg-gradient-to-br from-indigo-50 to-blue-50 p-6 dark:border-gray-800 dark:bg-gradient-to-br dark:from-gray-900 dark:to-indigo-950/20 shadow-sm">
            <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
              <Battery className="h-5 w-5 text-indigo-500" />
              Live Stock Level Summary
            </h2>
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <div>
                  <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Wax Stock (Raw)</span>
                  <span className="text-[11px] text-gray-500 dark:text-gray-400">Active batches remaining</span>
                </div>
                <span className="text-base font-bold text-gray-900 dark:text-white">{Number(stockSummary?.waxStockKg ?? 0).toFixed(2)} KG</span>
              </div>
              <div className="flex justify-between items-center">
                <div>
                  <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Candle Stock (Finished)</span>
                  {stockSummary && (
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      Prod: {Number(stockSummary.totalProducedKg || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} | Sold: {Number(stockSummary.totalSoldKg || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} KG
                    </span>
                  )}
                </div>
                <span className="text-base font-bold text-gray-900 dark:text-white">{Number(stockSummary?.candleStockKg ?? 0).toFixed(2)} KG</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Product List */}
        <div className="xl:col-span-3 space-y-6">
          <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-gray-900 shadow-sm">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Package className="h-5 w-5 text-green-500" />
                Dynamic Products
              </h2>
              <div className="flex gap-3 items-start flex-col sm:flex-row sm:items-center">
                <MobileFilterBar
                  search={search}
                  onSearchChange={setSearch}
                  searchPlaceholder="Search products..."
                />
                <button
                  onClick={() => setShowCreateModal(true)}
                  className="flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  New Product
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
              <table className="w-full text-left text-sm whitespace-nowrap">
                <thead className="bg-gray-50 dark:bg-gray-800/50 text-gray-600 dark:text-gray-400 border-b border-gray-200 dark:border-gray-800">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Product Name</th>
                    <th className="px-4 py-3 font-semibold text-center">Category</th>
                    <th className="px-4 py-3 font-semibold text-center">Weight</th>
                    <th className="px-4 py-3 font-semibold text-right">Prod Cost</th>
                    <th className="px-4 py-3 font-semibold text-right">Selling Price</th>
                    <th className="px-4 py-3 font-semibold text-right">Margin (₹)</th>
                    <th className="px-4 py-3 font-semibold text-right">Margin (%)</th>
                    <th className="px-4 py-3 font-semibold text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                  {filteredProducts.map((p) => {
                    const isManual = p.prodCostPerUnit !== null && p.prodCostPerUnit !== undefined && Number(p.prodCostPerUnit) > 0;
                    const extraPack = Number(p.extraPackagingCost || 0);
                    const isOutOfSync = !isManual && Math.abs(Number(p.totalProdCost || 0) - calculateProductPricing(p, profile).totalProdCost) > 0.01;
                    return (
                    <tr key={p.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                      <td className="px-4 py-3 font-medium text-gray-900 dark:text-white">
                        <div>{p.name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          {isManual ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                              Manual
                            </span>
                          ) : extraPack > 0 ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">
                              Auto + Box
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                              Auto
                            </span>
                          )}
                          {isOutOfSync && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/20 text-amber-600 dark:text-amber-300">
                              Pending Sync
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center text-gray-500">
                        <span className="px-2 py-1 rounded-md bg-gray-100 dark:bg-gray-800 text-xs font-medium">
                          {p.category}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">{Number((p.weightKg * p.qty).toFixed(4))} KG</td>
                      <td className="px-4 py-3 text-right text-gray-500">
                        <div>₹{p.totalProdCost.toFixed(2)}</div>
                        {!isManual && extraPack > 0 && (
                          <div className="text-[10px] text-purple-600 dark:text-purple-400">
                            incl. ₹{(extraPack * (Number(p.qty) || 1)).toFixed(2)} box/cup
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-gray-900 dark:text-white">₹{p.sellingPrice.toFixed(2)}</td>
                      <td className={`px-4 py-3 text-right font-bold ${p.marginAmt >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        ₹{p.marginAmt.toFixed(2)}
                      </td>
                      <td className={`px-4 py-3 text-right font-bold ${p.marginPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {p.marginPct.toFixed(2)}%
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-center gap-2">
                          <Link href={`/dashboard/pricing/${p.id}`} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors">
                            <Edit className="h-4 w-4" />
                          </Link>
                          <button onClick={() => handleDeleteProduct(p.id)} className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                  {filteredProducts.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-gray-500">No products found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Create Product Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-gray-900 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-gray-200 dark:border-gray-800">
            <div className="p-6 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center bg-gray-50/50 dark:bg-gray-800/20">
              <h2 className="text-lg font-bold">Create New Product</h2>
              <button onClick={() => setShowCreateModal(false)} className="text-gray-500 hover:text-gray-700">✕</button>
            </div>
            <form onSubmit={handleCreateProduct} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Product Name *</label>
                <input required type="text" value={newProduct.name} onChange={e => setNewProduct({ ...newProduct, name: e.target.value })} className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-1">Category</label>
                  <select value={newProduct.category} onChange={e => setNewProduct({ ...newProduct, category: e.target.value })} className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950">
                    <option value="CANDLES">CANDLES</option>
                    <option value="RS_CASE">RS_CASE</option>
                    <option value="RAW_MATERIAL">RAW_MATERIAL</option>
                    <option value="OTHER">OTHER</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Selling Price (₹) *</label>
                  <input required type="number" step="any" value={newProduct.sellingPrice || ''} onChange={e => setNewProduct({ ...newProduct, sellingPrice: (e.target.value as any) })} className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Unit Weight (KG) *</label>
                  <input required type="number" step="any" value={newProduct.weightKg || ''} onChange={e => setNewProduct({ ...newProduct, weightKg: (e.target.value as any) })} className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Quantity in Case *</label>
                  <input required type="number" step="any" value={newProduct.qty || ''} onChange={e => setNewProduct({ ...newProduct, qty: (e.target.value as any) })} className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Extra Pack / Box Cost (₹)</label>
                  <input type="number" step="any" min="0" value={newProduct.extraPackagingCost || ''} onChange={e => setNewProduct({ ...newProduct, extraPackagingCost: (e.target.value as any) })} placeholder="0" className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Manual Override (₹)</label>
                  <input type="number" step="any" min="0" value={newProduct.prodCostPerUnit} onChange={e => setNewProduct({ ...newProduct, prodCostPerUnit: e.target.value })} placeholder="Auto if empty" className="w-full rounded-xl border border-gray-200 p-2.5 text-sm dark:border-gray-800 dark:bg-gray-950" />
                </div>
              </div>
              <div className="rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-800 p-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-gray-500">Global Base (₹{totalCostPerKg.toFixed(2)}/KG)</span>
                  <span className="font-medium">₹{previewNewProduct.baseGlobalCost.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Extra Pack/Box Total</span>
                  <span className="font-medium">₹{previewNewProduct.extraPackagingTotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-gray-200 dark:border-gray-700 font-semibold">
                  <span>Estimated Prod Cost</span>
                  <span>₹{previewNewProduct.totalProdCost.toFixed(2)}</span>
                </div>
              </div>
              <div className="pt-4 flex justify-end gap-3">
                <button type="button" onClick={() => setShowCreateModal(false)} className="px-4 py-2 rounded-xl text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800 transition-colors">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors">
                  Create Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
