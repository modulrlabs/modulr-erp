import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import si from './locales/si.json';
import ta from './locales/ta.json';
import type { PreferredLanguage } from '../types/erp';

export const LANG_STORAGE_KEY = 'modulr_lang';

export function getStoredLanguage(): PreferredLanguage {
  try {
    const raw = localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === 'si' || raw === 'ta' || raw === 'en') {
      return raw;
    }
  } catch {
    // Ignore storage unavailability
  }
  return 'en';
}

export function applyDocumentLanguage(lang: PreferredLanguage): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
    }
  } catch {
    // Ignore
  }
}

const initialLanguage = getStoredLanguage();
applyDocumentLanguage(initialLanguage);

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    si: { translation: si },
    ta: { translation: ta },
  },
  lng: initialLanguage,
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false,
  },
});

export default i18n;
