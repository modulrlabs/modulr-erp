# Modulr ERP — Project & Architecture Context (`docs/CONTEXT.md`)

**Project:** Businezz ERP + POS Multi-Tenant SaaS (Modulr ERP)  
**Target Market:** Sri Lankan Retail / SMEs (LKR currency `Rs.`, `Asia/Colombo` timezone)  
**Current Branch State (`feat/stage15a-selling-flexibility` / Stage 15A):** Stage 1 (Backend Foundation & Hardening), Stage 2 (Core Frontend MVP F1–F4), Stage 3A (Sales & Profit Summary Reports Backend & Frontend, deployed `v1.1.0`), Stage 3B (Suppliers, GRNs, Supplier Payments Backend & Frontend), Stage 3C (Stock Adjustments & FEFO Batch/Expiry Tracking Backend & Frontend), Stage 4A (Thermal Receipt Printing `80mm`/`58mm` & USB/Bluetooth Barcode Scanner Support), Stage 4C (Free WhatsApp Digital Receipt & Credit Reminder Share via `https://wa.me/`), POS Tax Calculation & Default Cash Payment fixes (`v1.4.2`), Stage 5A (POS Cash Register Shifts & Z-Report Reconciliation — Backend & Frontend), Stage 5B (POS Optional Customer Phone Number & Direct `wa.me/<number>` WhatsApp Receipt Handoff), Stage 5C (Store Operating Expenses, Cash Drawer Expense Deductions & True Net Profit Analytics), Stage 6B (Multi-Tenant SaaS Onboarding, 14-Day Auto-Trial, Non-Destructive Read-Only Subscription Enforcement & Platform SuperAdmin Control Panel), Stage 7A (Public Marketing & 4-Tier LKR Pricing Website, PAYG Add-Ons, `FOUNDER50` Coupon Engine, and Zero-Gateway Instant Trial + Bank Transfer / WhatsApp Checkout Flow), Stage 8 (Internal `20`-Prefix EAN-13 Barcode Generation, `needs_label_reprint` Price-Change Flagging & Dual-Format Label / Shelf Price Tag Print Studio), Stage 9 (Audit-Safe Sales Returns, Partial Refunds, Profit Reversal & Item Exchange), Stage 10 (Supplier Ledger, FIFO/Manual GRN Payment Allocations, Outgoing PD Cheque Reuse, Overpayment Advance Guards, Supplier Return Debit Notes & Payables Aging Reports), Stage 11 (Attack-Resistant Offline-Resilient POS with PWA App Shell, Minimal IndexedDB Cache, Device Binding/Revocation, Sequential SHA-256 Hash-Chained Bills, Idempotent Server-Priced Sync & Owner Reconciliation Queue), Stage 12 (Production Hardening & Observability: privacy-safe Sentry backend/React monitoring, `/api/health/`, Gunicorn 1 GB VPS tuning, `CONN_MAX_AGE` + `GZipMiddleware`, composite tenant DB index audit + N+1 fixes, Locust staging load tests, isolated backup restore verification, operations runbook & bilingual Sri Lanka PDPA `/terms` + `/privacy` legal pages), Stage 13 (Ease-of-Use: Onboarding Templates, Bulk Import, Simple/Advanced UI, `en`/`si`/`ta` i18n), Stage 14 (Subscription Billing Engine, Referrals & SuperAdmin Revenue Analytics), Stage 15A (Selling Flexibility — Multi-Unit Packaging, Price Lists & QR Payment Tender), and Production Server Security Hardening are implemented.

---

## 1. Tech Stack

### Backend (`backend/`)
- **Framework:** Python 3.13, Django 6.1.3, Django REST Framework 3.18.3
- **Auth & Security:** `djangorestframework_simplejwt` 5.5.1, `django-axes` 9.0.0, `argon2-cffi` 25.1.0, `django-cors-headers` 4.9.0
- **Filtering & API Docs:** `django-filter` 26.2, `drf-spectacular` 0.30.0 (OpenAPI 3.0 / Swagger / ReDoc)
- **Database:** PostgreSQL (`psycopg2-binary` 2.9.13) in production/local (`USE_POSTGRES`), SQLite fallback in CI
- **Quality, Observability & Load Tooling:** `ruff` 0.17.6, `bandit` 1.9.4, `pip-audit` 2.10.1, `sentry-sdk[django]` 3.0.2, `@sentry/react`, `locust` (`backend/loadtests/`)

### Frontend (`frontend/`)
- **Framework:** React 19.3.1, TypeScript ~6.0.3, Vite 8.3.x
- **Styling & Icons:** Tailwind CSS 4.3.5 (`@tailwindcss/vite`), `lucide-react` 1.79.0
- **State & Data Fetching:** Zustand 5.1.0 (in-memory auth/RBAC state), TanStack Query (`@tanstack/react-query` 5.108.4), Axios 1.21.1
- **Routing & Math:** `react-router-dom` 7.18.7, `decimal.js` 10.6.0 (`ROUND_HALF_UP` LKR precision)

---

## 2. Repository Structure

```text
businezz-erp/
├── .github/workflows/ci.yml       # Ruff, Bandit, pip-audit, Django test suite
├── ARCHITECTURE.md                # High-level multi-tenant architectural design
├── docs/
│   ├── CONTEXT.md                 # This file — full engineering & feature context
│   ├── PERMISSIONS.md             # Authoritative RBAC v2 registry & 5-role matrix
│   └── RUNBOOK.md                 # Production deploy, rollback, restore, secrets & alerting runbook
├── scripts/
│   └── restore_test.sh            # Isolated Docker throwaway pg_dumpall restore verification script
├── backend/
│   ├── pyproject.toml             # Ruff lint rules (py313, line-length 120)
│   ├── requirements.txt           # Production Python dependencies
│   ├── requirements-dev.txt       # Ruff, Bandit, pip-audit
│   ├── gunicorn.conf.py           # 1 GB RAM VPS tuned Gunicorn config (2 workers x 4 threads, max_requests jitter)
│   ├── loadtests/                 # Staging-only Locust load test suite (locustfile.py + README)
│   ├── config/
│   │   ├── settings.py            # DRF, SimpleJWT, Axes, GZipMiddleware, CONN_MAX_AGE, Sentry, Asia/Colombo TZ
│   │   ├── sentry.py              # Privacy-safe Sentry initialization, header/PII/body scrubbing, shop_public_id tag
│   │   ├── health.py              # Unauthenticated/unthrottled GET /api/health/ DB connectivity endpoint
│   │   └── urls.py                # Root API routing + /api/health/, /api/docs/, /api/redoc/
│   ├── core/                      # Tenancy, Auth, RBAC v2, Staff, ShopSettings, AuditLog
│   ├── inventory/                 # Categories, Products, StockMovement ledger, CSV import
│   ├── purchasing/                # Suppliers, GRNs (Weighted Avg Cost), SupplierPayments
│   └── sales/                     # Customers, Invoices, Returns, CreditPayments, PDCheques, Reports
└── frontend/
    ├── package.json
    └── src/
        ├── App.tsx                # Session restore, focus auth sync, route guards
        ├── index.css              # Tailwind v4 + @media print 80mm/58mm thermal receipt CSS
        ├── types/erp.ts           # Strict TypeScript contracts matching DRF serializers
        ├── lib/                   # money.ts (decimal.js/formatLKR), receipt.ts, whatsapp.ts
        ├── api/                   # apiClient (Axios interceptors), inventory.ts, sales.ts
        ├── stores/authStore.ts    # Memory-only accessToken, permissions[], home routing
        ├── hooks/                 # usePermission, useOnline, useIdleTimeout (15m), useBarcodeScanner
        ├── components/            # Layout, Guards, Can, ThermalReceipt (+ PrintReceiptModal)
        └── features/              # auth, dashboard, pos, invoices, inventory, customers, cheques, staff, settings, reports
```

---

## 3. Core Architecture & Security Rules

### A. Row-Level Multi-Tenancy & Public UUIDs
- **Root Tenant Boundary:** `core.models.Shop` (`public_id`, `is_active`, `enable_credit_module`, `enable_whatsapp_alerts`).
- **Model Isolation:** Business models inherit `core.models.ShopAwareModel` (provides `public_id` UUID, `shop` FK, `created_at`, `updated_at`).
- **ViewSet Isolation:** ViewSets use `core.mixins.ShopScopedViewSetMixin`, which:
  1. Verifies `request.user.is_authenticated` and `user.shop.is_active` (`403` otherwise).
  2. Filters `get_queryset()` by `shop=request.user.shop` (and `is_deleted=False` for soft-delete models).
  3. Injects `shop=request.user.shop` on `perform_create()`.
  4. Sets `lookup_field = 'public_id'` so detail/action URLs always use UUIDs (never sequential integer IDs).

