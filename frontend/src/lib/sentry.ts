import * as Sentry from '@sentry/react';

const REDACTED = '[REDACTED]';
const MASKED_PHONE = '[REDACTED_PHONE]';

const SENSITIVE_KEY_PARTS = [
  'password',
  'token',
  'secret',
  'refresh',
  'access',
  'csrf',
  'cookie',
  'authorization',
  'pin',
  'phone',
  'mobile',
  'email',
];

const PHONE_REGEX =
  /(?<![\w-])(?:\+?94[\s-]?[0-9]{2}[\s-]?[0-9]{3}[\s-]?[0-9]{4}|0(?:7\d|1\d|2\d|3\d|4\d|5\d|6\d|8\d|9\d)[\s-]?\d{3}[\s-]?\d{4})(?![\w-])/g;
const BEARER_REGEX = /Bearer\s+[A-Za-z0-9\-_.=]+/gi;

let sentryInitialized = false;

function scrubString(val: string): string {
  return val
    .replace(BEARER_REGEX, `Bearer ${REDACTED}`)
    .replace(PHONE_REGEX, MASKED_PHONE);
}

function isSensitiveKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  if (lower === 'shop_public_id') return false;
  return SENSITIVE_KEY_PARTS.some((part) => lower.includes(part));
}

function scrubUnknown(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') return scrubString(value);
  if (Array.isArray(value)) return value.map((item) => scrubUnknown(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) ? REDACTED : scrubUnknown(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function scrubFrontendSentryEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  if (event.user) {
    delete event.user.email;
    delete event.user.username;
    delete event.user.ip_address;
    const userRecord = event.user as Record<string, unknown>;
    delete userRecord.phone;
    delete userRecord.name;
  }

  if (event.request) {
    if (event.request.headers) {
      event.request.headers = scrubUnknown(event.request.headers) as Record<string, string>;
    }
    if ('cookies' in event.request) {
      event.request.cookies = { redacted: REDACTED };
    }
    if (typeof event.request.url === 'string') {
      const lowerUrl = event.request.url.toLowerCase();
      if (lowerUrl.includes('/api/auth/') || lowerUrl.includes('/api/sales/offline-sync')) {
        event.request.data = REDACTED;
      } else if (event.request.data !== undefined) {
        event.request.data = scrubUnknown(event.request.data);
      }
    }
  }

  if (event.extra) {
    event.extra = scrubUnknown(event.extra) as Record<string, unknown>;
  }

  if (event.contexts) {
    event.contexts = scrubUnknown(event.contexts) as Sentry.Contexts;
  }

  if (event.tags) {
    const cleanTags = { ...event.tags } as Record<string, string | number | boolean>;
    delete cleanTags.shop_name;
    delete cleanTags.phone;
    delete cleanTags.email;
    event.tags = scrubUnknown(cleanTags) as typeof event.tags;
  }

  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => ({
      ...crumb,
      message: typeof crumb.message === 'string' ? scrubString(crumb.message) : crumb.message,
      data: crumb.data ? (scrubUnknown(crumb.data) as Record<string, unknown>) : crumb.data,
    }));
  }

  if (event.exception?.values) {
    event.exception.values = event.exception.values.map((val) => ({
      ...val,
      value: typeof val.value === 'string' ? scrubString(val.value) : val.value,
    }));
  }

  return event;
}

export function initSentry(): boolean {
  const dsn = (import.meta.env.VITE_SENTRY_DSN || '').trim();
  if (!dsn || sentryInitialized) {
    return false;
  }

  const rawRate = Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? '0.05');
  const tracesSampleRate = Number.isFinite(rawRate) ? Math.min(1, Math.max(0, rawRate)) : 0.05;

  Sentry.init({
    dsn,
    environment:
      (import.meta.env.VITE_SENTRY_ENVIRONMENT || '').trim() || import.meta.env.MODE,
    release: (import.meta.env.VITE_APP_RELEASE || '').trim() || '1.5.0',
    tracesSampleRate,
    // Session Replay & default PII disabled strictly to protect customer/merchant POS privacy
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: (event) => scrubFrontendSentryEvent(event),
  });

  sentryInitialized = true;
  return true;
}

export function setSentryShopTag(shopPublicId?: string | null): void {
  if (!sentryInitialized) return;
  if (shopPublicId) {
    Sentry.setTag('shop_public_id', shopPublicId);
  } else {
    Sentry.setTag('shop_public_id', undefined);
  }
}

export function captureFrontendException(error: unknown, componentStack?: string | null): void {
  if (!sentryInitialized) return;
  Sentry.captureException(error, {
    extra: componentStack ? { componentStack } : undefined,
  });
}
