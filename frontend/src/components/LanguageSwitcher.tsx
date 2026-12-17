import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';
import { apiClient } from '../api/client';
import { applyDocumentLanguage } from '../i18n';
import { useAuthStore } from '../stores/authStore';
import type { MeResponse, PreferredLanguage } from '../types/erp';

const LANGUAGES: { code: PreferredLanguage; short: string; label: string }[] = [
  { code: 'en', short: 'EN', label: 'English' },
  { code: 'si', short: 'සිං', label: 'සිංහල' },
  { code: 'ta', short: 'த', label: 'தமிழ்' },
];

interface LanguageSwitcherProps {
  compact?: boolean;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({ compact = false }) => {
  const { i18n, t } = useTranslation();
  const { user, accessToken, setUser } = useAuthStore();
  const [isSaving, setIsSaving] = useState(false);

  const currentLang: PreferredLanguage =
    i18n.language === 'si' || i18n.language === 'ta' ? i18n.language : 'en';

  const handleChange = async (lang: PreferredLanguage) => {
    if (lang === currentLang || isSaving) return;
    applyDocumentLanguage(lang);
    await i18n.changeLanguage(lang);

    if (user && accessToken && navigator.onLine) {
      try {
        setIsSaving(true);
        const res = await apiClient.patch<MeResponse>('/auth/me/', {
          preferred_language: lang,
        });
        setUser({
          ...user,
          preferred_language: res.data.preferred_language ?? lang,
        });
      } catch {
        // Offline or transient issue: keep local language selection active
      } finally {
        setIsSaving(false);
      }
    }
  };

  return (
    <div
      className="inline-flex min-h-11 items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5"
      role="group"
      aria-label={t('nav.languageLabel')}
    >
      {!compact && <Globe className="ml-1.5 h-4 w-4 text-slate-400 shrink-0 hidden sm:block" />}
      {LANGUAGES.map((lang) => {
        const active = currentLang === lang.code;
        return (
          <button
            key={lang.code}
            type="button"
            disabled={isSaving}
            onClick={() => void handleChange(lang.code)}
            aria-pressed={active}
            title={lang.label}
            className={`min-h-9 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
              active
                ? 'bg-blue-700 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {compact ? lang.short : lang.label}
          </button>
        );
      })}
    </div>
  );
};