### B. Authentication & Session Security
- **Custom JWT Auth:** `core.authentication.ShopJWTAuthentication` loads `User.objects.select_related('shop__settings')` on every request and rejects inactive users or suspended shops immediately.
- **Token Storage (XSS-Safe):**
  - **Access Token:** Short-lived (`10` minutes), stored **only in memory** inside `useAuthStore` (never written to `localStorage` or `sessionStorage`).
  - **Refresh Token:** Long-lived (`7` days, rotating + blacklisted after rotation), stored in an `HttpOnly` cookie (`/api/auth/token/refresh/`). Cookie endpoints enforce `X-Requested-With: XMLHttpRequest` CSRF protection.
- **Brute-Force Protection (`django-axes`):** Locks out after `5` failed login attempts (`['username', 'ip_address']`) for `15` minutes.
- **Forced Password Change:** Staff created or password-reset by an Owner/Manager have `must_change_password=True`; `EnforcePasswordChange` blocks all non-auth-lifecycle endpoints with `403` (`code: "password_change_required"`), and the frontend redirects to `/change-password`.
- **Frontend Idle Timeout:** `useIdleTimeout` automatically logs out and redirects to `/login` after `15` minutes of inactivity.

### C. RBAC v2 & Modular Feature Flags
See [docs/PERMISSIONS.md](PERMISSIONS.md) for the complete permission table and 5-role matrix.
- **5 Roles (`ROLE_HIERARCHY`):** `OWNER` (100), `MANAGER` (80), `INVENTORY_MANAGER` (60), `ACCOUNTANT` (60, strictly read-only), `CASHIER` (40).
- **Live Permission Evaluation:** `core.rbac.get_effective_permissions(user)` computes effective `module.action` permissions from DB state (`User.role` + `ShopSettings` manager delegation toggles + `Shop.enable_credit_module`).
- **ShopSettings Manager Toggles:**
  - `managers_can_edit_products` -> `inventory.manage_products`
  - `managers_can_view_cost_price` -> `inventory.view_cost_price`
  - `managers_can_view_profit` -> `dashboard.view_profit`
  - `managers_can_manage_purchasing` -> `purchasing.manage`
  - `managers_can_manage_cashiers` -> `staff.manage_cashiers_only`
- **Feature-Flag Gating:** When `shop.enable_credit_module` is `False`, all `credit.*` and `cheques.*` permissions are stripped server-side for every role (including `OWNER`), and frontend routes/nav links are gated via `FeatureGuard`.

### D. Financial Precision, Tax & Immutability
- **Zero Floating-Point Money Math:** Backend uses Python `Decimal` (`ROUND_HALF_UP`); frontend uses `decimal.js` via `frontend/src/lib/money.ts` (`parseMoney`, `parseQuantity`, `formatLKR`, `sumMoney`, `multiplyMoney`, `subtractMoney`). Never use JS `Number` or `parseFloat` for currency/quantities.
- **Tax & Discount Rules:** `ShopSettings` configures `tax_mode` (`NONE`, `INCLUSIVE`, `EXCLUSIVE`), `tax_rate_pct`, `tax_label`, and `cashier_max_discount_pct`. `/api/auth/login/` and `/api/auth/me/` expose shop tax config (`tax_mode`, `tax_rate_pct`, `tax_label`) and `enable_credit_module` so the POS Order Summary mirrors backend `EXCLUSIVE`/`INCLUSIVE` tax math (`ROUND_HALF_UP`), defaults empty `CASH`/`CARD` `amount_paid` to the tax-adjusted `grandTotal`, and surfaces exact DRF validation errors. Checkout snapshots tax configuration onto each `Invoice` so subsequent settings edits never alter historical bills.
- **Cost Snapshots:** `InvoiceItem.cost_price_at_sale` and `SalesReturnItem.cost_price_at_sale` freeze wholesale cost at checkout time for historical gross profit/COGS reports.
- **Idempotent POS Checkout:** `POST /api/sales/invoices/` accepts an `Idempotency-Key` header (`unique_shop_idempotency_key` constraint) to prevent duplicate invoices on network retries.
- **Immutable Audit & Ledgers:**
  - `AuditLog`, `StockMovement`, and `Invoice` forbid `UPDATE`/`DELETE` at the model/queryset/viewset level.
  - Invoices are reversed only via `POST /api/sales/invoices/{public_id}/void/` or `POST /api/sales/invoices/{public_id}/return/` (restoring stock and reversing customer credit debt).
  - `Category`, `Product`, and `Customer` use `SoftDeleteModelMixin` + `SoftDeleteViewSetMixin` (`DELETE` sets `is_deleted=True`, `/restore/` restores; deleting a customer with `total_credit_balance > 0` returns `400`).

### E. Timezone Discipline (`Asia/Colombo`)
- `settings.py` sets `TIME_ZONE = 'Asia/Colombo'` (`UTC+05:30`) and `USE_TZ = True`.
- PostgreSQL `created_at__date` queries evaluate in `Asia/Colombo` local time.
- **Rule:** Always use `timezone.localdate()` (backend Python/tests) and local calendar date helpers (frontend) instead of `timezone.now().date()` or `.toISOString().slice(0, 10)` to avoid `00:00–05:30 IST` midnight mismatches.

---

## 4. Backend API Reference

Pagination uses `core.pagination.StandardResultsSetPagination` (`page_size=25`, `?page=`, `?page_size=` up to `100`) across list endpoints and `/api/sales/pd-cheques/upcoming/`. Interactive docs are served at `/api/docs/` (Swagger) and `/api/redoc/`.

### Auth, Health, Staff, Settings & Audit (`core` / `config`)
- `GET /api/health/` — Public uptime & DB connectivity probe (`status`, `db`, `version`; `200` on `SELECT 1` ok, `503` on DB failure; exempt from auth, throttling, and subscription write-lock)
- `POST /api/auth/register/` — Register a new shop + initial `OWNER` (optional `selected_plan`, `billing_cycle`, `coupon_code`; atomic `PromoCoupon` redemption + 14-day full-feature trial)
- `GET /api/public/promo-status/?code=FOUNDER50` — Public coupon status check (`valid`, `discount_percent`, `duration_months`, `max_redemptions`, `redeemed_count`, `spots_remaining`)
- `POST /api/core/subscription/submit-payment/` — Shop `OWNER` submits bank transfer `payment_reference`, `requested_plan`, `billing_cycle` (+ optional `coupon_code`) for SuperAdmin 1-click activation
- `POST /api/auth/login/` — Obtain in-memory `access` token, HttpOnly refresh cookie, `user`, `shop`, `permissions[]`, `must_change_password`
- `POST /api/auth/token/refresh/` — Rotate refresh cookie and return fresh `access` token (`X-Requested-With` required)
- `POST /api/auth/logout/` — Blacklist refresh token and clear cookie
- `GET /api/auth/me/` — Current user, normalized shop + feature flags, live `permissions[]`, `must_change_password`
- `POST /api/auth/change-password/` — Update password and clear `must_change_password`
- `POST /api/auth/approval-pin/` — Set or clear 4–8 digit `manager_approval_pin` (`OWNER` / `MANAGER`) for authorizing cashier sales returns
- `GET, POST /api/staff/` | `GET, PATCH /api/staff/{public_id}/` — Staff list/create/role update (`username` immutable; `DELETE` returns `405`; race-safe last-`OWNER` lock)
- `POST /api/staff/{public_id}/deactivate/` | `/reactivate/` | `/reset-password/`
- `GET, PATCH /api/core/shop-settings/` — Tax, cashier discount cap, shift/phone/return/supplier-alert/offline policy (`return_window_days`, `require_manager_approval_for_returns`, `whatsapp_supplier_alerts_enabled`, `offline_mode_enabled`, `allow_offline_credit_sales`), and manager delegation toggles (`settings.manage_shop`)
- `POST /api/core/pos-devices/register/` | `GET /api/core/pos-devices/` | `POST /api/core/pos-devices/{public_id}/revoke/` — Offline terminal binding (`DEV01`, `DEV02`..., 72h grant expiration) and `OWNER`/`MANAGER` remote revocation (`403 DEVICE_REVOKED` + `POS_DEVICE_REVOKED` audit log)
- `GET /api/core/audit-logs/` — Immutable audit log viewer (`audit.view_all` or `audit.view_staff`; filters: `action`, `actor__public_id`, `date_from`, `date_to`, `search`)
- `GET /api/platform/shops/` — Platform SuperAdmin tenant directory + system-wide aggregate metrics (`total_shops`, `active_shops`, `trial_shops`, `expired_shops`, `total_users`, `total_invoices_system_wide`; requires `is_superuser=True`)
- `PATCH /api/platform/shops/{id}/subscription/` — Platform SuperAdmin plan, expiry/trial extension, `max_staff`, and feature flag management (`PLATFORM_SUBSCRIPTION_UPDATED` audit log)

