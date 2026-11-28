import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import { getLocaleCode } from '../i18n';
import { AppMode, LangCode } from '../types';

interface SpeechAvailability {
  en: boolean;
  hi: boolean;
  mr: boolean;
  gu: boolean;
}

interface AppContextValue {
  lang: LangCode;
  setLang: (l: LangCode, persistToBackend?: boolean) => Promise<void>;
  t: (key: string, opts?: Record<string, unknown>) => string;
  mode: AppMode;
  logicalDate: string;
  geminiConfigured: boolean;
  telegramConfigured: boolean;
  shopName: string;
  refreshHealth: () => Promise<void>;
  switchMode: (next: AppMode) => Promise<void>;
  announcement: string;
  announce: (msg: string) => void;
  speechMuted: boolean;
  setSpeechMuted: (m: boolean) => void;
  speechAvailable: SpeechAvailability;
  speak: (text: string, targetLang?: LangCode) => { spoken: boolean; reason?: string };
  stopSpeaking: () => void;
  refreshTick: number;
  triggerRefresh: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { t: i18nT, i18n } = useTranslation();

  const [lang, setLangState] = useState<LangCode>(() => {
    const saved = localStorage.getItem('kirana_lang');
    return saved && ['en', 'hi', 'mr', 'gu'].includes(saved) ? (saved as LangCode) : 'en';
  });
  const [mode, setMode] = useState<AppMode>('DEMO');
  const [logicalDate, setLogicalDate] = useState<string>('2026-11-05');
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(false);
  const [telegramConfigured, setTelegramConfigured] = useState<boolean>(false);
  const [shopName, setShopName] = useState<string>('Sharma Kirana Store');
  const [announcement, setAnnouncement] = useState<string>('');
  const [speechMuted, setSpeechMuted] = useState<boolean>(false);
  const [speechAvailable, setSpeechAvailable] = useState<SpeechAvailability>({
    en: false,
    hi: false,
    mr: false,
    gu: false,
  });
  const [refreshTick, setRefreshTick] = useState(0);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  const setLang = useCallback(
    async (next: LangCode, persistToBackend = true) => {
      setLangState(next);
      localStorage.setItem('kirana_lang', next);
      document.documentElement.lang = next;
      await i18n.changeLanguage(next);
      if (persistToBackend) {
        api.updateSettings({ preferred_language: next }).catch(() => {});
      }
    },
    [i18n]
  );

  const t = useCallback(
    (key: string, opts?: Record<string, unknown>) => String(opts ? i18nT(key, opts) : i18nT(key)),
    [i18nT]
  );

  const announce = useCallback((msg: string) => {
    setAnnouncement(msg);
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const [h, s] = await Promise.all([api.health(), api.settings()]);
      setMode(h.mode);
      setLogicalDate(h.logical_date);
      setGeminiConfigured(h.gemini_configured);
      setTelegramConfigured(h.telegram_configured);
      if (s.shop?.name) setShopName(s.shop.name);
      const savedLocal = localStorage.getItem('kirana_lang');
      if (!savedLocal && s.shop?.preferred_language && ['en', 'hi', 'mr', 'gu'].includes(s.shop.preferred_language)) {
        const dbLang = s.shop.preferred_language as LangCode;
        setLangState(dbLang);
        await i18n.changeLanguage(dbLang);
      }
    } catch {
      // ignore transient network errors
    }
  }, [i18n]);

  const switchMode = useCallback(
    async (next: AppMode) => {
      await api.switchMode(next);
      await refreshHealth();
      triggerRefresh();
      announce(`Switched to ${next} mode`);
    },
    [refreshHealth, triggerRefresh, announce]
  );

  useEffect(() => {
    document.documentElement.lang = lang;
    i18n.changeLanguage(lang);
    refreshHealth();
  }, [lang, i18n, refreshHealth]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const detectVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      setSpeechAvailable({
        en: voices.some((v) => v.lang.toLowerCase().startsWith('en')),
        hi: voices.some((v) => v.lang.toLowerCase().startsWith('hi')),
        mr: voices.some((v) => v.lang.toLowerCase().startsWith('mr')),
        gu: voices.some((v) => v.lang.toLowerCase().startsWith('gu')),
      });
    };
    detectVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', detectVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', detectVoices);
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const speak = useCallback(
    (text: string, targetLang: LangCode = lang): { spoken: boolean; reason?: string } => {
      if (speechMuted) {
        return { spoken: false, reason: 'muted' };
      }
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return { spoken: false, reason: 'unavailable' };
      }
      const locale = getLocaleCode(targetLang);
      const voices = window.speechSynthesis.getVoices();
      const prefix = targetLang.toLowerCase();
      const matchedVoice = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
      // Never silently speak an incorrect language when regional voice is missing
      if (!matchedVoice) {
        return { spoken: false, reason: 'voice_unavailable' };
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = locale;
      utter.voice = matchedVoice;
      window.speechSynthesis.speak(utter);
      return { spoken: true };
    },
    [lang, speechMuted]
  );

  return (
    <AppContext.Provider
      value={{
        lang,
        setLang,
        t,
        mode,
        logicalDate,
        geminiConfigured,
        telegramConfigured,
        shopName,
        refreshHealth,
        switchMode,
        announcement,
        announce,
        speechMuted,
        setSpeechMuted,
        speechAvailable,
        speak,
        stopSpeaking,
        refreshTick,
        triggerRefresh,
      }}
    >
      {children}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used within AppProvider');
  return ctx;
}
