import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Send, Sparkles, Square, Volume2 } from 'lucide-react';
import { api } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { BudgetPlan } from '../types';

const SUPPORTED_AUDIO_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

function pickSupportedAudioMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return SUPPORTED_AUDIO_MIMES.find((m) => MediaRecorder.isTypeSupported(m));
}

export function AskAiCard() {
  const { lang, t, mode, speak, announce } = useAppContext();
  const [textQuestion, setTextQuestion] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [answerText, setAnswerText] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [budgetPlan, setBudgetPlan] = useState<BudgetPlan | null>(null);
  const [voiceWarning, setVoiceWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setAnswerText(null);
    setTranscript(null);
    setBudgetPlan(null);
    setError(null);
  }, [mode]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  const handleAnswerResponse = useCallback(
    (res: { answer_text: string; transcript?: string; budget_plan?: BudgetPlan }) => {
      setAnswerText(res.answer_text);
      setTranscript(res.transcript || null);
      setBudgetPlan(res.budget_plan || null);
      setVoiceWarning(null);
      announce(res.answer_text);
      const sp = speak(res.answer_text, lang);
      if (!sp.spoken && sp.reason === 'voice_unavailable') {
        setVoiceWarning(t('voiceUnavailable'));
      }
    },
    [announce, lang, speak, t]
  );

  const stopRecordingAndAsk = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    setIsRecording(false);
  }, []);

  const startRecording = async () => {
    setError(null);
    setVoiceWarning(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('Microphone recording requires localhost or HTTPS in a supported browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = pickSupportedAudioMime();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 100) return;
        setBusy(true);
        try {
          const form = new FormData();
          const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
          form.append('audio', blob, `question.${ext}`);
          form.append('lang', lang);
          const res = await api.askAssistantVoice(form);
          handleAnswerResponse(res);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to process voice question');
        } finally {
          setBusy(false);
        }
      };

      recorder.start();
      setRecordSeconds(0);
      setIsRecording(true);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s + 1 >= 30) {
            stopRecordingAndAsk();
            return 30;
          }
          return s + 1;
        });
      }, 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microphone permission denied.');
    }
  };

  const handleTextAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = textQuestion.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.askAssistantText(q, lang);
      handleAnswerResponse(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to answer question');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAnswer = async (
    type: 'TODAY_SALES' | 'BEST_SELLERS' | 'WHAT_TO_BUY' | 'LOW_STOCK' | 'WEEKLY_SALES'
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.quickAnswer(type, lang);
      handleAnswerResponse(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quick answer failed');
    } finally {
      setBusy(false);
    }
  };

  const handleReplay = () => {
    if (!answerText) return;
    const sp = speak(answerText, lang);
    if (!sp.spoken && sp.reason === 'voice_unavailable') {
      setVoiceWarning(t('voiceUnavailable'));
    } else {
      setVoiceWarning(null);
    }
  };

  return (
    <section
      aria-labelledby="ask-ai-heading"
      className="bg-white rounded-3xl border border-stone-200 p-5 sm:p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="ask-ai-heading" className="text-lg sm:text-xl font-bold text-[#17221B] flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[#15803D]" aria-hidden="true" />
            <span>{t('askAiTitle')}</span>
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">{t('readOnlyNotice')}</p>
        </div>
      </div>

      {/* Large Microphone Button */}
      <div className="bg-[#F5F7F2] rounded-2xl border border-stone-200 p-5 flex flex-col items-center text-center gap-3">
        <button
          type="button"
          onClick={isRecording ? stopRecordingAndAsk : startRecording}
          disabled={busy}
          aria-label={isRecording ? t('listening') : t('askAiHint')}
          className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full flex items-center justify-center shadow-md transition-colors ${
            isRecording
              ? 'bg-[#DC2626] text-white hover:bg-red-700'
              : 'bg-[#15803D] text-white hover:bg-[#14532D]'
          }`}
        >
          {isRecording ? <Square className="w-8 h-8" /> : <Mic className="w-9 h-9" />}
        </button>
        <div className="text-sm sm:text-base font-semibold text-[#17221B]">
          {busy
            ? t('processing')
            : isRecording
            ? `${t('listening')} (${recordSeconds}s)`
            : t('askAiHint')}
        </div>
      </div>

      {/* Quick Answers (Zero Gemini API Calls) */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-[#64748B]">
          {t('quickAnswersTitle')}
        </div>
        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'TODAY_SALES', label: t('qaTodaySales') },
              { id: 'BEST_SELLERS', label: t('qaBestSellers') },
              { id: 'WHAT_TO_BUY', label: t('qaWhatToBuy') },
              { id: 'LOW_STOCK', label: t('qaLowStock') },
              { id: 'WEEKLY_SALES', label: t('qaWeeklySales') },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              type="button"
              disabled={busy}
              onClick={() => handleQuickAnswer(btn.id)}
              className="px-3.5 py-2.5 rounded-xl bg-[#F5F7F2] border border-stone-200 hover:border-[#15803D] hover:bg-emerald-50 text-xs sm:text-sm font-semibold text-[#17221B] min-h-[44px]"
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Text Fallback Input */}
      <form onSubmit={handleTextAsk} className="flex gap-2">
        <label htmlFor="ask-ai-text" className="sr-only">
          {t('askAiPlaceholder')}
        </label>
        <input
          id="ask-ai-text"
          type="text"
          value={textQuestion}
          onChange={(e) => setTextQuestion(e.target.value)}
          placeholder={t('askAiPlaceholder')}
          className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm min-h-[44px]"
        />
        <button
          type="submit"
          disabled={busy || !textQuestion.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#15803D] text-white text-sm font-semibold hover:bg-[#14532D] min-h-[44px] disabled:opacity-50"
        >
          <Send className="w-4 h-4" aria-hidden="true" />
          <span>{t('askButton')}</span>
        </button>
      </form>

      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-[#DC2626]">
          {error}
        </div>
      )}

      {/* Grounded Answer Display */}
      {answerText && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-3">
          {transcript && (
            <div className="text-xs text-[#64748B]">
              “{transcript}”
            </div>
          )}
          <div className="flex items-start justify-between gap-3">
            <p className="text-base font-medium text-[#17221B] leading-relaxed">{answerText}</p>
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-emerald-300 text-xs font-semibold text-[#14532D] hover:bg-emerald-100 shrink-0 min-h-[44px]"
            >
              <Volume2 className="w-4 h-4" aria-hidden="true" />
              <span>{t('replayAnswer')}</span>
            </button>
          </div>
          {voiceWarning && <div className="text-xs text-amber-800">{voiceWarning}</div>}

          {/* Budget Plan Breakdown if applicable */}
          {budgetPlan && (
            <div className="bg-white rounded-xl border border-emerald-200 p-3 space-y-2 text-sm">
              <div className="font-semibold text-[#14532D]">
                Budget: ₹{budgetPlan.budget_inr.toLocaleString('en-IN')} • Estimated Total: ₹
                {budgetPlan.estimated_total_inr.toLocaleString('en-IN')} • Remaining: ₹
                {budgetPlan.remaining_budget_inr.toLocaleString('en-IN')}
              </div>
              {budgetPlan.recommended_items.length > 0 && (
                <ul className="divide-y divide-stone-100">
                  {budgetPlan.recommended_items.map((it) => (
                    <li key={it.product_id} className="py-1.5 flex justify-between">
                      <span>
                        {it.display_name} — <strong>{it.display_order}</strong>
                      </span>
                      <span className="font-semibold">₹{it.estimated_cost_inr.toLocaleString('en-IN')}</span>
                    </li>
                  ))}
                </ul>
              )}
              {budgetPlan.excluded_items.length > 0 && (
                <div className="text-xs text-[#64748B] pt-1 border-t border-stone-100">
                  Excluded: {budgetPlan.excluded_items.map((e) => `${e.display_name} (${e.reason})`).join('; ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