### Inventory (`inventory`)
- `GET, POST /api/inventory/categories/` | `GET, PATCH, DELETE /api/inventory/categories/{public_id}/` | `POST .../restore/`
- `GET, POST /api/inventory/products/` | `GET, PATCH, DELETE /api/inventory/products/{public_id}/` | `POST .../restore/` (supports `?search=`, `?category=`, `?low_stock=true`, `?ordering=`; auto-generates shop-unique `'20'`-prefix EAN-13 on blank/empty barcode; auto-sets `needs_label_reprint=True` when `selling_price` changes)
- `GET /api/inventory/products/by-barcode/?code=<barcode>`
- `POST /api/inventory/products/{public_id}/generate-barcode/` | `POST /api/inventory/products/generate-missing-barcodes/` (`inventory.manage_products` — single & bulk internal `'20'`-prefix EAN-13 generator)
- `POST /api/inventory/products/mark-labels-printed/` (`inventory.manage_products` — resets `needs_label_reprint=False` for `{ product_ids: [...] }`)
- `POST /api/inventory/products/{public_id}/adjust-stock/` (`inventory.adjust_stock`)
- `POST /api/inventory/products/upload-csv/` (`multipart/form-data` with `file`; columns: `name, barcode, category, cost_price, selling_price, stock_quantity, reorder_level`)
- `GET /api/inventory/batches/` | `GET /api/inventory/batches/{public_id}/` (`ProductBatch` FEFO-ordered; supports `?product=`, `?has_stock=true`, `?expiring_within_days=<int>`; strips `unit_cost` without `inventory.view_cost_price`)
- `GET, POST /api/inventory/adjustments/` | `GET /api/inventory/adjustments/{public_id}/` (immutable `StockAdjustment`: `DAMAGE`, `EXPIRED`, `THEFT_LOSS`, `AUDIT_CORRECTION`, `RETURN_TO_SUPPLIER`; `DELETE` returns `405`; updates `Product` + optional `ProductBatch`, creates `StockMovement` + `STOCK_ADJUSTED` `AuditLog`)

### Purchasing, GRNs & Supplier Payables (`purchasing`)
- `GET, POST /api/purchasing/suppliers/` | `GET, PATCH, DELETE /api/purchasing/suppliers/{public_id}/` | `POST .../restore/` (`?has_payable=true`, `?search=`, `?ordering=`; derives `total_payable_balance` & `advance_credit_balance` dynamically from `SupplierLedgerEntry`; blocks deletion when balance > 0)
- `GET /api/purchasing/suppliers/{public_id}/ledger/` — Full supplier statement (`supplier`, open unpaid GRNs with `age_days`/`remaining_unpaid`, and chronological immutable `SupplierLedgerEntry` history with running balance)
- `GET, POST /api/purchasing/grns/` | `GET /api/purchasing/grns/{public_id}/` (`?supplier=<uuid>`, `?payment_method=`, `?date_from=`, `?date_to=`, `?search=`; atomic Weighted Average `Product.cost_price` update, `StockMovement` `PURCHASE`, immutable `GRN_PURCHASE` ledger entry, automatic prior `ADVANCE_ADJUSTMENT` settlement; `DELETE` returns `405`)
- `GET, POST /api/purchasing/payments/` | `GET /api/purchasing/payments/{public_id}/` | `POST /api/purchasing/payments/{public_id}/reverse/` (`?supplier=`, `?status=POSTED|REVERSED`, `?payment_method=`, `?date_from=`, `?date_to=`; sequential `SP-XXXXX` vouchers, FIFO or manual `SupplierPaymentAllocation` per GRN, `allow_advance` overpayment guard, `CHEQUE` auto-creating outgoing `PDCheque`, atomic `PAYMENT_REVERSAL` + cancelling uncleared outgoing cheques while blocking `CLEARED` reversal; `DELETE` returns `405`)
- `GET, POST /api/purchasing/returns/` | `GET /api/purchasing/returns/{public_id}/` (immutable Supplier Return / Debit Notes `DN-XXXXX`, validates unsold `Product.stock_quantity` & optional `ProductBatch`, posts `SUPPLIER_RETURN` `StockMovement` & ledger credit reducing payable; `DELETE` returns `405`)
- `GET /api/purchasing/ledger/` — Paginated immutable shop `SupplierLedgerEntry` feed (`?supplier=`, `?entry_type=`, `?date_from=`, `?date_to=`)
- `GET /api/purchasing/reports/payables-aging/` — `0–30`, `31–60`, `60+` day supplier aging buckets + Upcoming Outgoing PD Cheques (Next 7 Days) + `whatsapp_supplier_alerts_enabled` flag (strictly denies `CASHIER` with `403`)

### Sales, Credit, Cheques, Dashboard & Reports (`sales`)
- `GET /api/dashboard/summary/` — Role-tailored summary returning only permitted sections (`operational`, `profit`, `cashier`, `inventory`, `finance`)
- `GET /api/sales/dashboard/` — Legacy/analytics endpoint (`dashboard.view_owner`)
- `GET, POST /api/sales/invoices/` | `GET /api/sales/invoices/{public_id}/` (`?status=`, `?payment_method=`, `?is_offline_synced=`, `?sync_review_status=`, `?date_from=`, `?date_to=`, `?search=`, `?ordering=`; `DELETE` returns `405`; auto-links active `RegisterShift` & enforces `ShopSettings.require_pos_shift`)
- `POST /api/sales/offline-sync/` (`30/min` scoped throttle, max `50` bills/batch) — Attack-resistant idempotent server-priced sync (`client_uuid` dedupe, `(device_id, sequence_number)` sorting, server price/discount-cap/tax recalculation raising `PRICE_MISMATCH`, 72h grant check `REVOKED_OR_EXPIRED_GRANT`, 72h drift `CLOCK_SKEW`, monotonic sequence + SHA-256 chain check `SEQUENCE_GAP` / `HASH_CHAIN_BROKEN`, negative-stock-tolerant `STOCK_CONFLICT`, credit guards `OFFLINE_CREDIT_DISABLED` / `CREDIT_LIMIT_EXCEEDED`, revoked device `403`)
- `GET /api/sales/offline-sync/review-queue/` | `POST /api/sales/offline-sync/{public_id}/resolve/` (`OWNER`/`MANAGER` only — reconciliation queue for `PENDING_REVIEW`, `FLAGGED`, `STOCK_CONFLICT` offline bills + `OFFLINE_SYNC_RESOLVED` audit log)
- `GET /api/sales/shifts/` | `GET /api/sales/shifts/active/` | `POST /api/sales/shifts/open/` | `POST /api/sales/shifts/{public_id}/close/` (24/7 per-counter register sessions, live cash/card/credit drawer totals, cash drawer expense payout deduction `cash_expenses_total`, cash refund deduction `cash_refunds_total`, atomic close variance reconciliation + Z-Report, and `SHIFT_OPENED`/`SHIFT_CLOSED` audit logs)
- `GET, POST /api/sales/expenses/` | `GET, PATCH, DELETE /api/sales/expenses/{public_id}/` | `GET /api/sales/expenses/summary/` (`?category=`, `?payment_method=`, `?date_from=`, `?date_to=`, `?start_date=`, `?end_date=`; soft-delete only; optional `paid_from_drawer` link to open `RegisterShift`; `EXPENSE_CREATED`/`EXPENSE_UPDATED` audit logs)
- `POST /api/sales/invoices/{public_id}/void/` (`sales.void_invoice`)
- `POST /api/sales/invoices/{public_id}/return/` (`sales.return_invoice`)
- `GET, POST /api/sales/returns/` | `GET /api/sales/returns/{public_id}/` (`CN-XXXXX` sequential credit notes, proportional discount allocation, `RESTOCK`/`DAMAGED` stock & `RETURN_RESTOCK`/`DAMAGED_WRITEOFF` movements, `CASH`/`CUSTOMER_CREDIT`/`EXCHANGE` settlement with replacement `exchange_invoice`, `return_window_days` & cashier inline `OWNER`/`MANAGER` approval guard, `RegisterShift` cash refund deduction, `SALES_RETURN_CREATED` audit log, `DELETE` returns `405`)
- `GET, POST /api/sales/customers/` | `GET, PATCH, DELETE /api/sales/customers/{public_id}/` | `POST .../restore/` (`?has_credit=true`, `?search=`, `?ordering=`)
- `GET, POST /api/sales/credit-payments/` (`CASH`, `BANK_TRANSFER`, `CHEQUE`)
- `GET, POST /api/sales/pd-cheques/` | `GET, PATCH, DELETE /api/sales/pd-cheques/{public_id}/` | `GET /api/sales/pd-cheques/upcoming/` (Unified Customer `INCOMING` & Supplier `OUTGOING` PD cheques with `?direction=`, `CANCELLED` state, and 7-day `PENDING` alerts)
- `GET /api/sales/reports/summary/` — Aggregated net/gross sales, discounts, tax, returns, voided totals, payment breakdown, daily trend (`?date_from=&date_to=`)
- `GET /api/sales/reports/profit/` — Net revenue, net COGS (from `cost_price_at_sale`), gross profit, operating expenses (`total_expenses`), true net profit (`net_profit`, `net_margin_pct`), daily profit trend, top products (`?limit=20`, max `100`)
- `GET /api/sales/reports/returns-by-cashier/` — Fraud monitoring breakdown by cashier (`return_count`, `exchange_count`, `total_refund_amount`, `cash_refunded`, `damaged_qty`/`damaged_value`, `approving_managers`)
- `GET /api/sales/reports/export/` — Formula-injection-escaped CSV export (`?report_type=summary|profit&date_from=&date_to=`)

