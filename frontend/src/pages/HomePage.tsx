import { useEffect, useState } from 'react';
import { Camera, MessageSquare, Package, Settings, AlertCircle } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { getLocaleCode } from '../i18n';
import { api } from '../services/api';
import { KiranaLogo } from '../components/Logo';
import { AskAiCard } from '../components/AskAiCard';
import { TodaysSalesPanel } from '../components/TodaysSalesPanel';
import { ScanBillModal } from '../components/ScanBillModal';
import { CheckStockModal } from '../components/CheckStockModal';
import { SalesModal } from '../components/SalesModal';
import { TelegramModal } from '../components/TelegramModal';
import { SettingsModal } from '../components/SettingsModal';

export default function HomePage() {
  const { lang, t, mode, logicalDate, shopName, telegramConfigured } = useAppContext();

  const [scanOpen, setScanOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [salesOpen, setSalesOpen] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dailyReports, setDailyReports] = useState(false);
  const [reportTime, setReportTime] = useState('21:00');

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setDailyReports(Boolean(s.scheduler?.enabled));
        if (s.settings?.daily_report_time) setReportTime(s.settings.daily_report_time);
      })
      .catch(() => {});
  }, [settingsOpen, mode]);

  const formattedDate = (() => {
    try {
      const [y, m, d] = logicalDate.split('-').map(Number);
      return new Intl.DateTimeFormat(getLocaleCode(lang), {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(Date.UTC(y, m - 1, d)));
    } catch {
      return logicalDate;
    }
  })();

  return (
    <div className="min-h-screen bg-[#F5F7F2] text-[#17221B] flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-[#14532D] focus:text-white focus:px-4 focus:py-2 focus:rounded-lg"
      >
        {t('skipMain')}
      </a>

      {/* Clear Demo or Live Indicator */}
      {mode === 'DEMO' && (
        <div
          role="status"
          className="bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-xs text-amber-950 flex items-center justify-center gap-2 font-medium"
        >
          <AlertCircle className="w-3.5 h-3.5 text-[#D97706] shrink-0" aria-hidden="true" />
          <span>
            {t('demoNotice')} • {formattedDate}
          </span>
        </div>
      )}

      {/* Simple Top Header */}
      <header className="bg-white border-b border-stone-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <KiranaLogo size={40} />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-lg font-bold text-[#14532D] truncate">
                  {shopName || t('appName')}
                </h1>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    mode === 'DEMO'
                      ? 'bg-amber-50 text-amber-900 border-amber-300'
                      : 'bg-emerald-50 text-[#14532D] border-emerald-300'
                  }`}
                >
                  {mode === 'DEMO' ? t('demoMode') : t('liveMode')}
                </span>
              </div>
              <div className="text-xs text-[#64748B] truncate">
                {t('appName')} • {t('tagline')}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="hidden sm:inline text-xs font-medium text-[#64748B]">{formattedDate}</span>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={t('settings')}
              className="inline-flex items-center justify-center w-11 h-11 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-[#17221B]"
            >
              <Settings className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Single Home Screen */}
      <main id="main-content" tabIndex={-1} className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Section (~65% on Desktop): Scan Stock Bill + Check Stock + Ask Your AI */}
          <div className="lg:col-span-8 space-y-5">
            {/* Two Large Primary Action Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => setScanOpen(true)}
                className="group text-left bg-[#15803D] hover:bg-[#14532D] text-white rounded-3xl p-6 shadow-xs transition-colors flex flex-col justify-between gap-4 min-h-[150px]"
              >
                <div className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center">
                  <Camera className="w-8 h-8" aria-hidden="true" />
                </div>
                <div>
                  <div className="text-xl font-bold">{t('scanBillTitle')}</div>
                  <div className="text-sm text-emerald-50 mt-1">{t('scanBillDesc')}</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setStockOpen(true)}
                className="group text-left bg-white hover:bg-stone-50 text-[#17221B] border border-stone-200 hover:border-[#15803D] rounded-3xl p-6 shadow-xs transition-colors flex flex-col justify-between gap-4 min-h-[150px]"
              >
                <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-[#15803D] flex items-center justify-center">
                  <Package className="w-8 h-8" aria-hidden="true" />
                </div>
                <div>
                  <div className="text-xl font-bold text-[#14532D]">{t('checkStockTitle')}</div>
                  <div className="text-sm text-[#64748B] mt-1">{t('checkStockDesc')}</div>
                </div>
              </button>
            </div>

            {/* Section 3: Ask Your AI */}
            <AskAiCard />
          </div>

          {/* Right Section (~35% on Desktop): Today's Sales */}
          <div className="lg:col-span-4 h-full">
            <TodaysSalesPanel onOpenSalesModal={() => setSalesOpen(true)} />
          </div>
        </div>

        {/* Bottom Section: Compact Daily Telegram Report Status */}
        <section
          aria-label={t('tgTitle')}
          className="bg-white rounded-2xl border border-stone-200 px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-[#15803D] flex items-center justify-center shrink-0">
              <MessageSquare className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-bold text-[#17221B]">
                {t('tgTitle')} · {dailyReports ? t('waBarTime', { time: reportTime }) : t('waScheduleOff')}
              </div>
              <div className="text-xs text-[#64748B]">
                {telegramConfigured ? t('tgConfigured') : t('tgNotConfigured')}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTelegramOpen(true);
              }}
              className="px-4 py-2.5 rounded-xl bg-[#15803D] hover:bg-[#14532D] text-white text-xs sm:text-sm font-semibold min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#15803D]"
            >
              {t('tgSend')}
            </button>
            <button
              type="button"
              onClick={() => {
                setTelegramOpen(true);
              }}
              className="px-4 py-2.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-xs sm:text-sm font-semibold min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#15803D]"
            >
              {t('openReportLive')}
            </button>
          </div>
        </section>
      </main>

      {/* Secondary Dialogs (Off the single main home screen) */}
      <ScanBillModal open={scanOpen} onClose={() => setScanOpen(false)} />
      <CheckStockModal open={stockOpen} onClose={() => setStockOpen(false)} />
      <SalesModal open={salesOpen} onClose={() => setSalesOpen(false)} />
      <TelegramModal open={telegramOpen} onClose={() => setTelegramOpen(false)} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
