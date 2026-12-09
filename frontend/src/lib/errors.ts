import axios from 'axios';

const DEFAULT_SERVER_ERROR =
  'Something went wrong on the server. Please try again in a moment.';
const DEFAULT_NETWORK_ERROR =
  'Connection problem — please check your internet connection and try again.';
const DEFAULT_RATE_LIMIT_ERROR =
  'Too many requests. Please wait a moment and try again.';

function sanitizeHumanText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Never surface raw HTML documents or raw JSON/traceback strings to shop owners
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('<!doctype') ||
    lower.startsWith('<html') ||
    lower.startsWith('{') ||
    lower.startsWith('[') ||
    lower.includes('traceback (most recent call last)')
  ) {
    return null;
  }

  return trimmed.length > 260 ? `${trimmed.slice(0, 257)}...` : trimmed;
}

export function extractFriendlyApiError(err: unknown, fallback = 'Request failed. Please try again.'): string {
  if (!axios.isAxiosError(err)) {
    if (err instanceof Error) {
      return sanitizeHumanText(err.message) || fallback;
    }
    return fallback;
  }

  if (!err.response) {
    return DEFAULT_NETWORK_ERROR;
  }

  const { status, data } = err.response;

  if (status >= 500) {
    return DEFAULT_SERVER_ERROR;
  }

  if (status === 429) {
    return DEFAULT_RATE_LIMIT_ERROR;
  }

  if (typeof data === 'string') {
    return sanitizeHumanText(data) || fallback;
  }

  if (Array.isArray(data) && typeof data[0] === 'string') {
    return sanitizeHumanText(data[0]) || fallback;
  }

  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;

    if (typeof record.detail === 'string') {
      const clean = sanitizeHumanText(record.detail);
      if (clean) return clean;
    }

    if (typeof record.message === 'string') {
      const clean = sanitizeHumanText(record.message);
      if (clean) return clean;
    }

    if (Array.isArray(record.non_field_errors) && typeof record.non_field_errors[0] === 'string') {
      const clean = sanitizeHumanText(record.non_field_errors[0]);
      if (clean) return clean;
    }

    for (const [field, val] of Object.entries(record)) {
      let rawMsg: string | null = null;
      if (typeof val === 'string') {
        rawMsg = sanitizeHumanText(val);
      } else if (Array.isArray(val) && typeof val[0] === 'string') {
        rawMsg = sanitizeHumanText(val[0]);
      }

      if (rawMsg) {
        if (
          field === 'non_field_errors' ||
          field === 'items' ||
          field === 'detail' ||
          rawMsg.toLowerCase().startsWith(field.toLowerCase())
        ) {
          return rawMsg;
        }
        const readableField = field.replace(/_/g, ' ');
        return `${readableField}: ${rawMsg}`;
      }
    }
  }

  return fallback;
}