---

## 5. Frontend Routes & Features (`frontend/src/`)

| Route | Component | Access Guard | Role Default Home |
| :--- | :--- | :--- | :--- |
| `/` | `LandingPage` | Public | Public Marketing & 4-Tier LKR Pricing Website (`FOUNDER50` + PAYG) |
| `/terms` | `TermsPage` | Public | Bilingual (EN + සිංහල) SaaS Terms of Service template (`TODO: legal review`) |
| `/privacy` | `PrivacyPage` | Public | Bilingual (EN + සිංහල) Privacy Policy aligned with Sri Lanka PDPA No. 9 of 2022 (`TODO: legal review`) |
| `/login` | `LoginPage` | `PublicOnlyRoute` | — |
| `/register`, `/checkout` | `RegisterShopPage` | Public (2-step Zero-Gateway Trial + Bank Transfer Checkout) | — |
| `/change-password` | `ChangePasswordPage` | `ProtectedRoute` | Forced if `mustChangePassword` |
| `/forbidden` | `ForbiddenPage` | `ProtectedRoute` | — |
| `/dashboard` | `DashboardPage` | `PermissionGuard` (`dashboard.*`) | `OWNER`, `MANAGER`, `ACCOUNTANT` |
| `/pos` | `PosCheckoutPage` | `PermissionGuard` (`sales.pos_checkout`) | `CASHIER` |
| `/invoices` | `InvoicesPage` (+ `InvoiceDetailModal`, `ReturnExchangeModal`, `OfflineSyncReviewTab`) | `PermissionGuard` (`sales.view_*_invoices`) | — |
| `/reports` | `ReportsPage` (`Summary`, `Profit`, `Returns by Cashier`) | `PermissionGuard` (`dashboard.view_owner/operational/finance/profit`) | — |
| `/expenses` | `ExpensesPage` (+ `ExpenseModal`) | `PermissionGuard` (`expenses.view` \| `expenses.manage`) | — |
| `/inventory` | `InventoryPage` (+ `CsvImportModal`, `LabelPrintModal`) | `PermissionGuard` (`inventory.view_products`) | `INVENTORY_MANAGER` |
| `/purchasing` | `PurchasingPage` (+ `NewGRNModal`, `SupplierPaymentModal`, `SupplierReturnModal`, `SupplierLedgerModal`, `PayablesDocumentReceipt`, `SupplierReturnsTab`, `PayablesAgingTab`) | `PermissionGuard` (`purchasing.view` \| `purchasing.manage`) | — |
| `/customers` | `CustomersPage` | `FeatureGuard('enable_credit_module')` + `PermissionGuard` | — |
| `/cheques` | `ChequesPage` (Unified `INCOMING` Customer & `OUTGOING` Supplier PD Cheques) | `FeatureGuard('enable_credit_module')` + `PermissionGuard('cheques.view')` | — |
| `/staff` | `StaffPage` | `PermissionGuard` (`staff.manage*`) | — |
| `/settings` | `SettingsPage` | `PermissionGuard` (`settings.manage_shop` / `audit.view_*`) | — |
| `/platform-admin` | `PlatformAdminPage` | `SuperUserGuard` (`user.is_superuser === true`) | `is_superuser` + `shop=null` (`Platform Control` pure sidebar, tenant routes guarded via `TenantShopGuard`) |

Key UI conventions:
- **Tablet/Phone-first:** Minimum `44px` (`min-h-[44px]`) touch targets; responsive card lists on mobile (`md:hidden`) and tables on desktop (`hidden md:block`).
- **Offline PWA & Security (`vite-plugin-pwa`, `lib/offlineDb.ts`):** Service worker caches only immutable app-shell assets (`navigateFallback: '/index.html'`, denylisting `/api/` and `/admin/`). IndexedDB stores ONLY minimal non-sensitive product catalog fields (and customer credit limits only when `allow_offline_credit_sales` is enabled) — **never** `cost_price`, JWTs, refresh cookies, or cross-shop records — and purges product/customer caches & offline grants on logout (`clearAuth`). Offline POS bills generate `DEVxx-000001` monotonic IDs + Web Crypto `SHA-256` chains and auto-sync when online.
- **Thermal Printing:** `index.css`, `ThermalReceipt.tsx`, and `CreditNoteReceipt.tsx` render `#printable-receipt` for `80mm`/`58mm` thermal receipts & credit notes (`modulr_receipt_width` in `localStorage`); `Layout.tsx` and page wrappers apply `print:hidden` to navigation/page chrome.
- **Barcode Scanning:** `useBarcodeScanner.ts` captures rapid HID keyboard-wedge scans (`< 50ms`, min 4 chars) without interrupting inputs, alongside POS search-bar `Enter` matching and Web Audio API scan beep (`modulr_pos_sound_muted`).
- **WhatsApp Deep Links (`lib/whatsapp.ts`):** Formats Sri Lankan numbers (`077...` -> `9477...`), builds plain-text receipt & customer credit reminder summaries using `money.ts`, captures optional `Invoice.customer_phone` at POS (gated by `ShopSettings.enable_pos_customer_phone` and auto-filled from linked customers), and opens direct `https://wa.me/<number>?text=...` chats (with generic `https://wa.me/?text=...` fallback) from POS checkout, Invoice Detail, and Customers & Credit Ledger.
- **Permission Refresh:** `App.tsx` runs a `['auth', 'me']` TanStack Query with `refetchOnWindowFocus: true`, and `client.ts` triggers `syncAuthMe()` in the background on `403` responses.
- **Error Monitoring, Resilience & Legal Safeguards (Stage 12):**
  - `@sentry/react` initializes in `main.tsx` ONLY when `VITE_SENTRY_DSN` is set (`sendDefaultPii: false`, session replay disabled, emails/phones/tokens scrubbed in `beforeSend`, non-PII `shop_public_id` tag only). `AppErrorBoundary` displays a friendly Sinhala/English reload screen on render faults.
  - `apiClient` triggers accessible native `popover="manual"` (with fixed-layer fallback) error toasts via `ToastContainer` / `toastStore` on `5xx` or unexpected network failures, and `lib/errors.ts` strips raw JSON/HTML/tracebacks before rendering any error message to shop owners.
  - Bilingual `/terms` & `/privacy` pages (`TODO: legal review` markers) are linked from the landing page footer and enforced via a required checkbox on `/register`.

---

## 6. Observability, Performance Tuning, DB Index Audit & Operations (`Stage 12`)

