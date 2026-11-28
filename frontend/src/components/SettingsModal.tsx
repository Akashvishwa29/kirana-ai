import { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, RotateCcw, Save } from 'lucide-react';
import { api } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { LangCode, ProductItem } from '../types';
import { NativeDialog } from './NativeDialog';

export function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const {
    lang,
    setLang,
    t,
    mode,
    logicalDate,
    switchMode,
    refreshHealth,
    triggerRefresh,
    speechAvailable,
  } = useAppContext();

  const [settingsData, setSettingsData] = useState<any>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);

  const [shopName, setShopName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [reportTime, setReportTime] = useState('21:00');
  const [simDate, setSimDate] = useState('2026-11-05');
  const [safetyDays, setSafetyDays] = useState('2');
  const [festMult, setFestMult] = useState('1.5');
  const [salesSource, setSalesSource] = useState('local');
  const [salesMode, setSalesMode] = useState<'analytics_only' | 'inventory_affecting'>('analytics_only');

  // Opening Stock Setup
  const [baselineDate, setBaselineDate] = useState(logicalDate);
  const [openingEntries, setOpeningEntries] = useState<Record<number, string>>({});

  // Demo Reset
  const [resetText, setResetText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [sRes, bRes, pRes] = await Promise.all([api.settings(), api.listBackups(), api.products()]);
      setSettingsData(sRes);
      setBackups(bRes.backups || []);
      setProducts(pRes.products || []);
      setShopName(sRes.shop?.name || '');
      setOwnerName(sRes.shop?.owner_name || '');
      const m = sRes.settings || {};
      setReportTime(m.daily_report_time || '21:00');
      setSimDate(m.simulated_date || '2026-11-05');
      setSafetyDays(m.safety_stock_days || '2');
      setFestMult(m.festival_multiplier || '1.5');
      setSalesSource(m.sales_source || 'local');
      setSalesMode(m.sales_import_mode === 'inventory_affecting' ? 'inventory_affecting' : 'analytics_only');
      setBaselineDate(m.inventory_baseline_date || sRes.logical_date || '2026-11-05');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (open) {
      setMsg(null);
      setError(null);
      loadAll();
    }
  }, [open, loadAll, mode]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api.updateSettings({
        shop_name: shopName,
        owner_name: ownerName,
        preferred_language: lang,
        daily_report_time: reportTime,
        simulated_date: mode === 'DEMO' ? simDate : undefined,
        safety_stock_days: Number(safetyDays),
        festival_multiplier: Number(festMult),
        sales_import_mode: salesMode,
        sales_source: salesSource.trim() || 'local',
      });
      await refreshHealth();
      triggerRefresh();
      setMsg(t('settingsSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOpeningStock = async () => {
    const entries = Object.entries(openingEntries)
      .filter(([, val]) => val !== '' && Number(val) >= 0)
      .map(([pid, val]) => {
        const p = products.find((x) => x.id === Number(pid))!;
        const unit = p.base_unit === 'g' ? 'kg' : p.base_unit === 'ml' ? 'L' : 'pcs';
        return { product_id: Number(pid), qty: Number(val), unit };
      });
    if (entries.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await api.setupOpeningStock({ baseline_date: baselineDate, entries, confirm: true });
      setMsg(`Opening stock saved with baseline ${baselineDate}.`);
      triggerRefresh();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save opening stock');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBackup = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createBackup();
      setMsg(`Backup created & verified: ${res.backup.filename}`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (filename: string) => {
    if (!window.confirm(`Restore ${mode} database from ${filename}?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.restoreBackup(filename, true);
      setMsg(`Restored ${filename}.`);
      await refreshHealth();
      triggerRefresh();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoReset = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.resetDemo(resetText);
      setResetText('');
      setMsg('Demo database reset cleanly.');
      await refreshHealth();
      triggerRefresh();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} title={t('settingsTitle')} maxWidthClass="max-w-2xl">
      <div className="space-y-5">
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

        {/* Language & Shop Settings */}
        <form onSubmit={handleSave} className="space-y-4">
          <div className="bg-[#F5F7F2] rounded-2xl border border-stone-200 p-4 space-y-3">
            <label htmlFor="set-lang" className="block text-sm font-bold text-[#14532D]">
              {t('appLanguage')}
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(
                [
                  { code: 'en', label: 'English' },
                  { code: 'hi', label: 'हिन्दी' },
                  { code: 'mr', label: 'मराठी' },
                  { code: 'gu', label: 'ગુજરાતી' },
                ] as Array<{ code: LangCode; label: string }>
              ).map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => setLang(l.code)}
                  className={`px-3 py-2.5 rounded-xl text-sm font-semibold border min-h-[44px] ${
                    lang === l.code
                      ? 'bg-[#15803D] text-white border-[#15803D]'
                      : 'bg-white text-[#17221B] border-stone-300'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="set-shop" className="block text-xs font-semibold mb-1">{t('shopNameLabel')}</label>
              <input id="set-shop" value={shopName} onChange={(e) => setShopName(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <div>
              <label htmlFor="set-owner" className="block text-xs font-semibold mb-1">{t('ownerNameLabel')}</label>
              <input id="set-owner" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <div>
              <label htmlFor="set-time" className="block text-xs font-semibold mb-1">{t('reportTimeLabel')}</label>
              <input id="set-time" type="time" value={reportTime} onChange={(e) => setReportTime(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            <div>
              <label htmlFor="set-sales-mode" className="block text-xs font-semibold mb-1">{t('salesImportMode')}</label>
              <select id="set-sales-mode" value={salesMode} onChange={(e) => setSalesMode(e.target.value as any)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white min-h-[42px]">
                <option value="analytics_only">{t('analyticsOnly')}</option>
                <option value="inventory_affecting">{t('affectInventory')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="set-sales-source" className="block text-xs font-semibold mb-1">{t('salesSourceLabel')}</label>
              <input id="set-sales-source" value={salesSource} onChange={(event) => setSalesSource(event.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
            {mode === 'DEMO' && (
              <div>
                <label htmlFor="set-simdate" className="block text-xs font-semibold mb-1">{t('demoDate')}</label>
                <input id="set-simdate" type="date" value={simDate} onChange={(e) => setSimDate(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
              </div>
            )}
            <div>
              <label htmlFor="set-fest" className="block text-xs font-semibold mb-1">{t('festivalMultiplier')}</label>
              <input id="set-fest" type="number" step="0.1" min="0.5" max="5" value={festMult} onChange={(e) => setFestMult(e.target.value)} className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#15803D] text-white text-sm font-semibold hover:bg-[#14532D] min-h-[44px]"
          >
            <Save className="w-4 h-4" />
            <span>{t('saveSettings')}</span>
          </button>
        </form>

        {/* AI & Voice Status */}
        <section className="bg-stone-50 rounded-2xl border border-stone-200 p-4 text-xs space-y-1">
          <div className="font-bold text-sm text-[#17221B]">{t('aiVoiceStatus')}</div>
          <div>
            Gemini AI:{' '}
            <strong>
              {settingsData?.ai_status?.gemini_configured
                ? `Connected (${settingsData.ai_status.model})`
                : 'Not configured (Quick Answers & local tools active)'}
            </strong>
          </div>
          <div>
            Device Speech Voices: EN ({speechAvailable.en ? 'Yes' : 'No'}), HI ({speechAvailable.hi ? 'Yes' : 'No'}), MR (
            {speechAvailable.mr ? 'Yes' : 'No'}), GU ({speechAvailable.gu ? 'Yes' : 'No'})
          </div>
        </section>

        {/* Opening Stock Setup */}
        {products.length > 0 && (
          <section className="bg-stone-50 rounded-2xl border border-stone-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-sm">{t('openingStockSetup')}</div>
              <input
                type="date"
                aria-label={t('baselineDate')}
                value={baselineDate}
                onChange={(e) => setBaselineDate(e.target.value)}
                className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs bg-white"
              />
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
              {products.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
                  <span>{p.name} ({p.display_stock})</span>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    placeholder={t('newOpening')}
                    value={openingEntries[p.id] ?? ''}
                    onChange={(e) => setOpeningEntries((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    className="w-28 rounded-lg border border-stone-300 px-2 py-1 bg-white"
                  />
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveOpeningStock}
              className="px-3.5 py-2 rounded-xl border border-stone-300 bg-white text-xs font-semibold min-h-[38px]"
            >
              {t('applyOpeningStock')}
            </button>
          </section>
        )}

        {/* Demo / Live Mode & WAL-Safe Backups */}
        <section className="bg-stone-50 rounded-2xl border border-stone-200 p-4 space-y-3">
          <div className="flex items-center gap-2 font-bold text-sm">
            <Database className="w-4 h-4 text-[#15803D]" />
            <span>{t('dataManagement')}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => switchMode('DEMO')}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold border min-h-[40px] ${
                mode === 'DEMO' ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-stone-300'
              }`}
            >
              DEMO
            </button>
            <button
              type="button"
              onClick={() => switchMode('LIVE')}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold border min-h-[40px] ${
                mode === 'LIVE' ? 'bg-[#15803D] border-[#15803D] text-white' : 'bg-white border-stone-300'
              }`}
            >
              LIVE
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleCreateBackup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-stone-300 text-xs font-semibold min-h-[40px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{t('createBackup')}</span>
            </button>
          </div>

          {backups.length > 0 && (
            <ul className="divide-y divide-stone-200 text-xs bg-white rounded-xl border border-stone-200 px-3">
              {backups.slice(0, 5).map((b) => (
                <li key={b.filename} className="py-2 flex items-center justify-between gap-2">
                  <span className="truncate font-mono">{b.filename}</span>
                  <button
                    type="button"
                    disabled={busy || b.mode !== mode}
                    onClick={() => handleRestore(b.filename)}
                    className="px-2.5 py-1 rounded border border-stone-300 font-semibold disabled:opacity-40"
                  >
                    {b.mode === mode ? t('restoreBackup') : `${b.mode} only`}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {mode === 'DEMO' && (
            <div className="pt-2 border-t border-stone-200 flex flex-wrap gap-2 items-center">
              <input
                aria-label="Type RESET DEMO to confirm"
                value={resetText}
                onChange={(e) => setResetText(e.target.value)}
                placeholder='Type "RESET DEMO"'
                className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs min-h-[38px]"
              />
              <button
                type="button"
                disabled={busy || resetText.trim() !== 'RESET DEMO'}
                onClick={handleDemoReset}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#DC2626] text-white text-xs font-semibold disabled:opacity-40 min-h-[38px]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t('resetDemoBtn')}</span>
              </button>
            </div>
          )}
        </section>
      </div>
    </NativeDialog>
  );
}
