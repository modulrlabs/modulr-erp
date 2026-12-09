# Modulr ERP Load Test Suite (`locust`)

Locust scenarios simulating concurrent multi-tenant POS checkout traffic against a **staging** or **local** environment.

> **WARNING:** Never run load tests against production. `locustfile.py` refuses to start unless an explicit staging `--host` URL is provided and blocks known production hostname markers.

## Scenarios Covered

1. **Authenticate** (`POST /api/auth/login/` — note: production/staging enforces a strict `5/min` per-IP login throttle, so raise `THROTTLE_LOGIN_RATE` only on isolated staging if testing high login churn, or spread users across staged shop accounts).
2. **POS Search & Barcode Lookup** (`GET /api/inventory/products/?search=...` and `/api/inventory/products/by-barcode/?code=...`).
3. **List Inventory** (`GET /api/inventory/products/?page=1&page_size=25`).
4. **View Dashboard** (`GET /api/dashboard/summary/`).
5. **Create Cash Invoice** (`POST /api/sales/invoices/` with unique `Idempotency-Key` headers).

## Installation

```bash
cd backend
pip install -r loadtests/requirements.txt
```

## Running Against N Concurrent Shops (Staging)

Pass an explicit `--host` plus credentials for N staging shops via `LOADTEST_ACCOUNTS_JSON` (or a single shop via `LOADTEST_USERNAME` + `LOADTEST_PASSWORD`):

```bash
export LOADTEST_ACCOUNTS_JSON='[
  {"username": "shop1_owner", "password": "StagingPass123!"},
  {"username": "shop2_owner", "password": "StagingPass123!"},
  {"username": "shop3_owner", "password": "StagingPass123!"}
]'

locust -f backend/loadtests/locustfile.py \
  --host https://staging.example.invalid \
  --users 15 \
  --spawn-rate 3 \
  --run-time 2m \
  --headless
```

Or launch the interactive Locust Web UI at `http://localhost:8089`:

```bash
locust -f backend/loadtests/locustfile.py --host http://127.0.0.1:8000
```