### Environment Variables
- `SENTRY_DSN` — Backend Django Sentry DSN (Sentry stays disabled when unset/empty)
- `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`, `SENTRY_TRACES_SAMPLE_RATE` (default `0.05`)
- `APP_VERSION` (default `1.5.0`, reported by `GET /api/health/`)
- `DB_CONN_MAX_AGE` (default `60`s), `DB_CONN_HEALTH_CHECKS` (default `True`)
- `THROTTLE_ANON_RATE` (`60/min`), `THROTTLE_USER_RATE` (`300/min`), `THROTTLE_LOGIN_RATE` (`5/min`), `THROTTLE_REGISTER_RATE` (`5/hour`), `THROTTLE_OFFLINE_SYNC_RATE` (`30/min`), `THROTTLE_BULK_IMPORT_RATE` (`20/min`)
- `GUNICORN_WORKERS` (`2`), `GUNICORN_THREADS` (`4`), `GUNICORN_TIMEOUT` (`60`), `GUNICORN_MAX_REQUESTS` (`1000`), `GUNICORN_MAX_REQUESTS_JITTER` (`100`) — configured in `backend/gunicorn.conf.py` for a 1 GB RAM VPS alongside `django.middleware.gzip.GZipMiddleware`
- `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT`, `VITE_APP_RELEASE`, `VITE_SENTRY_TRACES_SAMPLE_RATE` (default `0.05`)

### Composite Database Indexes Added (Tenant `shop` First)
| Model | Index Name | Fields | Query Path Optimized |
| :--- | :--- | :--- | :--- |
| `core.Shop` | `core_shop_sub_dt_idx` | `['subscription_status', '-created_at']` | SuperAdmin subscription status filter & sorting |
| `core.AuditLog` | `core_audit_shop_act_dt_idx` | `['shop', 'action', '-created_at']` | Filtered audit log viewer by shop + action + date range |
| `inventory.Product` | `inv_prod_shop_del_name_idx` | `['shop', 'is_deleted', 'name']` | Active shop product list & name prefix lookup |
| `inventory.Product` | `inv_prod_shop_del_barc_idx` | `['shop', 'is_deleted', 'barcode']` | Fast shop-scoped barcode lookup (`by-barcode` & POS scanner) |
| `inventory.Product` | `inv_prod_shop_del_sku_idx` | `['shop', 'is_deleted', 'sku']` | Fast shop-scoped optional SKU search & uniqueness checks |
| `inventory.Product` | `inv_prod_shop_del_cat_idx` | `['shop', 'is_deleted', 'category']` | Active product filtering by category per shop |
| `inventory.StockMovement` | `inv_mov_shop_created_idx` | `['shop', '-created_at']` | Recent stock movements dashboard feed per shop |
| `inventory.ProductBatch` | `inv_batch_shop_exp_rem_idx` | `['shop', 'expiry_date', 'quantity_remaining']` | Shop-wide FEFO `expiring_within_days` & `has_stock=true` queries |
| `inventory.ProductUnit` | `inv_unit_shop_prod_act_idx` | `['shop', 'product', 'is_active', 'sort_order']` | Active packaging unit prefetching per product |
| `inventory.ProductUnit` | `inv_unit_shop_act_barc_idx` | `['shop', 'is_active', 'barcode']` | Fast POS unit-barcode lookup & combined barcode collision guard |
| `inventory.StockAdjustment` | `inv_adj_shop_created_idx` | `['shop', '-created_at']` | Stock adjustments history ordered newest-first per shop |
| `sales.PriceList` | `sales_pl_shop_act_def_idx` | `['shop', 'is_active', 'is_default']` | Shop default & active price list resolution |
| `sales.PriceListItem` | `sales_pli_lookup_idx` | `['shop', 'price_list', 'product', 'unit', 'min_qty']` | Canonical `resolve_line_price` quantity-tier pricing lookup |
| `sales.Customer` | `sales_cust_shop_del_ph_idx` | `['shop', 'is_deleted', 'phone']` | Customer lookup by phone per shop |
| `sales.Customer` | `sales_cust_shop_del_nm_idx` | `['shop', 'is_deleted', 'name']` | Customer directory ordered list & name search |
| `sales.Customer` | `sales_cust_shop_del_cr_idx` | `['shop', 'is_deleted', 'total_credit_balance']` | `?has_credit=true` filter & shop credit totals |
| `sales.Invoice` | `sales_inv_shop_created_idx` | `['shop', '-created_at']` | Invoice list by shop + date range & default `-created_at` sort |
| `sales.Invoice` | `sales_inv_shop_stat_dt_idx` | `['shop', 'status', '-created_at']` | Status-filtered invoice history & non-voided profit/sales reports |
| `sales.Invoice` | `sales_inv_shop_off_rev_idx` | `['shop', 'is_offline_synced', 'sync_review_status', '-created_at']` | Offline Sync Review Queue & reconciliation badge count |
| `sales.Invoice` | `sales_inv_shop_payref_idx` | `['shop', 'payment_reference', '-created_at']` | 48-hour duplicate QR transaction reference detection |
| `sales.InvoiceItem` | `sales_invitem_shop_inv_idx` | `['shop', 'invoice']` | Shop-scoped invoice line-item joins & prefetching |
| `sales.InvoiceItem` | `sales_invitem_shop_prod_idx` | `['shop', 'product']` | Top-moving products & per-product profit report aggregations |
| `sales.CreditPayment` | `sales_credpay_shop_cust_dt_idx` | `['shop', 'customer', '-created_at']` | Customer credit settlement history ordered newest-first |
| `sales.PDCheque` | `sales_pdc_shop_stat_due_idx` | `['shop', 'status', 'due_date']` | 7-day upcoming PD cheques alert & dashboard counter |
| `sales.PDCheque` | `sales_pdc_shop_dir_due_idx` | `['shop', 'direction', 'due_date']` | Incoming customer vs outgoing supplier cheque views |
| `purchasing.GRN` | `purch_grn_shop_recv_idx` | `['shop', '-received_date', '-created_at']` | GRN list & date filtering per shop |
| `purchasing.GRN` | `purch_grn_shop_sup_recv_idx` | `['shop', 'supplier', 'received_date']` | Payables aging & open supplier GRN statement |
| `purchasing.SupplierLedgerEntry` | `purch_led_shop_dt_idx` | `['shop', '-created_at', '-id']` | Shop-wide AP ledger feed ordered newest-first |

### N+1 Query Fixes Verified by `assertNumQueries`
- `InvoiceViewSet` & `OfflineSyncReviewQueueView`: Added `select_related('shop', 'voided_by', ...)` and `Prefetch('returns', queryset=SalesReturn.objects.select_related('invoice', 'shift', 'exchange_invoice', 'processed_by', 'approved_by').prefetch_related('items__product'))` eliminating per-invoice `shop.name` and nested return relation N+1 queries.
- `CategoryViewSet`: Annotated `product_count_agg` via filtered `Count` eliminating per-category `COUNT(*)` N+1 queries on `/api/inventory/categories/`.

### Operations Runbook, Restore Verification & Load Testing
- **Operations Runbook:** See [docs/RUNBOOK.md](RUNBOOK.md) (deploy, tag rollback, logs, backup/restore, secret rotation, health-check escalation).
- **Backup Restore Verification:** `./scripts/restore_test.sh /var/backups/businezz-erp` (restores latest `pg_dumpall` dump into a `--network none` throwaway Docker container, checks shop/invoice/product counts + latest invoice timestamp, prints PASS/FAIL, cleans up container; never touches production).
- **Staging Load Tests (`backend/loadtests/`):** `locust -f backend/loadtests/locustfile.py --host https://staging.example.invalid --users 15 --spawn-rate 3 --run-time 2m --headless` (explicit `--host` required; blocks production markers).

---

## 7. Local Development & Quality Gates

### Backend (`cd backend`)
```powershell
# Activate venv and run server
.venv\Scripts\python.exe manage.py migrate
.venv\Scripts\python.exe manage.py runserver

# CI Quality & Security Gates
.venv\Scripts\ruff.exe check .
.venv\Scripts\bandit.exe -r . -x "./.venv,./venv,*/tests*.py,*/test_*.py"
.venv\Scripts\pip-audit.exe -r requirements.txt
.venv\Scripts\python.exe manage.py test
```
*(In bash/CI, replace `.venv\Scripts\...` with standard activated commands: `ruff check .`, `bandit -r . -x "./.venv,./venv,*/tests*.py,*/test_*.py"`, `pip-audit -r requirements.txt`, `python manage.py test`.)*

### Frontend (`cd frontend`)
```powershell
npm install
npm run dev
npm run i18n:check
npm run check:bank-details
npx tsc -b --noEmit
npm run lint
npm run build
```

---

