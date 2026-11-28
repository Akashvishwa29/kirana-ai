import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import hi from './locales/hi.json';
import mr from './locales/mr.json';
import gu from './locales/gu.json';

export type SupportedLang = 'en' | 'hi' | 'mr' | 'gu';

const saved = typeof window !== 'undefined' ? localStorage.getItem('kirana_lang') : null;
const initialLng: SupportedLang =
  saved && ['en', 'hi', 'mr', 'gu'].includes(saved) ? (saved as SupportedLang) : 'en';

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    hi: { translation: hi },
    mr: { translation: mr },
    gu: { translation: gu },
  },
  lng: initialLng,
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false,
  },
});

export function getLocaleCode(lang: SupportedLang): string {
  if (lang === 'hi') return 'hi-IN';
  if (lang === 'mr') return 'mr-IN';
  if (lang === 'gu') return 'gu-IN';
  return 'en-IN';
}

export function getLocalizedProductLabel(
  item: { name: string; hindi_name?: string | null; name_mr?: string | null; name_gu?: string | null },
  lang: SupportedLang
): string {
  if (lang === 'hi' && item.hindi_name) return item.hindi_name;
  if (lang === 'mr' && item.name_mr) return item.name_mr;
  if (lang === 'gu' && item.name_gu) return item.name_gu;
  return item.name;
}

export default i18n;
