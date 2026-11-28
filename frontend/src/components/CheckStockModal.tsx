import { useCallback, useEffect, useState } from 'react';
import {
  ClipboardCheck,
  Edit3,
  History,
  Package,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  Sliders,
  Volume2,
} from 'lucide-react';
import { api } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { getLocalizedProductLabel } from '../i18n';
import { BaseUnit, ProductItem, TransactionRecord } from '../types';
import { NativeDialog } from './NativeDialog';
import { ShopStatusBadge } from './ShopStatusBadge';

type SubView = 'list' | 'add' | 'edit' | 'physical' | 'adjust' | 'manual_sale' | 'history';

export function CheckStockModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang, t, mode, logicalDate, triggerRefresh, speak, announce } = useAppContext();
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [txs, setTxs] = useState<TransactionRecord[]>([]);
  const [search, setSearch] = useState('');
  const [toBuyOnly, setToBuyOnly] = useState(false);
  const [subView, setSubView] = useState<SubView>('list');
  const [selectedProd, setSelectedProd] = useState<ProductItem | null>(null);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [voiceWarn, setVoiceWarn] = useState<string | null>(null);

  // Form fields for Add / Edit / Physical Count / Adjust / Manual Sale
  const [fName, setFName] = useState('');
  const [fHindi, setFHindi] = useState('');
  const [fMr, setFMr] = useState('');
  const [fGu, setFGu] = useState('');
  const [fCategory, setFCategory] = useState('Staples');
  const [fUnit, setFUnit] = useState<BaseUnit>('g');
  const [fQty, setFQty] = useState('');
  const [fQtyUnit, setFQtyUnit] = useState('kg');
  const [fPack, setFPack] = useState('5');
  const [fLead, setFLead] = useState('3');
  const [fPPrice, setFPPrice] = useState('');
  const [fSPrice, setFSPrice] = useState('');
  const [fBoxSize, setFBoxSize] = useState('');
  const [fPacketSize, setFPacketSize] = useState('');
  const [fReason, setFReason] = useState('');
  const [fSaleDate, setFSaleDate] = useState(logicalDate);

  const loadProducts = useCallback(async () => {
    try {
      const res = await api.products({ search: search.trim() || undefined });
      setProducts(res.products || []);
    } catch {
      // ignore
    }
  }, [search]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await api.transactions();
      setTxs(res.transactions || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSubView('list');
    setMsg(null);
    setError(null);
    setVoiceWarn(null);
    loadProducts();
  }, [open, loadProducts, mode]);

  const displayed = toBuyOnly
    ? products.filter((p) => p.stock_status === 'CRITICAL' || p.stock_status === 'REORDER')
    : products;

  const getSimpleRecommendation = (p: ProductItem): string => {
    const name = getLocalizedProductLabel(p, lang);
    if (p.stock_status === 'CRITICAL') {
      return t('descBuyToday', { name, qty: p.display_recommended_order });
    }
    if (p.stock_status === 'REORDER') {
      const days = p.days_remaining !== null ? Math.max(1, Math.round(p.days_remaining)) : 2;
      return t('descBuySoon', { name, qty: p.display_recommended_order, days });
    }
    if (p.stock_status === 'HEALTHY') return t('descEnoughStock');
    if (p.stock_status === 'DEAD_STOCK') return t('descNotSelling');
    return t('descNoInfo');
  };

  const handleListenStockSummary = () => {
    const urgent = products.filter((p) => p.stock_status === 'CRITICAL' || p.stock_status === 'REORDER');
    const summaryText =
      urgent.length > 0
        ? urgent
            .slice(0, 5)
            .map((p) => `${getLocalizedProductLabel(p, lang)}: ${p.display_stock}. ${getSimpleRecommendation(p)}`)
            .join(' ')
        : t('descEnoughStock');
    const res = speak(summaryText, lang);
    if (!res.spoken && res.reason === 'voice_unavailable') {
      setVoiceWarn(t('voiceUnavailable'));
    } else {
      setVoiceWarn(null);
    }
  };

  const openSecondaryForProduct = (p: ProductItem, view: SubView) => {
    setSelectedProd(p);
    setError(null);
    setMsg(null);
    const stdUnit = p.base_unit === 'g' ? 'kg' : p.base_unit === 'ml' ? 'L' : 'pcs';
    setFQtyUnit(stdUnit);
    if (view === 'edit') {
      const scale = p.base_unit === 'pcs' ? 1 : 1000;
      setFName(p.name);
      setFHindi(p.hindi_name || '');
      setFMr(p.name_mr || '');
      setFGu(p.name_gu || '');
      setFCategory(p.category);
      setFPack(String(p.reorder_pack_size / scale));
      setFLead(String(p.supplier_lead_days));
      const conversions = JSON.parse(p.unit_conversions_json || '{}');
      setFBoxSize(conversions.box ? String(conversions.box) : '');
      setFPacketSize(conversions.packet ? String(conversions.packet) : '');
      setFSPrice(p.selling_price == null ? '' : String(p.selling_price));
      setFPPrice(p.purchase_price !== null ? String(p.purchase_price) : '');
    } else if (view === 'physical') {
      const scale = p.base_unit === 'pcs' ? 1 : 1000;
      setFQty(String(p.current_stock / scale));
      setFReason('');
    } else if (view === 'adjust') {
      setFQty('');
      setFReason('');
    } else if (view === 'manual_sale') {
      setFQty('1');
      setFSaleDate(logicalDate);
    }
    setSubView(view);
  };

  const packageUnits = (product?: ProductItem) => {
    const units: Record<string, number> = JSON.parse(product?.unit_conversions_json || '{}');
    for (const [unit, value] of [['box', fBoxSize], ['packet', fPacketSize]]) {
      if (value) units[unit] = Number(value);
      else delete units[unit];
    }
    return units;
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const dispUnit = fUnit === 'g' ? 'kg' : fUnit === 'ml' ? 'L' : 'pcs';
    try {
      await api.createProduct({
        name: fName,
        hindi_name: fHindi || null,
        name_mr: fMr || null,
        name_gu: fGu || null,
        category: fCategory,
        base_unit: fUnit,
        initial_stock_qty: Number(fQty || 0),
        initial_stock_unit: dispUnit,
        reorder_pack_qty: Number(fPack || 1),
        reorder_pack_unit: dispUnit,
        supplier_lead_days: Number(fLead || 3),
        purchase_price: fPPrice ? Number(fPPrice) : null,
        selling_price: fSPrice ? Number(fSPrice) : null,
        unit_conversions: packageUnits(),
      });
      setMsg(`Added ${fName}`);
      setSubView('list');
      triggerRefresh();
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add product');
    } finally {
      setBusy(false);
    }
  };

  const handleEditProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProd) return;
    setBusy(true);
    setError(null);
    const dispUnit = selectedProd.base_unit === 'g' ? 'kg' : selectedProd.base_unit === 'ml' ? 'L' : 'pcs';
    try {
      await api.updateProduct(selectedProd.id, {
        name: fName,
        hindi_name: fHindi || null,
        name_mr: fMr || null,
        name_gu: fGu || null,
        category: fCategory,
        reorder_pack_qty: Number(fPack || 1),
        reorder_pack_unit: dispUnit,
        supplier_lead_days: Number(fLead || 3),
        purchase_price: fPPrice ? Number(fPPrice) : null,
        selling_price: fSPrice ? Number(fSPrice) : null,
        unit_conversions: packageUnits(selectedProd),
      });
      setMsg(`Updated ${fName}`);
      setSubView('list');
      triggerRefresh();
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update product');
    } finally {
      setBusy(false);
    }
  };

  const handlePhysicalCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProd) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.physicalStockCount({
        product_id: selectedProd.id,
        counted_qty: Number(fQty),
        unit: fQtyUnit,
        notes: fReason || undefined,
        idempotency_key: `phy_${selectedProd.id}_${Date.now()}`,
      });
      setMsg(
        res.no_change
          ? `${getLocalizedProductLabel(selectedProd, lang)} matches shelf count (no adjustment needed).`
          : `Physical count applied for ${getLocalizedProductLabel(selectedProd, lang)}.`
      );
      setSubView('list');
      triggerRefresh();
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Physical count failed');
    } finally {
      setBusy(false);
    }
  };

  const handleManualAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProd) return;
    setBusy(true);
    setError(null);
    try {
      await api.commitTransaction({
        mode,
        shop_id: 1,
        transaction_type: 'ADJUSTMENT',
        source: 'manual',
        channel: 'website',
        idempotency_key: `adj_${selectedProd.id}_${Date.now()}`,
        reason: fReason,
        items: [{ product_id: selectedProd.id, qty: Number(fQty), unit: fQtyUnit }],
      });
      setMsg(`Stock adjusted for ${getLocalizedProductLabel(selectedProd, lang)}.`);
      setSubView('list');
      triggerRefresh();
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Adjustment failed');
    } finally {
      setBusy(false);
    }
  };

  const handleManualSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProd) return;
    setBusy(true);
    setError(null);
    try {
      await api.commitTransaction({
        mode,
        shop_id: 1,
        transaction_type: 'SALE',
        source: 'manual',
        channel: 'website',
        effective_date: fSaleDate,
        idempotency_key: `msale_${selectedProd.id}_${Date.now()}`,
        items: [{ product_id: selectedProd.id, qty: Number(fQty), unit: fQtyUnit }],
      });
      setMsg(`Sale recorded for ${getLocalizedProductLabel(selectedProd, lang)}.`);
      setSubView('list');
      triggerRefresh();
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual sale failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUndoTx = async (txId: number) => {
    setBusy(true);
    setError(null);
    try {
      await api.reverseTransaction(txId, 'Undo from Check Stock');
      setMsg(`Transaction #${txId} reversed.`);
      announce(`Transaction #${txId} reversed.`);
      triggerRefresh();
      await Promise.all([loadHistory(), loadProducts()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Undo failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} title={t('checkStockTitle')} maxWidthClass="max-w-3xl">
      <div className="space-y-4">
        {msg && (
          <div role="status" className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-sm text-[#14532D]">
            {msg}
          </div>
        )}
        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-[#DC2626]">
            {error}
          </div>
        )}
        {voiceWarn && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 text-xs text-amber-900">
            {voiceWarn}
          </div>
        )}

        {subView === 'list' && (
          <>
            {/* Top Controls */}
            <div className="flex flex-wrap gap-2 items-center">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={t('searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('searchPlaceholder')}
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-stone-300 text-sm min-h-[44px]"
                />
              </div>
              <button
                type="button"
                onClick={() => setToBuyOnly(!toBuyOnly)}
                className={`px-3.5 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold min-h-[44px] ${
                  toBuyOnly
                    ? 'bg-[#15803D] text-white border-[#15803D]'
                    : 'bg-white text-[#17221B] border-stone-300'
                }`}
              >
                {toBuyOnly ? t('filterAll') : t('filterToBuy')}
              </button>
              <button
                type="button"
                onClick={handleListenStockSummary}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm font-semibold text-[#14532D] min-h-[44px]"
              >
                <Volume2 className="w-4 h-4" />
                <span>{t('listenStockSummary')}</span>
              </button>
            </div>

            {/* Secondary Management Toolbar */}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setFName('');
                  setFHindi('');
                  setFMr('');
                  setFGu('');
                  setFQty('0');
                  setFPack('5');
                  setFLead('3');
                  setFPPrice('');
    setFSPrice('');
    setFBoxSize('');
    setFPacketSize('');
                  setSubView('add');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#15803D] text-white text-xs font-semibold min-h-[40px]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('addProduct')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  loadHistory();
                  setSubView('history');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-stone-300 bg-white text-xs font-semibold min-h-[40px]"
              >
                <History className="w-3.5 h-3.5" />
                <span>{t('txHistory')}</span>
              </button>
            </div>

            {/* Simple Shopkeeper Product List */}
            {displayed.length === 0 ? (
              <p className="text-sm text-[#64748B] py-6 text-center">{t('noMatchingProducts')}</p>
            ) : (
              <ul className="space-y-3">
                {displayed.map((p) => (
                  <li
                    key={p.id}
                    className="bg-[#F5F7F2] rounded-2xl border border-stone-200 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-white border border-stone-200 flex items-center justify-center text-[#15803D] shrink-0">
                          <Package className="w-5 h-5" aria-hidden="true" />
                        </div>
                        <div>
                          <div className="font-bold text-base text-[#17221B]">
                            {getLocalizedProductLabel(p, lang)}
                          </div>
                          <div className="text-sm font-semibold text-[#14532D]">{p.display_stock} left</div>
                        </div>
                      </div>
                      <ShopStatusBadge status={p.stock_status} />
                    </div>
                    <p className="text-xs sm:text-sm text-[#64748B]">{getSimpleRecommendation(p)}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openSecondaryForProduct(p, 'physical')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-stone-300 text-xs font-semibold min-h-[36px]"
                      >
                        <ClipboardCheck className="w-3.5 h-3.5 text-[#15803D]" />
                        <span>{t('physicalCount')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openSecondaryForProduct(p, 'manual_sale')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-stone-300 text-xs font-semibold min-h-[36px]"
                      >
                        <ShoppingBag className="w-3.5 h-3.5 text-[#15803D]" />
                        <span>{t('recordManualSale')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openSecondaryForProduct(p, 'adjust')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-stone-300 text-xs font-semibold min-h-[36px]"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        <span>{t('manualAdjust')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openSecondaryForProduct(p, 'edit')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-stone-300 text-xs font-semibold min-h-[36px]"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>{t('editProduct')}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {/* ADD PRODUCT */}
        {subView === 'add' && (
          <form onSubmit={handleAddProduct} className="space-y-3">
            <h2 className="text-base font-bold">{t('addProduct')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required placeholder={t('productNameEnglish')} value={fName} onChange={(e) => setFName(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input placeholder={t('productNameHindi')} value={fHindi} onChange={(e) => setFHindi(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input placeholder={t('productNameMarathi')} value={fMr} onChange={(e) => setFMr(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input placeholder={t('productNameGujarati')} value={fGu} onChange={(e) => setFGu(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <select value={fUnit} onChange={(e) => setFUnit(e.target.value as BaseUnit)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white min-h-[42px]">
                <option value="g">{t('weightUnit')}</option>
                <option value="ml">{t('volumeUnit')}</option>
                <option value="pcs">{t('piecesUnit')}</option>
              </select>
              <input type="number" step="any" min="0" placeholder={t('newOpening')} value={fQty} onChange={(e) => setFQty(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="any" min="0.01" placeholder={t('orderPackSize')} value={fPack} onChange={(e) => setFPack(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="any" min="0" placeholder={t('purchasePrice')} value={fPPrice} onChange={(e) => setFPPrice(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="0.01" min="0" aria-label={t('sellingPrice')} placeholder={t('sellingPrice')} value={fSPrice} onChange={(e) => setFSPrice(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <label className="text-xs">{t('boxSize', { unit: selectedProd?.base_unit || fUnit })}
                <input type="number" min="1" step="1" value={fBoxSize} onChange={(e) => setFBoxSize(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs">{t('packetSize', { unit: selectedProd?.base_unit || fUnit })}
                <input type="number" min="1" step="1" value={fPacketSize} onChange={(e) => setFPacketSize(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubView('list')} className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]">{t('cancel')}</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#15803D] text-white text-sm font-semibold min-h-[44px]">{t('save')}</button>
            </div>
          </form>
        )}

        {/* EDIT PRODUCT */}
        {subView === 'edit' && selectedProd && (
          <form onSubmit={handleEditProduct} className="space-y-3">
            <h2 className="text-base font-bold">{t('editProduct')}: {getLocalizedProductLabel(selectedProd, lang)}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required placeholder={t('productNameEnglish')} value={fName} onChange={(e) => setFName(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input placeholder={t('productNameHindi')} value={fHindi} onChange={(e) => setFHindi(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="any" min="0.01" placeholder={t('orderPackSize')} value={fPack} onChange={(e) => setFPack(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="any" min="0" placeholder={t('purchasePrice')} value={fPPrice} onChange={(e) => setFPPrice(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="number" step="0.01" min="0" aria-label={t('sellingPrice')} placeholder={t('sellingPrice')} value={fSPrice} onChange={(e) => setFSPrice(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <label className="text-xs">{t('boxSize', { unit: selectedProd?.base_unit || fUnit })}
                <input type="number" min="1" step="1" value={fBoxSize} onChange={(e) => setFBoxSize(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs">{t('packetSize', { unit: selectedProd?.base_unit || fUnit })}
                <input type="number" min="1" step="1" value={fPacketSize} onChange={(e) => setFPacketSize(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubView('list')} className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]">{t('cancel')}</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#15803D] text-white text-sm font-semibold min-h-[44px]">{t('save')}</button>
            </div>
          </form>
        )}

        {/* PHYSICAL STOCK COUNT */}
        {subView === 'physical' && selectedProd && (
          <form onSubmit={handlePhysicalCount} className="space-y-3">
            <h2 className="text-base font-bold">{t('physicalCount')}: {getLocalizedProductLabel(selectedProd, lang)}</h2>
            <p className="text-xs text-[#64748B]">Recorded stock: <strong>{selectedProd.display_stock}</strong>. Enter actual shelf count:</p>
            <div className="grid grid-cols-2 gap-3">
              <input type="number" step="any" min="0" required value={fQty} onChange={(e) => setFQty(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input required value={fQtyUnit} onChange={(e) => setFQtyUnit(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <input placeholder={t('optionalNotes')} value={fReason} onChange={(e) => setFReason(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubView('list')} className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]">{t('cancel')}</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#15803D] text-white text-sm font-semibold min-h-[44px]">{t('confirm')}</button>
            </div>
          </form>
        )}

        {/* MANUAL ADJUSTMENT */}
        {subView === 'adjust' && selectedProd && (
          <form onSubmit={handleManualAdjust} className="space-y-3">
            <h2 className="text-base font-bold">{t('manualAdjust')}: {getLocalizedProductLabel(selectedProd, lang)}</h2>
            <p className="text-xs text-[#64748B]">Current: <strong>{selectedProd.display_stock}</strong>. Enter delta (e.g. -2 or +5):</p>
            <div className="grid grid-cols-2 gap-3">
              <input type="number" step="any" required value={fQty} onChange={(e) => setFQty(e.target.value)} placeholder={t('adjustmentQuantity')} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input required value={fQtyUnit} onChange={(e) => setFQtyUnit(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <input required placeholder={t('adjustmentReason')} value={fReason} onChange={(e) => setFReason(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubView('list')} className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]">{t('cancel')}</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#15803D] text-white text-sm font-semibold min-h-[44px]">{t('confirm')}</button>
            </div>
          </form>
        )}

        {/* RECORD MANUAL SALE */}
        {subView === 'manual_sale' && selectedProd && (
          <form onSubmit={handleManualSale} className="space-y-3">
            <h2 className="text-base font-bold">{t('recordManualSale')}: {getLocalizedProductLabel(selectedProd, lang)}</h2>
            <div className="grid grid-cols-3 gap-2">
              <input type="number" step="any" min="0.001" required value={fQty} onChange={(e) => setFQty(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input required value={fQtyUnit} onChange={(e) => setFQtyUnit(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              <input type="date" required value={fSaleDate} onChange={(e) => setFSaleDate(e.target.value)} className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSubView('list')} className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]">{t('cancel')}</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#15803D] text-white text-sm font-semibold min-h-[44px]">{t('confirm')}</button>
            </div>
          </form>
        )}

        {/* TRANSACTION HISTORY + UNDO */}
        {subView === 'history' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">{t('txHistory')}</h2>
              <button type="button" onClick={() => setSubView('list')} className="text-xs font-semibold text-[#15803D] hover:underline">
                ← Back to Stock List
              </button>
            </div>
            {txs.length === 0 ? (
              <p className="text-sm text-[#64748B]">{t('noTransactions')}</p>
            ) : (
              <ul className="divide-y divide-stone-100 border border-stone-200 rounded-xl px-3">
                {txs.slice(0, 25).map((tx) => (
                  <li key={tx.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-semibold px-1.5 py-0.5 rounded bg-stone-100 mr-1.5">{tx.transaction_type}</span>
                      <span className="text-[#64748B]">{tx.effective_date}</span>
                      {tx.status === 'REVERSED' && <span className="ml-2 text-[#DC2626] font-semibold">REVERSED</span>}
                      <div className="mt-1 text-[#17221B]">
                        {tx.items.map((it) => `${it.product_name || it.name}: ${it.display_quantity}`).join(', ')}
                      </div>
                    </div>
                    {tx.status === 'COMMITTED' && tx.transaction_type !== 'REVERSAL' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleUndoTx(tx.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-300 font-semibold min-h-[36px]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{t('undo')}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </NativeDialog>
  );
}