## 8. Stage 13: Ease-of-Use, Onboarding, Bulk Import & i18n
- **Shop & User Preferences (`core.ShopSettings` & `core.User`):** `business_type` (17 retail verticals), `ui_mode` (`SIMPLE` default / `ADVANCED`, Owner-only edits), `onboarding_completed` (populated pre-existing shops migrated `True`), `enable_batch_expiry`, `receipt_footer` (bilingual Sinhala/Tamil/English receipt footer), and `User.preferred_language` (`en`/`si`/`ta`, updatable via `PATCH /api/auth/me/`).
- **Starter Templates (`backend/core/onboarding_templates.py`):** Data-driven registry for 17 Sri Lankan retail verticals (`GET /api/core/onboarding/templates/`, `POST /api/core/onboarding/apply/` — OWNER-only, idempotent, non-destructive, opt-in `[Sample]` products with `INITIAL_STOCK` ledger entries, logs `ONBOARDING_TEMPLATE_APPLIED` in `AuditLog`).
- **Excel/CSV Bulk Import (`backend/core/bulk_import.py`):** Supports Products (`/api/inventory/import/`), Customers (`/api/sales/customers/import/`), and Suppliers (`/api/purchasing/suppliers/import/`) with `template/`, dry-run `validate/`, and atomic `commit/` (`skip_invalid`, `unknown_category_policy`, `unknown_unit_policy`, `openpyxl` `.xlsx` + UTF-8/BOM `.csv`, 5 MB / 5,000-row limits, formula-injection neutralization, duplicate barcode/SKU checks, Sri Lankan phone normalization, `StockAdjustment` + `StockMovement` for product opening stock).
- **Frontend UI & Localization:** `react-i18next` (`locales/{en,si,ta}.json` verified via `npm run i18n:check`), `Noto Sans Sinhala` + `Noto Sans Tamil` font-size-adjust rules, centralized `src/config/navConfig.ts` + `ModeGuard` (`SIMPLE` shows POS/Inventory/Customers/Reports/Settings; `ADVANCED` unlocks Dashboard/Invoices/Purchasing/Expenses/Cheques/Staff/Batches/Barcode Studio), `OnboardingWizardModal`, `BulkImportModal`, `<dialog>` `?` Help Drawer (`helpConfig.ts`), lazy `popover="manual"` `ProductTour`, `EmptyState`, and `React.lazy` code-splitting.

---

## 9. Roadmap Status

- **Completed:** Stage 1 (Multi-tenancy, JWT/Cookie Auth, AuditLog, Invoice Immutability & Decimal Stock Ledger, RBAC v2, Pagination/Soft Delete, Tax & Discount Caps), Stage 2 Frontend MVP (F1–F4), Stage 3A (Sales & Profit Summary Reports Backend & Frontend — `v1.1.0`), Stage 3B (Suppliers, GRNs with Weighted Average Cost, and Supplier Payments — Backend & Frontend `/purchasing`), Stage 3C (Stock Adjustments & FEFO Batch/Expiry Tracking — Backend `ProductBatch`/`StockAdjustment` & Frontend Inventory tabs + GRN batch inputs), Stage 4A (Thermal Receipt Printing `80mm`/`58mm` + Auto-print & USB/Bluetooth Keyboard-Wedge Barcode Scanner Support), Stage 4C (Free WhatsApp Digital Receipt & Customer Credit Reminder Share via `https://wa.me/`), POS Tax Calculation & Default Cash Payment fixes (`v1.4.2`), Stage 5A (POS Cash Register Shifts — `RegisterShift` multi-counter 24/7 sessions, `require_pos_shift` enforcement, POS shift banner/modals, printable Z-Report, and `/invoices` Register Shifts tab), Stage 5B (`ShopSettings.enable_pos_customer_phone`, optional `Invoice.customer_phone` capture & customer auto-fill, and direct `wa.me/<number>` WhatsApp receipt handoff), Stage 5C (Store Operating Expenses `StoreExpense`, `/api/sales/expenses/` CRUD + summary, `RegisterShift` cash drawer payout deduction `cash_expenses_total`, Net Profit analytics on dashboard & reports, and `/expenses` UI), Stage 6B (`Shop` subscription lifecycle `plan_tier`/`subscription_status`/`trial_ends_at`/`subscription_ends_at`/`max_staff`, 14-day auto-trial on registration, `HasActiveSubscription` 402 read-only write lock, active staff quota enforcement, Settings plan card & layout banners, `/platform-admin` SuperAdmin portal, and Pure Platform SuperAdmin mode with `shop=None`, `Platform Control` / `SUPERADMIN` isolated sidebar, `TenantShopGuard` redirects, and system-wide user/invoice KPIs), Stage 7A (Public Marketing & 4-Tier LKR Pricing Website `/`, PAYG Add-Ons, `PromoCoupon` + `FOUNDER50` 50-shop atomic coupon engine, Zero-Gateway `/register` & `/checkout` flow, `SubmitSubscriptionPaymentView`, `UpgradePlanModal`, and SuperAdmin 1-click activation), Stage 8 (`20`-prefix EAN-13 internal barcode auto-generation + `generate-barcode`/`generate-missing-barcodes` endpoints, `Product.needs_label_reprint` price-change tracking & `mark-labels-printed` reset, `jsbarcode` dual-format Product Sticker / Shelf Price Tag print studio supporting Thermal 58mm/80mm & A4 3×8 sheets, and multi-select bulk printing on `/inventory`), Stage 9 (Audit-Safe Sales Returns, Partial Refunds, Profit Reversal & Item Exchange — `ShopSettings.return_window_days` & `require_manager_approval_for_returns`, `User.manager_approval_pin` hashed PIN via `POST /api/auth/approval-pin/`, sequential `CN-XXXXX` credit notes via `POST /api/sales/returns/` with `select_for_update()`, proportional invoice-level discount allocation, `RESTOCK` vs `DAMAGED` movements `RETURN_RESTOCK`/`DAMAGED_WRITEOFF`, `CASH`/`CUSTOMER_CREDIT`/`EXCHANGE` settlement with replacement `exchange_invoice`, `RegisterShift.cash_refunds_total` drawer deduction, `GET /api/sales/reports/returns-by-cashier/` fraud monitoring, `ReturnExchangeModal` + `CreditNoteReceipt`, and Settings return rules/PIN configuration), Stage 10 (Supplier Ledger, GRN Payment Allocations, Outgoing PD Cheque Reuse, Overpayment/Advance Guards, Supplier Return Debit Notes & Payables Aging Reports — immutable `SupplierLedgerEntry` derived balances & backfill migration, `SupplierPayment` `SP-XXXXX` vouchers with FIFO/Manual `SupplierPaymentAllocation` and `allow_advance` + `POST .../reverse/` reversal, `PDCheque` `direction=INCOMING|OUTGOING` + `supplier` + `CANCELLED` lifecycle, `SupplierReturn` `DN-XXXXX` debit notes with `SUPPLIER_RETURN` stock/ledger updates, `GET /api/purchasing/reports/payables-aging/` `0–30`/`31–60`/`60+` buckets + 7-day outgoing cheques, `ShopSettings.whatsapp_supplier_alerts_enabled`, `/purchasing` Ledger/Returns/Aging UI + thermal voucher/DN receipts, unified `/cheques` filter tabs, and strict RBAC blocking `CASHIER`), Stage 11 (Attack-Resistant Offline-Resilient POS — `vite-plugin-pwa` offline app shell, security-hardened IndexedDB store excluding `cost_price`/tokens & purging on logout, `PosDevice` registration & `OWNER`/`MANAGER` remote revocation, sequential `DEVxx-000001` SHA-256 hash-chained bills, `POST /api/sales/offline-sync/` idempotent server-priced batch sync flagging `PRICE_MISMATCH`/`CLOCK_SKEW`/`SEQUENCE_GAP`/`HASH_CHAIN_BROKEN`/`STOCK_CONFLICT`/`CREDIT_LIMIT_EXCEEDED`/`REVOKED_OR_EXPIRED_GRANT`, provisional thermal receipts, Settings device management tab, and `/invoices` Owner Reconciliation Review Queue), Stage 12 (Production Hardening & Observability — privacy-safe Sentry backend/React monitoring, `GET /api/health/` DB probe, `CONN_MAX_AGE` + `GZipMiddleware` + `backend/gunicorn.conf.py` 1 GB VPS tuning, 22 tenant-scoped composite DB indexes, `InvoiceViewSet`/`OfflineSyncReviewQueueView`/`CategoryViewSet` N+1 fixes verified by `assertNumQueries`, `backend/loadtests/locustfile.py`, `scripts/restore_test.sh`, `docs/RUNBOOK.md`, friendly network/5xx toasts & `AppErrorBoundary`, and bilingual Sri Lanka PDPA `/terms` + `/privacy` legal pages), Stage 13 (Ease-of-Use — 17-vertical business-type onboarding wizard & idempotent starter templates with Sinhala/English labels and opt-in `[Sample]` items, Excel `.xlsx`/CSV `.csv` bulk import engine for Products/Customers/Suppliers with dry-run validation & formula neutralization & opening-stock ledger safety, `SIMPLE`/`ADVANCED` UI complexity modes via centralized `navConfig.ts` + `ModeGuard`, Sinhala/Tamil/English `react-i18next` localization + `i18n:check`, native `<dialog>` `?` Help Drawer + lazy `popover="manual"` POS/Inventory tour, empty states, and `React.lazy` code-splitting).
- **Infrastructure & Server Security Hardening:** SSH and Portainer locked behind Tailscale private network, OCI public admin ports closed, SSH key-only authentication enforced, and `unattended-upgrades` enabled for automatic OS security patching.
- **Planned / Reserved (Phase 2+):**
  - Dedicated Stock Valuation & Movement Export Reports (`reports.view_sales`, `reports.view_stock`)

