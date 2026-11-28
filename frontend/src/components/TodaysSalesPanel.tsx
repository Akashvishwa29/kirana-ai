import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, FileSpreadsheet, Lightbulb, ShoppingBag, Volume2 } from 'lucide-react';
import { api } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { getLocaleCode } from '../i18n';
import { TodaySalesData } from '../types';

export function TodaysSalesPanel({ onOpenSalesModal }: { onOpenSalesModal: () => void }) {
  const { lang, t, mode, logicalDate, refreshTick, speak } = useAppContext();
  const [sales, setSales] = useState<TodaySalesData | null>(null);
  const [loading, setLoading] = useState(true);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);

  const loadSales = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.salesToday(lang);
      setSales(res);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    loadSales();
  }, [loadSales, mode, logicalDate, refreshTick]);

  const formattedDate = (() => {
    try {
      const [y, m, d] = (sales?.business_date || logicalDate).split('-').map(Number);
      return new Intl.DateTimeFormat(getLocaleCode(lang), {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(Date.UTC(y, m - 1, d)));
    } catch {
      return sales?.business_date || logicalDate;
    }
  })();

  const handleListen = () => {
    if (!sales) return;
    const listStr =
      sales.products.length > 0
        ? sales.products
            .slice(0, 6)
            .map((p) => `${p.display_name} ${p.display_quantity}`)
            .join(', ')
        : t('noSalesToday');
    const salesText = sales.products.length > 0 ? `${listStr}. ` : '';
    const summaryText = `${t('todaysSalesTitle')}, ${formattedDate}. ${salesText}${t(sales.completeness_message_key)}`;
    const res = speak(summaryText, lang);
    if (!res.spoken && res.reason === 'voice_unavailable') {
      setVoiceNote(t('voiceUnavailable'));
    } else {
      setVoiceNote(null);
    }
  };

  return (
    <section
      aria-labelledby="todays-sales-heading"
      className="bg-white rounded-3xl border border-stone-200 p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5 h-full"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="todays-sales-heading" className="text-lg sm:text-xl font-bold text-[#17221B] flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-[#15803D]" aria-hidden="true" />
              <span>{t('todaysSalesTitle')}</span>
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">{formattedDate}</p>
          </div>
          <button
            type="button"
            onClick={handleListen}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-[#14532D] hover:bg-emerald-100 min-h-[44px]"
          >
            <Volume2 className="w-4 h-4" aria-hidden="true" />
            <span>{t('listenTodaysSales')}</span>
          </button>
        </div>

        {voiceNote && <div className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-xl">{voiceNote}</div>}

        {/* Completeness Status Banner */}
        {sales && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-center gap-2 border ${
              sales.data_completeness === 'COMPLETE'
                ? 'bg-emerald-50 border-emerald-200 text-[#14532D]'
                : sales.data_completeness === 'PARTIAL'
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-stone-50 border-stone-200 text-[#64748B]'
            }`}
          >
            {sales.data_completeness === 'COMPLETE' ? (
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#D97706] shrink-0" aria-hidden="true" />
            )}
            <span>{t(sales.completeness_message_key)}</span>
          </div>
        )}

        {Boolean(sales?.products.length) && (
          <div className="text-sm font-semibold text-[#17221B]">
            {t('productsSoldCount', { count: sales?.distinct_products_sold })}
          </div>
        )}

        {/* Simple Product-Wise List (NO GRAPHS) */}
        {sales && sales.products.length > 0 ? (
          <ul className="divide-y divide-stone-100">
            {sales.products.slice(0, 8).map((p) => (
              <li key={p.product_id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                <span className="font-medium text-[#17221B]">{p.display_name}</span>
                <span className="font-bold text-[#14532D]">{p.display_quantity}</span>
              </li>
            ))}
          </ul>
        ) : (
          loading && <p className="text-sm text-[#64748B] py-2">{t('loading')}</p>
        )}

        {/* Best Selling by Compatible Unit */}
        {sales && sales.top_by_unit.length > 0 && (
          <div className="bg-[#F5F7F2] rounded-2xl p-3.5 border border-stone-200 space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#64748B]">
              {t('bestSellingByUnit')}
            </div>
            {sales.top_by_unit.map((top) => (
              <div key={top.base_unit} className="text-sm text-[#17221B]">
                <strong className="text-[#14532D]">{top.display_name}</strong> — {top.display_quantity}
              </div>
            ))}
          </div>
        )}

        {/* Actionable Business Insights (Natural Language Only) */}
        {sales && sales.insights.length > 0 && (
          <div className="space-y-2 pt-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#64748B] flex items-center gap-1.5">
              <Lightbulb className="w-3.5 h-3.5 text-[#D97706]" aria-hidden="true" />
              <span>{t('businessInsights')}</span>
            </div>
            <ul className="space-y-1.5 text-xs sm:text-sm text-[#17221B]">
              {sales.insights.slice(0, 4).map((line, i) => (
                <li key={i} className="bg-stone-50 rounded-xl px-3 py-2 border border-stone-200">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Footer: Sync Status & View All Sales */}
      <div className="pt-3 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-[#64748B]">
          {t('lastSynced')}:{' '}
          {sales?.last_sync_at ? new Date(sales.last_sync_at).toLocaleTimeString(getLocaleCode(lang)) : t('neverSynced')}
        </div>
        <button
          type="button"
          onClick={onOpenSalesModal}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-300 text-xs font-semibold hover:bg-stone-50 min-h-[44px]"
        >
          <FileSpreadsheet className="w-4 h-4 text-[#15803D]" aria-hidden="true" />
          <span>{t('viewAllSales')}</span>
        </button>
      </div>
    </section>
  );
}
