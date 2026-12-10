export interface HelpTopicConfig {
  i18nKey: 'pos' | 'inventory' | 'customers' | 'reports' | 'settings' | 'default';
  videoUrl: string;
  tourTargetKey?: 'pos' | 'inventory';
}

const HELP_BASE_VIDEO_URL =
  import.meta.env.VITE_HELP_VIDEO_BASE_URL || 'https://modulrlabs.com/guides';

export const HELP_TOPICS: Record<string, HelpTopicConfig> = {
  '/pos': {
    i18nKey: 'pos',
    videoUrl: `${HELP_BASE_VIDEO_URL}/pos-billing`,
    tourTargetKey: 'pos',
  },
  '/inventory': {
    i18nKey: 'inventory',
    videoUrl: `${HELP_BASE_VIDEO_URL}/inventory-import`,
    tourTargetKey: 'inventory',
  },
  '/customers': {
    i18nKey: 'customers',
    videoUrl: `${HELP_BASE_VIDEO_URL}/customers-credit`,
  },
  '/reports': {
    i18nKey: 'reports',
    videoUrl: `${HELP_BASE_VIDEO_URL}/sales-reports`,
  },
  '/settings': {
    i18nKey: 'settings',
    videoUrl: `${HELP_BASE_VIDEO_URL}/shop-settings`,
  },
};

export function resolveHelpTopic(pathname: string): HelpTopicConfig {
  const matched = Object.keys(HELP_TOPICS).find((prefix) => pathname.startsWith(prefix));
  if (matched) {
    return HELP_TOPICS[matched];
  }
  return {
    i18nKey: 'default',
    videoUrl: HELP_BASE_VIDEO_URL,
  };
}