### Stage 14: Subscription Billing Automation, Referrals & SuperAdmin Revenue (Implemented — Pending Merge)
- **Backend (`billing` app + `core` referral/demo extensions):**
  - `Plan` seeded cleanly (`0002_seed_plans`) for `TRIAL`, `STARTER` (Rs. 1,490/mo), `GROWTH` (Rs. 3,490/mo), `BUSINESS_PRO` (Rs. 7,990/mo) with `annual_price_lkr = monthly * 10` (12 months for price of 10), `max_staff`, and structured `features_json`.
  - `Shop.referral_code` (auto-generated unique `MLXXXXXX`, backfilled via `core.0022`) and `Shop.is_demo` (excludes internal demo shops from SaaS MRR/conversion/churn metrics). `/api/auth/me/` & `ShopSerializer` expose `days_until_expiry`, `effective_subscription_status`, and `referral_code`.
  - **Provider-Agnostic Layer (`billing/providers.py`):** `PaymentProvider` interface with `ManualBankTransferProvider` (reads `BILLING_BANK_*` & `BILLING_WHATSAPP_*` env vars) and `PayHereProvider` (stub/ready behind `PAYHERE_ENABLED=False`, `PAYHERE_SANDBOX`, `PAYHERE_MERCHANT_ID`, `PAYHERE_MERCHANT_SECRET`, constant-time `md5sig` webhook verification).
  - **Idempotent Approval & Audit-Safe Billing (`billing/services.py`):**
    - Magic-byte upload validation (`.png`/`.jpg`/`.webp` <= 5 MB, randomized UUID filename) served strictly via JWT-authenticated owner/SuperAdmin endpoint `/api/billing/payments/<public_id>/slip/` (`X-Content-Type-Options: nosniff`).
    - `approve_subscription_payment()` runs in `transaction.atomic()` with `select_for_update()`: safe idempotent no-op if already `APPROVED`, extends from current `subscription_ends_at` if still `ACTIVE` else from `now`, reactivates `EXPIRED` shops, atomically redeems coupons without double-counting `FOUNDER50`, rewards `Referral` (+30d to both shops once on first approved paid payment), issues immutable sequential `SubscriptionInvoice` (`SUB-000001`, pure-Python PDF download at `/api/billing/invoices/<public_id>/receipt/`), and writes `AuditLog`.
  - **Endpoints:** `GET /api/billing/plans/`, `POST /api/billing/quote/`, `GET/POST /api/billing/payments/`, `PATCH /api/billing/payments/<public_id>/`, `GET /api/billing/payments/<public_id>/slip/`, `GET /api/billing/invoices/`, `GET /api/billing/invoices/<public_id>/receipt/`, `GET /api/billing/referral/`, `POST /api/billing/webhooks/payhere/` (`@csrf_exempt` on webhook path only), plus SuperAdmin routes `GET /api/billing/admin/payments/`, `POST /api/billing/admin/payments/<public_id>/approve|reject/`, and `GET /api/billing/admin/revenue/`.
  - **Daily Renewal Cron Command:** `python manage.py send_renewal_reminders [--dry-run]` idempotently creates `D7`, `D3`, `D1`, and `EXPIRED` reminders (`RenewalReminderLog` unique per `(shop, kind, channel, period_key)`). Schedule daily via host cron / Portainer (`0 8 * * *` Asia/Colombo).
  - **PayHere Production Env Vars (when enabling online card checkout):** Set `PAYHERE_ENABLED=True`, `PAYHERE_SANDBOX=False`, `PAYHERE_MERCHANT_ID=<id>`, `PAYHERE_MERCHANT_SECRET=<secret>`, and `PLATFORM_BASE_URL=https://<domain>`.
- **Frontend Billing, Referrals & SuperAdmin Console:**
  - `SettingsBillingTab` (`/settings?tab=billing`) + refactored `UpgradePlanModal`: dynamic server pricing & bank transfer details, Monthly/Annual toggle, slip upload + tracking code copy + WhatsApp handoff, Referral rewards card (`Copy Code` / `Copy Link` / `Share on WhatsApp`), Payment History, and printable/PDF `SubscriptionReceiptModal`.
  - `Layout.tsx`: localized (`en`/`si`/`ta`) expiry banners at `<=7d`, `<=3d`, and `EXPIRED` read-only mode with 1-click **Renew Now** CTA to `/settings?tab=billing`.
  - `RegisterShopPage.tsx`: accepts `?ref=CODE` / optional Referral Code input cleanly.
  - `PlatformAdminPage.tsx` (`/platform-admin`): added **Payment Queue** (authenticated slip preview modal, 1-click atomic Approve/Reject with notes, Invoice PDF download) and **Revenue & SaaS Metrics** (MRR, ARR, 30d/90d conversion, churn, `FOUNDER50` progress bar, 12-month revenue bar chart, flagged referral abuse alerts).

