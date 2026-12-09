"""
Privacy-safe Sentry SDK configuration and PII/secret scrubbing hooks.

Rules:
- Initialized ONLY when `SENTRY_DSN` is explicitly provided and non-empty.
- `send_default_pii=False` at all times.
- Strips Authorization headers, cookies, passwords, tokens, PINs, emails, and
  phone numbers from events before transmission.
- Redacts entire request payloads for `/api/auth/*` and `/api/sales/offline-sync/`.
- Tags events with `shop_public_id` (UUID only — never shop names or phone numbers).
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any
from urllib.parse import urlparse

REDACTED = '[REDACTED]'
MASKED_PHONE = '[REDACTED_PHONE]'

SENSITIVE_HEADER_KEYS = frozenset({
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'x-csrftoken',
    'x-csrf-token',
    'x-api-key',
    'idempotency-key',
})

SENSITIVE_FIELD_SUBSTRINGS = (
    'password',
    'token',
    'secret',
    'refresh',
    'access',
    'csrf',
    'cookie',
    'authorization',
    'approver_pin',
    'manager_approval_pin',
    'pin',
    'phone',
    'mobile',
    'contact_number',
    'email',
)

# Matches Sri Lankan phone formats (+94 77 123 4567, 94771234567, 0771234567, 011-234-5678)
# and common international E.164 numbers while leaving UUIDs / invoice numbers untouched.
PHONE_PATTERN = re.compile(
    r'(?<![\w-])(?:\+?94[\s\-]?[0-9]{2}[\s\-]?[0-9]{3}[\s\-]?[0-9]{4}|0(?:7\d|1\d|2\d|3\d|4\d|5\d|6\d|8\d|9\d)[\s\-]?\d{3}[\s\-]?\d{4})(?![\w-])'
)

# Matches HTTP Bearer / JWT tokens appearing inside log/exception strings
BEARER_PATTERN = re.compile(r'Bearer\s+[A-Za-z0-9\-_\.=]+', re.IGNORECASE)

REDACTED_BODY_PATH_PREFIXES = (
    '/api/auth/',
    '/api/sales/offline-sync',
)

logger = logging.getLogger(__name__)


def _scrub_string(value: str) -> str:
    cleaned = BEARER_PATTERN.sub(f'Bearer {REDACTED}', value)
    cleaned = PHONE_PATTERN.sub(MASKED_PHONE, cleaned)
    return cleaned


def _is_sensitive_key(key: str) -> bool:
    key_lower = key.strip().lower()
    if key_lower == 'shop_public_id':
        return False
    return any(sub in key_lower for sub in SENSITIVE_FIELD_SUBSTRINGS)


def _scrub_value(value: Any, *, key_hint: str = '', depth: int = 0) -> Any:
    if depth > 8:
        return '[TRUNCATED]'

    if key_hint and _is_sensitive_key(key_hint):
        return REDACTED

    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _is_sensitive_key(key_str):
                sanitized[key_str] = REDACTED
            else:
                sanitized[key_str] = _scrub_value(v, depth=depth + 1)
        return sanitized

    if isinstance(value, list):
        return [_scrub_value(item, depth=depth + 1) for item in value]

    if isinstance(value, tuple):
        return [_scrub_value(item, depth=depth + 1) for item in value]

    if isinstance(value, str):
        return _scrub_string(value)

    return value


def _extract_request_path(request_dict: dict[str, Any]) -> str:
    raw_url = str(request_dict.get('url') or '')
    if raw_url:
        parsed = urlparse(raw_url)
        return parsed.path or raw_url
    return str(request_dict.get('path') or '')


def scrub_sentry_event(event: dict[str, Any], hint: dict[str, Any] | None = None) -> dict[str, Any]:
    """
    Sentry `before_send` hook removing PII, credentials, tokens, headers, cookies,
    phone numbers, and sensitive request bodies (`/api/auth/*`, `/api/sales/offline-sync/`).
    """
    # 1. Scrub HTTP request section
    req = event.get('request')
    if isinstance(req, dict):
        headers = req.get('headers')
        if isinstance(headers, dict):
            cleaned_headers = {}
            for k, v in headers.items():
                key_lower = str(k).lower()
                if key_lower in SENSITIVE_HEADER_KEYS:
                    cleaned_headers[k] = REDACTED
                else:
                    cleaned_headers[k] = _scrub_value(v)
            req['headers'] = cleaned_headers

        if 'cookies' in req:
            req['cookies'] = REDACTED

        if 'query_string' in req:
            req['query_string'] = _scrub_value(req['query_string'])

        path = _extract_request_path(req).lower()
        if any(path.startswith(prefix) or prefix in path for prefix in REDACTED_BODY_PATH_PREFIXES):
            if 'data' in req and req['data'] not in (None, ''):
                req['data'] = REDACTED
        elif 'data' in req:
            req['data'] = _scrub_value(req['data'])

        if 'env' in req and isinstance(req['env'], dict):
            cleaned_env = {}
            for k, v in req['env'].items():
                key_lower = str(k).lower()
                if any(s in key_lower for s in ('cookie', 'auth', 'secret', 'password', 'token')):
                    cleaned_env[k] = REDACTED
                else:
                    cleaned_env[k] = _scrub_value(v)
            req['env'] = cleaned_env

    # 2. Strip user PII (keep no email, username, phone, or IP address)
    user_info = event.get('user')
    if isinstance(user_info, dict):
        for pii_key in ('email', 'username', 'ip_address', 'phone', 'name'):
            user_info.pop(pii_key, None)

    # 3. Scrub extra, contexts, tags, exception values, and breadcrumbs
    if isinstance(event.get('extra'), dict):
        event['extra'] = _scrub_value(event['extra'])

    if isinstance(event.get('contexts'), dict):
        event['contexts'] = _scrub_value(event['contexts'])

    tags = event.setdefault('tags', {})
    if isinstance(tags, dict):
        for forbidden_tag in ('shop_name', 'shop_phone', 'phone', 'email', 'username'):
            tags.pop(forbidden_tag, None)
        for tag_key, tag_val in list(tags.items()):
            tags[tag_key] = _scrub_value(tag_val, key_hint=str(tag_key))

        # Attach shop_public_id automatically from request context when available
        if 'shop_public_id' not in tags:
            try:
                from core.audit import get_current_request_context

                ctx = get_current_request_context()
                ctx_user = ctx.get('user')
                shop = getattr(ctx_user, 'shop', None) if ctx_user else None
                shop_pub_id = getattr(shop, 'public_id', None) if shop else None
                if shop_pub_id:
                    tags['shop_public_id'] = str(shop_pub_id)
            except Exception:
                logger.debug('Unable to attach ambient shop_public_id Sentry tag.', exc_info=True)

    breadcrumbs = event.get('breadcrumbs')
    if isinstance(breadcrumbs, dict) and isinstance(breadcrumbs.get('values'), list):
        breadcrumbs['values'] = _scrub_value(breadcrumbs['values'])
    elif isinstance(breadcrumbs, list):
        event['breadcrumbs'] = _scrub_value(breadcrumbs)

    exception_block = event.get('exception')
    if isinstance(exception_block, dict) and isinstance(exception_block.get('values'), list):
        for exc_val in exception_block['values']:
            if isinstance(exc_val, dict) and isinstance(exc_val.get('value'), str):
                exc_val['value'] = _scrub_string(exc_val['value'])

    return event


def attach_sentry_shop_tag(shop: Any) -> None:
    """
    Safely attaches `shop_public_id` (UUID only — never shop name or phone)
    to the active Sentry isolation scope when Sentry is enabled.
    """
    shop_public_id = getattr(shop, 'public_id', None)
    if not shop_public_id:
        return
    try:
        import sentry_sdk

        if sentry_sdk.get_client().is_active():
            sentry_sdk.set_tag('shop_public_id', str(shop_public_id))
    except Exception:
        logger.debug('Unable to attach Sentry shop_public_id tag.', exc_info=True)


def init_sentry(*, debug: bool = False, app_version: str = '1.5.0') -> bool:
    """
    Initializes Sentry SDK ONLY when `SENTRY_DSN` is non-empty.
    Returns True if initialized, False otherwise.
    """
    dsn = (os.environ.get('SENTRY_DSN') or '').strip()
    if not dsn:
        return False

    try:
        import sentry_sdk
        from sentry_sdk.integrations.django import DjangoIntegration
    except ImportError:
        logger.warning("SENTRY_DSN is set, but sentry-sdk is not installed.")
        return False

    raw_sample_rate = (os.environ.get('SENTRY_TRACES_SAMPLE_RATE') or '0.05').strip()
    try:
        traces_sample_rate = max(0.0, min(1.0, float(raw_sample_rate)))
    except ValueError:
        traces_sample_rate = 0.05

    environment = (os.environ.get('SENTRY_ENVIRONMENT') or '').strip() or (
        'development' if debug else 'production'
    )
    release = (os.environ.get('SENTRY_RELEASE') or '').strip() or app_version

    sentry_sdk.init(
        dsn=dsn,
        integrations=[DjangoIntegration()],
        send_default_pii=False,
        traces_sample_rate=traces_sample_rate,
        environment=environment,
        release=release,
        before_send=scrub_sentry_event,
    )
    return True
