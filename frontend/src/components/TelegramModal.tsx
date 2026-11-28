import { useCallback, useEffect, useId, useState } from 'react';
import { FileText, RefreshCw, Send, Volume2 } from 'lucide-react';
import { api, TelegramReportPreview } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { NativeDialog } from './NativeDialog';

export function TelegramModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang, t, speak } = useAppContext();
  const confirmationId = useId();
  const [preview, setPreview] = useState<TelegramReportPreview | null>(null);
  const [confirmedHash, setConfirmedHash] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPreview(await api.telegramReportPreview(lang));
    } catch {
      setPreview(null);
      setError(t('tgPreviewError'));
    } finally {
      setLoading(false);
    }
  }, [lang, t]);

  useEffect(() => {
    if (!open) return;
    setConfirmedHash(null);
    setPreview(null);
    setError(null);
    void load();
  }, [open, load]);

  const status = sending ? 'SENDING' : preview?.attempt?.delivery_status;
  const canSend = Boolean(preview?.chat_verified && !loading && !sending &&
    (!status || status === 'FAILED'));
  const checked = Boolean(canSend && confirmedHash === preview?.preview_hash);

  const send = async () => {
    if (!preview || !checked) return;
    setSending(true);
    setError(null);
    setConfirmedHash(null);
    try {
      await api.telegramSendReport({ lang, confirm: true, preview_hash: preview.preview_hash });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('tgFailed'));
    } finally {
      await load();
      setSending(false);
    }
  };

  const statusLabel = {
    SENT: 'tgSent',
    SENDING: 'tgSending',
    FAILED: 'tgFailed',
    OUTCOME_UNKNOWN: 'tgUnknown',
  }[status ?? ''];

  return (
    <NativeDialog open={open} onClose={onClose} title={t('tgTitle')} maxWidthClass="max-w-2xl">
      <section className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-bold text-[#14532D]">
              <FileText className="w-4 h-4" aria-hidden="true" />
              {t('waLiveReport', { date: preview?.report_date ?? '…' })}
            </h2>
            <p className="text-xs text-[#64748B]">
              {preview?.chat_verified ? t('tgVerified') : preview?.configured ? t('tgChatPending') : t('tgNotConfigured')}
            </p>
          </div>
          <div className="flex gap-2">
            {preview && (
              <button type="button" onClick={() => speak(preview.text, lang)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-emerald-300 bg-white px-3 text-xs font-semibold">
                <Volume2 className="w-4 h-4" aria-hidden="true" /> {t('listenAnswer')}
              </button>
            )}
            <button type="button" disabled={loading || sending} onClick={() => { setError(null); void load(); }}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-stone-300 bg-white px-3 text-xs font-semibold">
              <RefreshCw className="w-4 h-4" aria-hidden="true" /> {t('waRefresh')}
            </button>
          </div>
        </div>
        {preview?.bot_username && !preview.chat_verified && (
          <a className="text-sm font-semibold text-[#14532D] underline" href={`https://t.me/${encodeURIComponent(preview.bot_username)}`}
            target="_blank" rel="noreferrer">{t('tgOpenBot')}</a>
        )}
        <pre className="whitespace-pre-wrap break-words rounded-xl border border-emerald-200 bg-white p-3 font-sans text-sm">
          {preview?.text ?? (loading ? t('loading') : t('tgPreviewError'))}
        </pre>
        <div className="space-y-3 rounded-xl border border-emerald-200 bg-white p-3">
          <label htmlFor={confirmationId} className="flex items-center gap-2 text-sm">
            <input id={confirmationId} type="checkbox" checked={checked} disabled={!canSend}
              onChange={(event) => setConfirmedHash(event.target.checked ? preview?.preview_hash ?? null : null)} />
            {t('tgConfirm')}
          </label>
          <button type="button" disabled={!checked} onClick={() => void send()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#15803D] px-4 text-sm font-semibold text-white hover:bg-[#14532D] disabled:opacity-50">
            <Send className="w-4 h-4" aria-hidden="true" /> {t('tgSend')}
          </button>
          {statusLabel && <p role="status" className="text-sm font-semibold">{t(statusLabel)}</p>}
          {(error || preview?.attempt?.error_message || preview?.error) && <p role="alert" className="text-xs text-red-800">
            {error || preview?.attempt?.error_message || preview?.error}
          </p>}
        </div>
      </section>
    </NativeDialog>
  );
}