### Stage 15A: Selling Flexibility — Phase 1 (Backend, Multi-Unit Packaging, Price Lists & QR Tender)
- **Feature Flags (`core.ShopSettings`):** `multi_unit_enabled` (default `False`), `price_lists_enabled` (default `False`), `qr_payments_enabled` (default `True`), `require_qr_reference` (default `True`), `block_sale_below_cost` (`OFF`|`WARN`|`BLOCK`, default `OFF`) exposed via `/api/core/shop-settings/` (OWNER-only edits) and `/api/auth/me/`. Onboarding templates (`core/onboarding_templates.py`) recommend `multi_unit_enabled` for Groceries, Fruits & Vegetables, Hardware, Agriculture, Vehicle Spare Parts, and `price_lists_enabled` for Hardware, Agriculture, Vehicle Spare Parts with sample packaging examples.
- **Multi-Unit Packaging (`inventory.ProductUnit`):** Stock is strictly stored/deducted in BASE `Product.unit_of_measure`. `ProductUnit` supports `conversion_factor > 0`, optional `barcode` (combined shop-scoped uniqueness with `Product.barcode`), and optional `selling_price` (`base * factor` fallback). Integer-only base UoMs reject fractional factors/base quantities. Nested CRUD (`/api/inventory/products/<public_id>/units/`) restricted to `inventory.manage_products` and audit-logged; `GET /api/inventory/products/by-barcode/?code=...` returns `matched_unit` when scanning a unit barcode.
- **GRN & Returns in Units (`purchasing` & `sales`):** `GRNItem` converts unit qty/cost into base qty & `cost_per_base = line_total / base_qty` before weighted-average costing and FEFO `ProductBatch` creation. `InvoiceItem` and `SalesReturnItem` keep BASE `quantity` & `cost_price_at_sale` while snapshotting sold/returned unit labels, factors, and `qty_in_unit`; cross-unit returns validate against base qty sold minus already returned with proportional discount allocation.
- **Price Lists & Below-Cost Policy (`sales/pricing_service.py`):** `PriceList` (`RETAIL`/`WHOLESALE`/`CUSTOM`, single active default enforced), `PriceListItem` (`unit` nullable = base unit, `min_qty` tier breaks), and `Customer.price_list`. `resolve_line_price(shop, product, unit, qty, customer, explicit_price_list=None)` resolves in strict precedence (`explicit > customer > default > ProductUnit/Product` picking highest `min_qty <= qty`). Cashier discount caps evaluate after price resolution; manual non-default price lists & `BLOCK` below-cost sales require `OWNER`/`MANAGER` or Stage 9 manager approval PIN/password. CRUD endpoints (`/api/sales/price-lists/`, `/api/sales/price-list-items/`), `POST /api/sales/price-preview/`, and Stage 13 bulk CSV/XLSX import + export (`/api/sales/price-lists/import/*`, `.../export/`).
- **QR Payment Tender & Offline v2 Sync (`sales`):** Added `Invoice.PaymentMethod.QR` (single + `MIXED` splits `cash_paid_amount`/`card_paid_amount`/`qr_paid_amount`), `payment_reference` (4-40 chars sanitized), `qr_provider`, `confirmed_by_cashier=True` (`"Paid by QR (confirmed by cashier)"`, never labeled "verified"), 48h `QR_REFERENCE_REUSED` detection & `/api/sales/qr-reuse-alerts/` OWNER/MANAGER queue, `SalesReturn.RefundMethod.QR`, shift `qr_sales_total` separation from drawer `expected_cash`, `GET /api/sales/offline-catalog/` (with units/unit barcodes + optional price lists, never `cost_price`), and `POST /api/sales/offline-sync/` supporting both `v1` and `v2` payloads cleanly.
- **Stage 15A Phase 2 (Frontend, Routing, Offline v2 & i18n):**
  - **Base-Unit Architecture & Rules:** Frontend always respects `Product.unit_of_measure` as the single stock-keeping base unit (`cost_price` and `stock_quantity` stay per base unit; `offlineDb.ts` deducts `qty * unit.conversion_factor`, and POS displays unit chips/selectors only when `multi_unit_enabled` and `product.units.length > 0`).
  - **Inventory & GRN (`ProductUnitsManager`, `InventoryPage`, `NewGRNModal`):** Collapsible `"Sell in other units"` section on product create/edit modals (gated by `multi_unit_enabled`) with unit barcodes and live `base_price * conversion_factor` derived price preview; `NewGRNModal` adds per-line receiving unit selection with weighted base quantity/unit-cost preview.
  - **POS & Offline Catalog (`PosCheckoutPage`, `ManagerApprovalModal`, `offlineDb.ts`):** Unit barcode scans auto-select the matched `(product, unit)` tuple (`unit_barcodes` IndexedDB `multiEntry` index in `DB_VERSION = 2`); online checkout syncs cart lines via `POST /api/sales/price-preview/` (`resolve_line_price` precedence: `explicit > customer > default > ProductUnit/Product`) with visible price-list badge/selector (`sales.manage_price_lists`) and `ManagerApprovalModal` for `BLOCK` below-cost policy; offline cache mirrors unit packaging + default/customer price lists ONLY when `price_lists_enabled` (never `cost_price`) and emits `payload_version: 2` canonical SHA-256 hash-chained bills (`client_uuid`, `unit_id`, `price_list_id`, `qr_provider`, `payment_reference`, `cash/card/qr` splits).
  - **QR Tender, Receipts & Reuse Alerts (`ThermalReceipt`, `whatsapp.ts`, `CreditNoteReceipt`, `QrReuseAlertsTab`):** Single `QR` and `MIXED` split tender UI (`LANKAQR`/`BANK_APP`/`WALLET`/`OTHER`) displays the mandatory cashier prompt `"Confirm on your bank app or soundbox before completing the sale"` — receipts, Z-reports (`ShiftModals`), credit notes, and WhatsApp summaries render `"Paid by QR (ref ...)"` / `"Paid by QR (confirmed by cashier)"` (never claiming gateway verification, since Modulr ERP does not integrate live bank/LankaQR webhooks); `/invoices` includes an OWNER/MANAGER `QR Reuse Alerts` tab to inspect/resolve 48h duplicate reference flags.
  - **Settings, Customers, Price Lists & Mode Visibility (`SettingsPage`, `CustomersPage`, `PriceListsPage`, `navConfig.ts`, `Guards.tsx`):** OWNER-only `Selling Options` toggles all 5 `ShopSettings` flags (`multi_unit_enabled`, `price_lists_enabled`, `qr_payments_enabled`, `require_qr_reference`, plus `ADVANCED`-only `block_sale_below_cost`); Customers allow `price_list` assignment; lazy `/price-lists` route (`ModeGuard` `ADVANCED` + `ShopFlagGuard` `price_lists_enabled` + `PermissionGuard` `sales.manage_price_lists`) supports CRUD, inline `min_qty` tier editing, CSV/XLSX import (`BulkImportModal` `price_list_items`), and export; `SIMPLE` mode keeps POS unit selectors and QR tenders accessible when enabled while hiding `/price-lists` and `block_sale_below_cost`. All UI strings localized across `en.json`, `si.json`, and `ta.json`.

### Stage 15H: Integrity & Security Hardening (Phase 1 Backend + Phase 2 Frontend)
- **Dashboard & Profit Math Correctness (`backend/sales/profit_math.py`):** Centralized `line_cogs_expression()`, `line_gross_profit_expression()`, and `compute_period_profit_totals()` (`line_total - quantity(BASE) * cost_price_at_sale`) shared identically across `DashboardAnalyticsView`, `DashboardSummaryView`, and `reports.build_profit_report_data` (eliminating multi-unit profit inflation). Separated physical `CASH` (+ split cash portion) from `CARD`/`QR` in `cash_collected` / `today_cash_collected`, and enforced `is_deleted=False` on low-stock & customer credit dashboard queries.
- **Offline Sync Integrity & Credit Hold Flow (`backend/sales/offline_sync.py`, `OfflineSyncReviewTab.tsx`):** Server never adopts forged client `payload_hash` on `HASH_CHAIN_BROKEN` (keeps canonical expected hash as device chain head), increments `PosDevice.broken_chain_count`, and auto-locks devices + logs `AuditLog` once `ShopSettings.lock_device_after_broken_chain` (default `2`, configurable in `SettingsPage.tsx`) is reached. Disallowed/over-limit offline credit invoices (`offline_credit_posted=False`, `sync_review_status=PENDING_REVIEW`) save without mutating customer balances until OWNER/MANAGER explicitly resolves via `POST /api/sales/offline-sync/{public_id}/resolve/` (`APPROVE_AND_POST_CREDIT`, `RECLASSIFY_AS_CASH`, or `REJECT_FOR_MANUAL_HANDLING` with mandatory reconciliation notes).
- **Stock Write Rules & UUID Filter Enforcement (`backend/inventory/services.py`, `backend/core/filters.py`, `InventoryPage.tsx`):** `ProductSerializer.stock_quantity` is read-only (UI initial stock routes post-create via `POST /api/inventory/adjustments/`); all manual adjustments, legacy `adjust_stock`, and imports execute through `apply_stock_adjustment()` with `select_for_update()`, `StockAdjustment`/`StockMovement`, and `ProductBatch` FEFO reconciliation (plus `manage.py check_stock_integrity`). Legacy `/api/inventory/products/upload-csv/` and `/api/sales/invoices/{public_id}/return/` return `410 Gone`. Query filters (`?category=`, `?customer=`) strictly validate UUID `public_id` via `parse_uuid_query_param`.
- **SQL Fraud Filtering, Per-Flag Resolution & AP RBAC (`backend/sales/views.py`, `backend/sales/returns_service.py`, `backend/purchasing/views.py`):** `QrReuseAlertsView` filters strictly in SQL and `QrReuseResolveView` clears `QR_REFERENCE_REUSED` via `resolved_flags` without prematurely closing unrelated offline tamper/stock flags; Stage 9 exchanges enforce 48h `check_qr_reference_reused_48h` (`ReturnExchangeModal.tsx`); `_assert_financial_ap_role` restricts financial AP (`SupplierPaymentViewSet`, `SupplierLedgerEntryViewSet`, AP aging, outgoing PD cheques) to `OWNER`/`MANAGER`/`ACCOUNTANT` while permitting `INVENTORY_MANAGER` on physical `SupplierReturn` debit notes.
- **Async Scalable Selectors, Live Bank Details & Pricing Truth (`AsyncSearchableSelect.tsx`, `/api/billing/bank-details/`, `pricing.ts`, `frontend/tests/integrity.test.mjs`):** Replaced all hardcoded `page_size: 100` selectors across Inventory, Purchasing, Cheques, Price Lists, Customers, and POS with debounced, keyboard-navigable scroll-paginated `AsyncSearchableSelect` (and paginated loaders). Removed hardcoded placeholder bank accounts (`1000-XXXX-XXXX`, `8001234567`) and phone constants; `RegisterShopPage`, `BillingUpgradePanel`, `LandingPage`, and legal pages fetch live config from `GET /api/billing/bank-details/` (showing `"Contact us to complete payment"` when `configured` is `false`). **Pricing Truth Rule:** never advertise unbuilt features on landing/pricing/upgrade UI (removed multi-branch, inter-branch transfer, `Extra Branch`, and automated SMS/WhatsApp packs while preserving existing LKR tier prices), regression-guarded via `npm run check:bank-details`.
