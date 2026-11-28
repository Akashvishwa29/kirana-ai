import { AlertCircle, CheckCircle2, Clock, HelpCircle, PackageX } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { StockStatus } from '../types';

export function ShopStatusBadge({ status }: { status: StockStatus | string }) {
  const { t } = useAppContext();

  if (status === 'CRITICAL') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-50 text-[#DC2626] border border-red-200">
        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{t('statusBuyToday')}</span>
      </span>
    );
  }
  if (status === 'REORDER') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-[#D97706] border border-amber-200">
        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{t('statusBuySoon')}</span>
      </span>
    );
  }
  if (status === 'HEALTHY') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-[#15803D] border border-emerald-200">
        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{t('statusEnoughStock')}</span>
      </span>
    );
  }
  if (status === 'DEAD_STOCK') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-stone-100 text-slate-700 border border-stone-300">
        <PackageX className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{t('statusNotSelling')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-stone-100 text-[#64748B] border border-stone-300">
      <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{t('statusNoInfo')}</span>
    </span>
  );
}
