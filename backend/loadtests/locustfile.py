"""
Locust load test suite for Modulr ERP + POS staging verification.

Simulates realistic concurrent multi-shop POS workloads:
- Login (`POST /api/auth/login/`)
- POS product search & barcode lookup (`GET /api/inventory/products/?search=...`, `by-barcode`)
- List inventory (`GET /api/inventory/products/`)
- View dashboard (`GET /api/dashboard/summary/`)
- Create cash invoice (`POST /api/sales/invoices/` with unique Idempotency-Key)

Safety Policy:
- NEVER runs against production by default: `--host` MUST be passed explicitly and
  known production markers are blocked unless targeting an isolated staging host.
"""

from __future__ import annotations

import itertools
import json
import os
import secrets
import threading
import uuid
from urllib.parse import urlparse

from locust import HttpUser, between, events, task

_RNG = secrets.SystemRandom()

_DEFAULT_BLOCKED_PROD_MARKERS = ('prod.', '.prod.', 'api.modulr', 'app.modulr', 'businezz-erp.com')
_USER_CYCLE_LOCK = threading.Lock()
_ACCOUNT_CYCLE = None


def _load_accounts() -> list[dict[str, str]]:
    raw_json = (os.environ.get('LOADTEST_ACCOUNTS_JSON') or '').strip()
    if raw_json:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, list) or not parsed:
            raise ValueError('LOADTEST_ACCOUNTS_JSON must be a non-empty JSON array of {username, password}.')
        return [
            {'username': str(item['username']), 'password': str(item['password'])}
            for item in parsed
        ]

    username = (os.environ.get('LOADTEST_USERNAME') or '').strip()
    password = os.environ.get('LOADTEST_PASSWORD') or ''
    if not username or not password:
        raise ValueError(
            'Provide LOADTEST_ACCOUNTS_JSON or LOADTEST_USERNAME + LOADTEST_PASSWORD '
            'before running Locust load tests.'
        )
    return [{'username': username, 'password': password}]


def _next_account() -> dict[str, str]:
    global _ACCOUNT_CYCLE
    with _USER_CYCLE_LOCK:
        if _ACCOUNT_CYCLE is None:
            _ACCOUNT_CYCLE = itertools.cycle(_load_accounts())
        return next(_ACCOUNT_CYCLE)


@events.init.add_listener
def validate_staging_host(environment, **kwargs):
    """
    Refuse execution unless an explicit non-production staging `--host` was provided.
    """
    host = (environment.host or '').strip()
    if not host:
        raise SystemExit(
            'ERROR: Explicit staging --host is required (e.g., --host http://127.0.0.1:8000). '
            'Never default load tests against production.'
        )

    parsed = urlparse(host)
    hostname = (parsed.hostname or host).lower()
    extra_blocked = [
        item.strip().lower()
        for item in (os.environ.get('LOADTEST_BLOCKED_HOSTS') or '').split(',')
        if item.strip()
    ]
    blocked_markers = tuple(list(_DEFAULT_BLOCKED_PROD_MARKERS) + extra_blocked)
    if any(marker in hostname for marker in blocked_markers):
        raise SystemExit(
            f"ABORTED: Refusing to run load tests against blocked/production host '{host}'."
        )


class PosMerchantUser(HttpUser):
    """
    Simulates an active POS terminal / shop operator across staging tenants.
    """

    wait_time = between(1.0, 3.0)

    def on_start(self):
        self.account = _next_account()
        self.access_token: str | None = None
        self.sample_products: list[dict] = []
        self._authenticate()
        self._load_sample_catalog()

    def _auth_headers(self) -> dict[str, str]:
        headers = {'X-Requested-With': 'XMLHttpRequest'}
        if self.access_token:
            headers['Authorization'] = f'Bearer {self.access_token}'
        return headers

    def _authenticate(self):
        with self.client.post(
            '/api/auth/login/',
            json={
                'username': self.account['username'],
                'password': self.account['password'],
            },
            headers={'X-Requested-With': 'XMLHttpRequest'},
            name='/api/auth/login/',
            catch_response=True,
        ) as resp:
            if resp.status_code != 200:
                resp.failure(f'Login failed ({resp.status_code})')
                return
            data = resp.json()
            self.access_token = data.get('access')
            if not self.access_token:
                resp.failure('Missing access token in login response')

    def _load_sample_catalog(self):
        if not self.access_token:
            return
        resp = self.client.get(
            '/api/inventory/products/?page=1&page_size=25',
            headers=self._auth_headers(),
            name='/api/inventory/products/ (seed)',
        )
        if resp.status_code == 200:
            results = resp.json().get('results', [])
            if isinstance(results, list):
                self.sample_products = [p for p in results if isinstance(p, dict) and p.get('id')]

    @task(4)
    def search_or_barcode_lookup(self):
        if not self.access_token:
            return
        if self.sample_products:
            chosen = _RNG.choice(self.sample_products)
            barcode = chosen.get('barcode')
            if barcode and _RNG.random() < 0.5:
                self.client.get(
                    f'/api/inventory/products/by-barcode/?code={barcode}',
                    headers=self._auth_headers(),
                    name='/api/inventory/products/by-barcode/',
                )
                return
            term = str(chosen.get('name') or 'a').split()[0][:10]
        else:
            term = 'milk'

        self.client.get(
            f'/api/inventory/products/?search={term}',
            headers=self._auth_headers(),
            name='/api/inventory/products/?search=...',
        )

    @task(3)
    def list_inventory(self):
        if not self.access_token:
            return
        self.client.get(
            '/api/inventory/products/?page=1&page_size=25',
            headers=self._auth_headers(),
            name='/api/inventory/products/',
        )

    @task(2)
    def view_dashboard(self):
        if not self.access_token:
            return
        self.client.get(
            '/api/dashboard/summary/',
            headers=self._auth_headers(),
            name='/api/dashboard/summary/',
        )

    @task(2)
    def create_cash_invoice(self):
        if not self.access_token or not self.sample_products:
            return
        sellable = [
            p
            for p in self.sample_products
            if float(p.get('stock_quantity', 0) or 0) >= 1.0
        ]
        if not sellable:
            return
        chosen = _RNG.choice(sellable)
        headers = {
            **self._auth_headers(),
            'Idempotency-Key': str(uuid.uuid4()),
        }
        payload = {
            'payment_method': 'CASH',
            'discount': '0.00',
            'amount_paid': '0.00',
            'items': [
                {
                    'product_id': chosen['id'],
                    'quantity': '1.000',
                }
            ],
        }
        with self.client.post(
            '/api/sales/invoices/',
            json=payload,
            headers=headers,
            name='/api/sales/invoices/ (cash)',
            catch_response=True,
        ) as resp:
            # Surface 400 insufficient-stock or shift-required explicitly in load stats
            if resp.status_code in (200, 201):
                resp.success()
            elif resp.status_code == 400 and 'insufficient stock' in resp.text.lower():
                self.sample_products = [p for p in self.sample_products if p.get('id') != chosen['id']]
                resp.failure('Product stock depleted during load run')
            else:
                resp.failure(f'Checkout returned {resp.status_code}: {resp.text[:160]}')

    @task(1)
    def refresh_login_session(self):
        # Kept at lowest task weight because `/api/auth/login/` enforces strict 5/min throttling
        if not self.access_token:
            self._authenticate()
