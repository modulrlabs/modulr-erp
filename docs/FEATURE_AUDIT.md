# Modulr ERP / POS — Read-Only Feature & Readiness Audit

**Audit Target:** Current branch working tree (`feat/stage15a-selling-flexibility`)  
**Audit Method:** Static code inspection across `backend/` models, views, serializers, services, permissions, management commands, and `frontend/src/` routes, navigation, pages, stores, IndexedDB cache, print components, and i18n bundles. *(Note: `docs/CONTEXT.md` claims were cross-checked strictly against actual implemented code; features only mentioned in docs or marketing copy are graded `MISSING`.)*

---

## Detailed Feature-by-Feature Audit (1–13)

### 1. Held / Parked Bills (Suspend and Resume a Cart)
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - `backend/*/models.py`: Model class scan across `billing`, `core`, `inventory`, `purchasing`, and `sales` shows zero models for held, parked, draft, or suspended POS carts (`Invoice` in `backend/sales/models.py` only persists finalized/returned/voided or offline-synced sales).
  - `frontend/src/features/pos/PosCheckoutPage.tsx` (`L235-L256`): POS `cart` is plain React component state (`useState<CartItem[]>([])`), with no suspend/hold/resume actions in the POS checkout UI and no cart persistence in `localStorage` (`localStorage` is used only for scanner mute and auto-print preferences).
  - `frontend/src/lib/offlineDb.ts` (`L21-L27`): IndexedDB (`modulr_pos_offline_v1`) contains only `products`, `customers`, `offline_bills` (completed offline receipts awaiting sync), and `offline_meta`.
  - Repository-wide scan confirmed zero references to `HoldBill`, `HeldBill`, `ParkBill`, or `parked`.
- **GAPS:**
  - Cannot park an incomplete cart when a customer steps aside or forgets cash/card, nor list/resume held bills by cashier/terminal.
  - Reloading the browser tab or switching pages loses the in-progress cart completely (online or offline).
  - No automatic expiry/cleanup policy or shift-close warning for abandoned held bills.

---

### 2. Cash Drawer Management & Hardware Drawer Kick
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - **Opening float & shifts:** `RegisterShift` (`backend/sales/models.py:227-326`) tracks `counter_name`, `opened_by`, `closed_by`, `cashier_name`, `status` (`OPEN`/`CLOSED`), `opening_float`, `closing_cash_actual`, `expected_cash`, `variance`, `notes`, `opened_at`, `closed_at`, enforced by conditional unique constraint `unique_open_shift_per_shop_counter` (`L318-L322`). UI modals live in `frontend/src/features/pos/ShiftModals.tsx` (`OpenShiftModal`, `CloseShiftModal`) and history/Z-report views in `frontend/src/features/invoices/RegisterShiftsTab.tsx`.
  - **Petty cash / drawer payouts:** `StoreExpense` (`backend/sales/models.py:1098`) + `ExpenseModal` (`frontend/src/features/expenses/ExpenseModal.tsx`) support linking `CASH` expenses to the open `RegisterShift` (`paid_from_drawer`), reducing `expected_cash` by `cash_expenses_total` (`ShiftModals.tsx:484-489`). However, `ROLE_PERMISSIONS['CASHIER']` (`backend/core/rbac.py:140-148`) omits `expenses.manage`, so cashiers cannot record petty-cash payouts themselves.
  - **NOT blind close:** `CloseShiftModal` (`frontend/src/features/pos/ShiftModals.tsx:471-547`) displays the full `Drawer Breakdown` including `Expected Cash in Drawer` (`L506-L509`), sets `placeholder={formatMoneyFixed(expectedDec)}` on the closing count input (`L532`), and calculates/shows live `Variance (Short/Over)` (`L537-L547`) *before* form submission. *(Also note: the pre-close breakdown card at `L471-L505` omits `QR / Digital Sales`, whereas the printed Z-Report includes QR sales/refunds.)*
  - **Missing controls:** No mid-shift cash drops / safe drops, no dedicated over/short variance summary report, no variance tolerance threshold or manager approval gate on large variances, and zero references across the codebase to `ESC/POS`, `WebUSB` (`navigator.usb`), `navigator.bluetooth`, or drawer kick pulses (`openDrawer`, `drawer_kick`).
- **GAPS:**
  - **Blind close:** Cashiers see the expected drawer total before entering counted cash, defeating anti-skimming cash counts.
  - **Cash/safe drops:** No workflow to remove excess cash from the till into a safe mid-shift while keeping expected cash accurate.
  - **Cashier till payouts:** RBAC blocks `CASHIER` from recording drawer petty-cash expenses without a Manager/Owner logging in.
  - **Variance governance & reporting:** No large-variance threshold + manager PIN override on shift close, and no aggregate variance report by cashier/counter.
  - **Automatic drawer kick:** Browser `window.print()` only triggers RJ11/RJ12 kicks passively if the OS printer driver is configured to fire on every print job — cannot kick selectively on cash sales or without printing a receipt.

---

### 3. Receipt Printing, Sinhala/Tamil Thermal Rendering & Template Options
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - **Rendering engine:** Receipts and vouchers use HTML/CSS rendered via browser `window.print()` (`frontend/src/components/ThermalReceipt.tsx:360,446`, `CreditNoteReceipt.tsx`, `PayablesDocumentReceipt.tsx`, `SubscriptionReceiptModal.tsx`) or a hidden `<iframe>` + `JsBarcode` (`frontend/src/features/inventory/LabelPrintModal.tsx`). Print CSS (`frontend/src/index.css:73-95`) sets `@page { margin: 0; }` and isolates `#printable-receipt` at `80mm` or `58mm` (`ThermalReceipt.tsx:59-63`). Zero raw ESC/POS command generation or raster bitmap (`GS v 0`) thermal output exists.
  - **Sinhala / Tamil thermal printer support:** `ThermalReceipt` applies Tailwind `font-mono` (`ThermalReceipt.tsx:59`), while `:root` (`frontend/src/index.css:4-16`) configures `'Noto Sans Sinhala', 'Iskoola Pota', 'Noto Sans Tamil', 'Latha'`, and `frontend/index.html` loads **no** local or CDN Sinhala/Tamil webfonts. Because printing goes through the browser's print pipeline, an OS with Sinhala/Tamil fonts and a full CUPS/Windows raster printer driver can print Unicode text graphically, **but**:
    1. Minimal Linux/Android POS terminals without system Sinhala/Tamil fonts cannot render fallback glyphs offline.
    2. Affordable 58mm/80mm Bluetooth thermal printers on Android phones/tablets (where Android WebView `window.print()` is clunky or requires a raw Bluetooth ESC/POS bridge) cannot receive ESC/POS raster bitmaps — sending plain UTF-8 over raw ESC/POS garbles Sinhala/Tamil.
  - **Template options:** `ShopSettings.receipt_footer` (`backend/core/models.py:437-442`, editable in `frontend/src/features/settings/SettingsPage.tsx:730-740`) customizes footer text, and `ThermalReceipt.tsx:263-280` supports `80mm`/`58mm` paper width toggles. **Missing:** Shop logo upload/display (`Shop` and `ShopSettings` have no `logo` field; `ThermalReceipt.tsx:66-76` prints text-only header) and receipt language selection (all receipt labels in `ThermalReceipt.tsx`, `CreditNoteReceipt.tsx`, `PayablesDocumentReceipt.tsx`, and `LabelPrintModal.tsx` are hardcoded English with zero `useTranslation()`).
- **GAPS:**
  - No shop logo upload or header graphic on thermal receipts.
  - No receipt print language option (English / Sinhala / Tamil labels on printed receipts and credit notes).
  - No silent direct thermal / ESC/POS raster printing (`GS v 0` bitmap via WebUSB/WebSerial/Android print service) to eliminate browser print popups and guarantee crisp Sinhala/Tamil printing on portable 58mm Bluetooth printers.
  - No layout customization (e.g., show/hide cashier name, itemized discount column, tax breakdown formatting, duplicate copy button).

---

### 4. Customer Profile Page (Purchase History, Outstanding Credit, Last Purchase Info)
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - `frontend/src/App.tsx` (`L299-L390`) and `frontend/src/config/navConfig.ts` register only `/customers` (`CustomersPage`), with no `/customers/:id` profile route.
  - `frontend/src/features/customers/CustomersPage.tsx` (`L464-L560`) shows each customer's name, phone, optional assigned price list, and `total_credit_balance`, plus actions to **Settle Payment** (`POST /api/sales/credit-payments/`), send a **WhatsApp Reminder**, edit, or soft-delete.
  - `CreditPaymentViewSet` (`backend/sales/views.py:660-683`) exists on the backend, and `InvoiceFilter` exists, **but** the frontend exposes no Customer Profile view, no per-customer invoice/purchase history tab, no customer credit payment ledger/statement modal (unlike `SupplierLedgerModal` for suppliers), and no last-purchase date or last-invoice summary on customer rows.
- **GAPS:**
  - No Customer Profile page or slide-over drawer showing past invoices, returned items, and itemized credit payment history (`opening balance -> credit sales -> repayments`).
  - No last purchase date, last purchase total, or lifetime spend KPI per customer.
  - No printable / WhatsApp-shareable customer account statement.

---

### 5. Loyalty Points, Store Credit / Vouchers, Gift Cards
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - Model scan across `backend/*/models.py`: Zero models exist for loyalty programs/points/tiers, redeemable store-credit wallets/vouchers, or gift cards.
  - *(Distinction checks: `PromoCoupon` in `backend/core/models.py` is solely for SaaS subscription discounts like `FOUNDER50`; `SupplierPayment.voucher_number` in `backend/purchasing/models.py:194` is an internal AP payment voucher code; `SalesReturn.refund_method='CUSTOMER_CREDIT'` in `backend/sales/models.py` only reduces existing customer debt on `total_credit_balance` rather than issuing spendable positive store credit.)*
- **GAPS:**
  - No loyalty points earn/burn rules or POS phone-lookup redemption.
  - No positive store-credit balance or credit voucher issuance on returns for cash/walk-in customers.
  - No serialized/barcode gift cards with balance lookup and partial redemption.

---

### 6. Purchase Orders, Supplier Price History & Reorder Suggestions
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - **Purchase Orders:** `backend/purchasing/models.py` contains `Supplier`, `GRN`, `GRNItem`, `SupplierPayment`, `SupplierPaymentAllocation`, `SupplierReturn`, `SupplierReturnItem`, and `SupplierLedgerEntry`. No `PurchaseOrder` or `PurchaseOrderItem` model exists. `frontend/src/features/purchasing/PurchasingPage.tsx` has tabs only for Suppliers, GRNs, Supplier Payments, Supplier Returns, and Payables Aging — zero PO creation, approval, email/WhatsApp sending, or receiving-against-PO workflows.
  - **Supplier Price History:** `GRN` stores historical `GRNItem.unit_cost` rows (`backend/purchasing/models.py`), and GRN creation updates weighted-average `Product.cost_price` (`backend/purchasing/serializers.py:392-405`), **but** there is no supplier price history endpoint or comparison UI showing cost changes over time or across suppliers when receiving stock (`NewGRNModal.tsx`).
  - **Reorder Suggestions:** `Product.reorder_level` (`backend/inventory/models.py:170-175`) powers basic low-stock filtering in Inventory and a 10-item `low_stock_items` widget on Dashboard (`backend/sales/views.py:1112-1118`), **but** there is no purchasing reorder suggestion screen calculating recommended order quantities (velocity/days-of-cover/preferred supplier) or converting low-stock items into a draft PO/GRN.
- **GAPS:**
  - Cannot create formal Purchase Orders, send PO PDFs/WhatsApp links to suppliers, track open vs partially received POs, or auto-populate a GRN from a PO.
  - No supplier cost price trend / supplier-vs-supplier unit cost history view.
  - No automated reorder quantity suggestions or 1-click PO/GRN generation from low-stock items.

---

### 7. Stocktake / Cycle Count Sessions with Variance Approval
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - Model scan (`backend/*/models.py`): Zero `Stocktake`, `CycleCount`, or `InventoryCountSession` models exist.
  - `backend/inventory/` only provides single-item `StockAdjustment` (`backend/inventory/models.py:617`) and `ProductViewSet.adjust_stock` (`backend/inventory/views.py:293`).
  - Frontend navigation (`frontend/src/config/navConfig.ts`, `InventoryPage.tsx:530-585`) has no Stocktake / Cycle Count module or route.
- **GAPS:**
  - No multi-item count session workflow (freeze/snapshot book quantity, blind physical entry via barcode scanner, count-by-category/zone, discrepancy review with Rs. shrinkage impact, and Owner/Manager approval prior to posting bulk `AUDIT_CORRECTION` entries).

---

### 8. Operational & Financial Reports
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - **Sales by payment method:** Backend `build_sales_summary_data` (`backend/sales/reports.py:115-288`) computes `total_cash_collected`, `total_card_collected`, `total_qr_collected`, `total_credit_issued`, and `payment_breakdown` (`CASH`, `CARD`, `QR`, `CREDIT`, `MIXED`). **UI Gap:** `frontend/src/features/reports/ReportsPage.tsx` (`L557-L599`) header only renders `Cash Collected` and `Credit Issued` (omitting `Card Collected` and `QR Collected` summary figures, and cards show only combined `Paid` / `Credit` without splitting `MIXED` cash/card/QR portions).
  - **Profit by product (not category):** `build_profit_report_data` (`backend/sales/reports.py:418-456`) computes `top_products` (sorted by gross profit; UI requests `limit=20` at `ReportsPage.tsx:254`). Profit by **category** is not implemented.
  - **Near-expiry list:** Implemented in Inventory -> `Batches & Expiry` tab (`frontend/src/features/inventory/BatchesTab.tsx:69-78`) via `/api/inventory/batches/?has_stock=true&expiring_within_days=7|30|60`, **however** this tab is hidden when `ui_mode === 'SIMPLE'` (`InventoryPage.tsx:66-68`) and is absent from `/reports`.
  - **Cashier performance (partial):** `DashboardSummaryView` (`backend/sales/views.py`) returns `sales_per_cashier_today` (today's invoice count & total sales only, rendered at `DashboardPage.tsx:255-292`), and `/reports` includes `Returns by Cashier` (`backend/sales/reports.py:651-800`, `ReportsPage.tsx:880-980`). There is **no** date-range Cashier Performance report in `/reports` (comparing sales, net margin, discounts, voids, average basket value across cashiers).
  - **Completely missing reports:** **Slow / dead stock** report, **hourly sales** report (`reports.py` only groups by `TruncDate`, never hour-of-day), **profit by category**, and CSV export for `returns-by-cashier` (`ReportExportView` in `reports.py:544` only accepts `summary` or `profit`, and `ReportsPage.tsx:272` disables export on the returns tab).
- **GAPS:**
  - Missing slow-moving / dead-stock report, hourly sales distribution report, profit-by-category breakdown, and multi-metric Cashier Performance report.
  - Card & QR collected totals hidden from the `ReportsPage` header bar; `MIXED` payment split breakdown hidden in `ReportsPage`.
  - Near-expiry & stock aging not accessible inside `/reports` (and hidden completely in `SIMPLE` UI mode).

---

### 9. Owner Dashboard (Today's KPIs, Refresh, Mobile Layout, Daily Summary Sharing)
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - **Metrics present (`DashboardPage.tsx:96-498`, `backend/sales/views.py:1005-1195`):** Role-scoped cards for Today's Sales, Today's Invoice Count, Today's Voided Count, Today's Discounted Count, Today's Gross Profit, 30-Day Gross Profit, **This Month Expenses & This Month Net Profit** (`month_expenses`, `month_net_profit`), Total Outstanding Credit, Today's Credit Issued, Upcoming PD Cheques (7d), Sales by Cashier Today, Low-Stock Items (top 10), Top-Moving Items 30d (top 10), and Recent Stock Movements (top 10).
  - **Metrics missing:** Shows *month-to-date* expenses and net profit rather than **today's** expenses and **today's** net profit. *(Also affected by severe data-accuracy bugs noted in Section (c): multi-unit gross profit inflation and `today_cash_collected` mixing all payment methods.)*
  - **Refresh & mobile layout (`DashboardPage.tsx:26-57, 62, 130, 207, 265`):** Manual Refresh button (`refetch()`) plus React Query default window-focus refetch (no auto-polling interval); responsive mobile grids (`grid-cols-1`, `grid-cols-2`, `lg:grid-cols-4`/`5`), horizontal scroll wrapper on cashier table, `min-h-[44px]` buttons.
  - **Scheduled or shareable daily summary:** **MISSING** — No "Share Today's Summary via WhatsApp / PDF" action in `DashboardPage.tsx`, and no daily store-summary cron/management command (`backend/billing/management/commands/send_renewal_reminders.py` only logs SaaS subscription renewal reminders).
- **GAPS:**
  - Missing today's expenses and today's net profit KPIs (plus fixing multi-unit profit & cash-collected bugs).
  - No 1-tap WhatsApp / PDF shareable or scheduled end-of-day owner closing summary.
  - No configurable auto-refresh polling for live owner monitoring.

---

### 10. Fraud-Related Signals & Single Owner Exception Screen
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - **Captured signals:**
    - *Voids:* `Invoice.void_reason`/`voided_at`/`voided_by`, `INVOICE_VOIDED` `AuditLog` (`backend/sales/views.py:341`), Dashboard `today_voided_count`, Reports `voided_count`/`voided_amount`.
    - *Discounts:* Server-enforced `ShopSettings.cashier_max_discount_pct` cap on cashiers (`backend/sales/serializers.py:604-619`) and `DISCOUNT_APPLIED` `AuditLog` (`serializers.py:810`) whenever `discount > 0`. However, no separate "discount above alert threshold" flag exists when managers or cashiers apply unusually high discounts within cap.
    - *Price overrides:* Selecting a non-default `PriceList` requires OWNER/MANAGER or inline PIN approval (`ManagerApprovalModal`), recorded via `Invoice.price_list_used`, `price_override_approved_by`, and `PRICE_LIST_OVERRIDE` `AuditLog` (`serializers.py:826`), alongside `BELOW_COST_SALE` audit/flag (`serializers.py:840`, `offline_sync.py:767`). Ad-hoc arbitrary item price editing does not exist at POS.
    - *Returns by cashier:* Tracked via `SalesReturn` (`processed_by`, `approved_by`, `DAMAGED` condition), `SALES_RETURN_CREATED` `AuditLog`, and dedicated `Returns by Cashier` report (`backend/sales/reports.py:651-800`, `ReportsPage.tsx`).
    - *QR reference reuse:* 48h duplicate reference detection (`check_qr_reference_reused_48h`, `serializers.py:706`, `offline_sync.py:825`), `QR_REFERENCE_REUSED` `AuditLog`, and `InvoicesPage` -> `QrReuseAlertsTab`.
    - *Offline sync flags:* Captures `PRICE_MISMATCH`, `HASH_CHAIN_BROKEN`, `SEQUENCE_GAP`, `CLOCK_SKEW`, `CREDIT_LIMIT_EXCEEDED`, `OFFLINE_CREDIT_DISABLED`, `REVOKED_OR_EXPIRED_GRANT`, `STOCK_CONFLICT`, `BELOW_COST_SALE`, `QR_REFERENCE_REUSED` (`InvoicesPage` -> `OfflineSyncReviewTab`).
    - *After-hours sales:* **MISSING** — `ShopSettings` (`backend/core/models.py:276-451`) has no store opening/closing hours and no after-hours invoice/adjustment flag.
  - **Single aggregating screen:** **MISSING** — Fraud/exception signals are scattered across `InvoicesPage` (`Offline Sync Review` tab, `QR Reuse Alerts` tab), `ReportsPage` (`Returns by Cashier` tab), `DashboardPage` (void/discount counts), `RegisterShiftsTab` (cash variances), and `SettingsPage` (`Audit Logs` tab displaying raw un-prioritized JSON audit rows).
- **GAPS:**
  - No store operating hours config or after-hours transaction/void flagging.
  - No high-discount alert threshold separate from hard block caps, and no large drawer-variance exception alert.
  - No unified Owner Loss-Prevention / Exception Dashboard aggregating all suspicious voids, returns, damaged write-offs, QR reuses, offline tamper flags, below-cost overrides, and cash shortages in one actionable feed.

---

### 11. Customer-Facing Display, Multi-Branch Support & Stock Transfers
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - *Customer-facing display:* Zero matching routes/components (`BroadcastChannel`, secondary screen/pole display) in `frontend/src/`.
  - *Multi-branch & Stock Transfers:* `Shop` (`backend/core/models.py:47`) is a flat single-location model with no `Branch`, `Location`, `Warehouse`, or `StockTransfer` model anywhere in `backend/`, and zero branch switcher UI in `frontend/src/`.
  - **Important commercial inconsistency:** `frontend/src/lib/pricing.ts` (`L96-L146`) explicitly advertises in `BUSINESS_PRO` (`Rs. 7,990/mo`) and `PAYG_ADDONS`: `'Up to 3 Branches'`, `'Multi-branch stock & profit consolidation'`, `'Inter-branch stock transfer workflows'`, and `'Extra Branch (+ Rs. 2,500 per month / branch)'` — none of which exist in the codebase.
- **GAPS:**
  - No customer-facing cart/total/QR display window (`BroadcastChannel` / second screen).
  - No multi-branch architecture, per-branch inventory levels, consolidated multi-branch P&L, or inter-branch `StockTransfer` dispatch/receive flow — creating immediate risk if customers purchase `Business Pro` expecting advertised multi-branch features.

---

### 12. Web Push Notifications / Service-Worker Push Support
- **STATUS:** `MISSING`
- **EVIDENCE:**
  - `frontend/vite.config.ts` (`L11-L37`) uses `VitePWA` with `generateSW` strictly for precaching static assets (`globPatterns: ['**/*.{js,css,html,svg,png,woff2}']`) and SPA `navigateFallback`.
  - Codebase scan found zero occurrences of `PushManager`, `webpush`, `Notification.requestPermission`, custom service-worker `push` handlers, or VAPID / `PushSubscription` storage.
- **GAPS:**
  - No Web Push subscriptions or custom service-worker `push`/`notificationclick` handlers (`injectManifest`).
  - No real-time alerts for low stock, maturing PD cheques, fraud/QR-reuse alerts, flagged offline sync bills, or subscription expiry.

---

### 13. Receipt & UI Language Support (`en` / `si` / `ta`)
- **STATUS:** `PARTIAL`
- **EVIDENCE:**
  - Locale files (`frontend/src/i18n/locales/en.json`, `si.json`, `ta.json`) all share the exact 16 top-level namespaces (`common`, `nav`, `auth`, `onboarding`, `importModal`, `pos`, `inventory`, `customers`, `purchasing`, `invoices`, `reports`, `settings`, `help`, `errors`, `billing`, `priceLists`) and `i18next` persists `modulr_lang` (`frontend/src/i18n/index.ts`). There is **no `receipt` namespace** (`has receipt: False`).
  - Static scan of all `.tsx` files in `frontend/src/` showed **22 files importing `useTranslation()`** vs **38 files WITHOUT `useTranslation()`**:
    - **Translated / Mostly Translated (from the 22 `useTranslation` files):** `LanguageSwitcher.tsx`, `HelpDrawer.tsx`, `ProductTour.tsx`, `OnboardingWizardModal.tsx`, `BulkImportModal.tsx`, `LoginPage.tsx`, `RegisterShopPage.tsx`, `PriceListsPage.tsx`, `ProductUnitsManager.tsx`, `ManagerApprovalModal.tsx`, `QrReuseAlertsTab.tsx`, `SettingsBillingTab.tsx`, and `Layout.tsx` *(partial: offline banners at `L338-L340` and `"Platform Control"` at `L469` remain English)*.
    - **Partially Translated (use `useTranslation` on headers/actions while core body/tables/modals contain hardcoded English):** `PosCheckoutPage.tsx`, `InventoryPage.tsx`, `CustomersPage.tsx`, `PurchasingPage.tsx`, `NewGRNModal.tsx`, `InvoicesPage.tsx`, `ReportsPage.tsx` *(only header & date presets use `t()`; all 3 report tabs, KPI cards, chart legends, and tables at `L485-L979` are English)*, `SettingsPage.tsx` *(General tab translated; Audit Logs & POS rule descriptions largely English)*, `SubscriptionReceiptModal.tsx` *(3 footer buttons use `t()`, receipt body is English)*.
    - **100% Untranslated (38 `.tsx` files missing `useTranslation`):**
      - *Printed Documents & Labels:* `ThermalReceipt.tsx`, `CreditNoteReceipt.tsx`, `PayablesDocumentReceipt.tsx`, `LabelPrintModal.tsx`.
      - *Core ERP Screens & Modals:* `DashboardPage.tsx`, `ExpensesPage.tsx`, `ExpenseModal.tsx`, `ChequesPage.tsx`, `StaffPage.tsx`, `ShiftModals.tsx`, `InvoiceDetailModal.tsx`, `ReturnExchangeModal.tsx`, `RegisterShiftsTab.tsx`, `OfflineSyncReviewTab.tsx`, `BatchesTab.tsx`, `AdjustmentsTab.tsx`, `NewAdjustmentModal.tsx`, `PayablesAgingTab.tsx`, `SupplierLedgerModal.tsx`, `SupplierPaymentModal.tsx`, `SupplierReturnModal.tsx`, `SupplierReturnsTab.tsx`.
      - *Marketing, Legal, Billing Modals, Auth Edge & Shared Chrome:* `LandingPage.tsx`, `UpgradePlanModal.tsx`, `BillingUpgradePanel.tsx`, `TermsPage.tsx`, `PrivacyPage.tsx`, `PlatformAdminPage.tsx`, `PlatformBillingTab.tsx`, `ChangePasswordPage.tsx`, `ForbiddenPage.tsx`, `AppErrorBoundary.tsx`, `EmptyState.tsx`, `ToastContainer.tsx`, `App.tsx`, `Can.tsx`, `Guards.tsx`, `main.tsx`.
- **GAPS:**
  - All printed customer/supplier documents (`ThermalReceipt`, `CreditNoteReceipt`, `LabelPrintModal`, `PayablesDocumentReceipt`) are English-only.
  - Dashboard, Expenses, Cheques, Staff, Shifts, Returns/Exchanges, Batches, Adjustments, AP Ledger/Payments, and Marketing/Legal pages are completely untranslated.
  - Heavily used pages (`ReportsPage`, `PosCheckoutPage`, `SettingsPage`) are only surface-translated.

---

## (a) Summary Table of All 13 Audited Items

| # | Feature Area | STATUS | Key Gap Summary |
|---:|---|---|---|
| 1 | Held / parked bills | `MISSING` | POS cart is volatile in-memory state; zero suspend/resume or offline hold store |
| 2 | Cash drawer & hardware drawer kick | `PARTIAL` | Has shifts/float/Z-report, **lacks** blind close, safe drops, cashier petty cash, variance approval, ESC/POS kick |
| 3 | Receipt printing, `si`/`ta` thermal & templates | `PARTIAL` | Browser `window.print()` only; has custom footer & 58/80mm toggle, **lacks** logo, i18n labels, bundled fonts, ESC/POS raster |
| 4 | Customer profile (history, credit, last purchase) | `PARTIAL` | `/customers` list & credit settle exist, **lacks** profile/drawer, purchase & credit ledger history, last purchase |
| 5 | Loyalty points, store credit, gift cards | `MISSING` | Zero loyalty, redeemable store-credit wallets/vouchers, or gift card models/UI |
| 6 | Purchase Orders, supplier price history, reorder suggestions | `MISSING` | Direct GRNs & basic low-stock count exist, **lacks** PO workflow, price history, and reorder quantities |
| 7 | Stocktake / cycle count with variance approval | `MISSING` | Only single-item `StockAdjustment`; zero count sessions or discrepancy approvals |
| 8 | Retail & profit reports (fast/slow, expiry, cashier, tender, hourly) | `PARTIAL` | Has summary/profit/returns-by-cashier/batches, **lacks** slow/dead stock, hourly, profit-by-category, full cashier stats, Card/QR UI cards |
| 9 | Owner dashboard & daily summary sharing | `PARTIAL` | Mobile-responsive role KPIs exist, **lacks** today's expenses/net profit, auto-refresh, shareable/scheduled daily summary |
| 10 | Fraud signals & unified owner screen | `PARTIAL` | Captures voids/QR reuse/offline tamper/returns, **lacks** after-hours detection, discount/variance alerts, single owner aggregation view |
| 11 | Customer display, multi-branch & stock transfers | `MISSING` | Single-location `Shop` only; **marketing (`pricing.ts`) over-promises non-existent multi-branch features** |
| 12 | Web Push notifications / SW push | `MISSING` | `VitePWA` `generateSW` only precaches static assets; zero `PushManager` / VAPID code |
| 13 | Receipt & UI i18n coverage (`si` / `ta` / `en`) | `PARTIAL` | 22/60 `.tsx` files use `useTranslation`; **all printed receipts & 38 UI files remain untranslated English** |

---

## (b) Top 5 Most Important Gaps for a Small Sri Lankan Retail Shop

1. **Untranslated Thermal Receipts & Key Daily Screens + Lack of Direct ESC/POS Raster Printing (`#3`, `#13`):**  
   In Sri Lankan groceries, pharmacies, and hardware shops, both customers and counter staff rely heavily on Sinhala/Tamil readability, and many mobile/tablet setups use inexpensive 58mm Bluetooth ESC/POS thermal printers. Leaving `ThermalReceipt.tsx`, `CreditNoteReceipt.tsx`, `DashboardPage.tsx`, `ShiftModals.tsx`, `ExpensesPage.tsx`, and `ReportsPage` tables in hardcoded English — without raw ESC/POS raster printing or bundled Sinhala/Tamil fonts — creates immediate day-1 adoption friction.
2. **No Blind Shift Close, Safe Drops, or Cashier Petty-Cash Logging (`#2`):**  
   Displaying `Expected Cash in Drawer` and pre-filling it as the input placeholder (`ShiftModals.tsx:507, 532`) lets cashiers copy the expected figure instead of genuinely counting the drawer. Furthermore, cashiers cannot record small cash payouts (e.g., milk/tea/porter fees) because `CASHIER` lacks `expenses.manage` (`backend/core/rbac.py:140-148`), causing unrecorded till variances.
3. **No Held / Parked Bills at POS (`#1`):**  
   Retail queues stall whenever a customer pauses to grab a forgotten item or confirm a transfer. Without 1-tap Park/Resume Bill (surviving page refresh/offline), cashiers must void or wipe the whole cart and re-scan items.
4. **No Dead/Slow Stock Report, Hourly Sales, or Reorder-to-PO Workflow (`#6`, `#8`):**  
   Small retailers operate on tight working capital; dead stock silently locks up cash, while out-of-stock fast movers lose sales. Without a slow/dead stock aging report, hourly peak-traffic insight, supplier cost history, and actionable reorder suggestions/POs, restocking remains guesswork.
5. **No Customer Purchase & Credit Statement History (plus False Multi-Branch Marketing Claims) (`#4`, `#11`):**  
   Sri Lankan shops extending customer credit ("credit book") constantly resolve disputes by checking *what was bought and when payments were made*. Adding a Customer Profile statement (`invoices + credit repayments + last purchase`) directly cuts credit disputes — and removing or shipping the advertised Multi-Branch / SMS-WhatsApp Pack claims in `frontend/src/lib/pricing.ts` is critical to avoid misleading paying subscribers.

---

## (c) Security & Data-Integrity Risks Observed

1. **[CRITICAL — Financial Data Corruption] Multi-Unit Gross Profit Severely Overstated on Owner Dashboards**
   - **Files:** `backend/sales/views.py` (`DashboardAnalyticsView` at `L831, L846`; `DashboardSummaryView` at `L966, L989`) vs `backend/sales/serializers.py` (`L581-L592`) & `backend/sales/models.py` (`InvoiceItem` at `L707-L734`).
   - **Mechanism:** `InvoiceItem` stores `unit_price` per **sold packaging unit** (e.g., 1 Box = `Rs. 1,200`), `qty_in_unit` (`1.000`), `quantity` in **BASE units** (`12.000` pcs), `cost_price_at_sale` per **BASE unit** (`Rs. 80/pc`), and `line_total` (`Rs. 1,200`). While `build_profit_report_data` (`backend/sales/reports.py:311, 318-324`) correctly computes `line_total - quantity * cost_price_at_sale` (`1200 - 960 = Rs. 240`), both Dashboard views compute `(F('unit_price') - F('cost_price_at_sale')) * F('quantity')` — yielding `(1200 - 80) * 12 = Rs. 13,440` gross profit (and the same bug on `SalesReturnItem` subtraction).

2. **[HIGH — Inventory & FEFO Integrity / Input Security] Writable `stock_quantity`, Legacy `adjust_stock`, and Legacy `upload_csv` Desync Batches & Bypass Import Sanitization**
   - **Files:** `backend/inventory/serializers.py` (`ProductSerializer.Meta` at `L277, L286-L295`), `backend/inventory/views.py` (`ProductViewSet.perform_update` at `L183-L232`; `adjust_stock` at `L293-L348`; `upload_csv` at `L357-L430+`).
   - **Mechanism:**
     - `stock_quantity` is not in `ProductSerializer.Meta.read_only_fields`, so `PATCH /api/inventory/products/{public_id}/` modifies stock without `select_for_update()`.
     - `perform_update`, legacy `adjust_stock`, and legacy `upload_csv` update `Product.stock_quantity` directly without updating `ProductBatch.quantity_remaining`, causing batch FEFO totals to drift out of sync with product stock.
     - Legacy `/api/inventory/products/upload-csv/` bypasses `backend/core/bulk_import.py`'s 5 MB cap, 5,000-row cap, MIME checks, and spreadsheet formula-injection sanitization (`=`, `+`, `-`, `@`).

3. **[HIGH — Anti-Tamper Bypass & Credit Policy Bypass] Offline Sync Adopts Broken Hash Chains & Saves Disallowed Offline Credit Sales**
   - **File:** `backend/sales/offline_sync.py` (`L611-L625`, `L840-L862`).
   - **Mechanism:**
     - At `L622`, `device_locked.last_bill_hash = payload_hash or expected_hash`: when a bill fails SHA-256 verification (`HASH_CHAIN_BROKEN`), the server still persists the attacker's forged `payload_hash` as the new device chain head (and advances `last_sequence_number`), allowing subsequent tampered bills chained off that forged hash to pass validation cleanly.
     - At `L840-L862`, even when `allow_offline_credit_sales=False` (`OFFLINE_CREDIT_DISABLED`) or a customer exceeds `credit_limit` (`CREDIT_LIMIT_EXCEEDED`), the invoice is still committed and `customer.total_credit_balance` is still incremented.

4. **[MEDIUM/HIGH — Financial Misreporting & Deleted-Record Leakage] Dashboard KPIs Mix Card/QR Into `cash_collected` and Omit `is_deleted=False`**
   - **File:** `backend/sales/views.py` (`DashboardAnalyticsView` at `L806, L854-L863, L886`; `DashboardSummaryView` at `L1112-L1118, L1156, L1174, L1181`).
   - **Mechanism:**
     - `cash_collected` and `today_cash_collected` aggregate `Sum('amount_paid')` across ALL payment methods (`CASH`, `CARD`, `QR`, `MIXED`), overstating physical cash collected (whereas `reports.py` properly separates split columns).
     - Low-stock and customer credit queries omit `is_deleted=False`, letting soft-deleted products/customers inflate dashboard counts and credit totals.

5. **[MEDIUM — 500 Server Error / UUID Contract Violation] Unvalidated Integer Query Filters on `customer` and `category`**
   - **Files:** `backend/sales/views.py` (`CreditPaymentViewSet.get_queryset` at `L678-L680`), `backend/inventory/views.py` (`ProductViewSet.get_queryset` at `L120-L122`).
   - **Mechanism:** Filtering `queryset.filter(customer_id=customer_id)` and `queryset.filter(category_id=category_id)` directly on raw query parameters fails with `ValueError` / DB `DataError` (`500` on PostgreSQL) if a UUID `public_id` is passed instead of an integer PK.

6. **[MEDIUM — Fraud Review Bypass & Unbounded Memory Scan] `QrReuseAlertsView` Python Filtering & `QrReuseResolveView` Global Status Overwrite**
   - **File:** `backend/sales/views.py` (`QrReuseAlertsView` at `L1856-L1893`; `QrReuseResolveView` at `L1896-L1947`).
   - **Mechanism:**
     - `QrReuseAlertsView` loads all matching invoices into Python memory (`[inv for inv in base_qs if 'QR_REFERENCE_REUSED' in (inv.sync_flags or [])]`) before pagination instead of filtering in SQL.
     - `QrReuseResolveView.post` sets `invoice.sync_review_status = RESOLVED` globally across the invoice (`L1924`). If an offline invoice had both `QR_REFERENCE_REUSED` and `HASH_CHAIN_BROKEN` / `PRICE_MISMATCH` / `STOCK_CONFLICT`, clearing the QR alert also marks the unresolved offline tamper/stock flags as `RESOLVED` in `OfflineSyncReviewTab`.

7. **[MEDIUM — RBAC Separation-of-Duties & Missing View Guard] `INVENTORY_MANAGER` Financial AP/Cheque Creation & Unguarded `retrieve`**
   - **Files:** `backend/core/rbac.py` (`L149-L158`), `backend/purchasing/views.py` (`_assert_financial_ap_role` at `L59-L68`; `SupplierPaymentViewSet` at `L195-L260`; `SupplierReturnViewSet` at `L263-L304`), `backend/purchasing/services.py` (`L368-L400`).
   - **Mechanism:** `SupplierPaymentViewSet` sets `allow_inventory_manager=True` on `list`/`create` and forgets `_assert_financial_ap_role` on `retrieve`, allowing `INVENTORY_MANAGER` to issue financial AP payments and create Outgoing `PDCheque`s (`services.py:369-384`) despite having zero `cheques.*` permissions in `core/rbac.py`.

8. **[MEDIUM — Legacy Return Path & Exchange QR Gap] Coexisting Legacy Return Endpoint & Missing Exchange QR Reuse Check**
   - **Files:** `backend/sales/views.py` (`InvoiceViewSet.return_goods` at `L357-L380+`), `backend/sales/returns_service.py` (`_create_exchange_invoice` at `L135-L190+`).
   - **Mechanism:** Legacy `POST /api/sales/invoices/{public_id}/return/` remains active alongside Stage 9 `SalesReturnViewSet` (`/api/sales/returns/`), bypassing Stage 9 `return_window_days`, `DAMAGED` write-off tracking, and `RegisterShift` cash-refund linkage. Meanwhile, Stage 9 `_create_exchange_invoice` does not invoke `check_qr_reference_reused_48h` on exchange balance payments.

9. **[LOW/MEDIUM — Operational Scale & Config Trust Risks] Hardcoded `page_size: 100` Dropdowns & Conflicting Commercial Config**
   - **Files:** `frontend/src/features/inventory/BatchesTab.tsx` (`L64-L67`), `frontend/src/features/purchasing/NewGRNModal.tsx` (`L82-L90`), `frontend/src/lib/pricing.ts` (`L11, L96-L146`) vs `backend/billing/providers.py` (`L42-L53`).
   - **Mechanism:** Hardcoding `page_size: 100` silently omits products/suppliers beyond item #100 in dropdown selectors; `pricing.ts` displays placeholder bank account text (`1000-XXXX-XXXX`) conflicting with `billing/providers.py` (`8001234567`) and advertises unbuilt multi-branch & automated SMS/WhatsApp pack features.

---

## Resolved in Stage 15H

All 9 items in Section (c) above (plus unbuilt commercial feature claims noted in `(b)(5)` / `#11`) have been fixed across Phase 1 (Backend) and Phase 2 (Frontend):

1. **Dashboard Multi-Unit Gross Profit Overstatement:** Extracted shared `compute_period_profit_totals()`, `line_cogs_expression()`, and `line_gross_profit_expression()` (`line_total - quantity(BASE) * cost_price_at_sale`) in `backend/sales/profit_math.py`, consumed identically by `DashboardAnalyticsView`, `DashboardSummaryView`, and `reports.build_profit_report_data`.
2. **Writable `stock_quantity`, Batch Desync & Legacy CSV Upload:** Marked `ProductSerializer.stock_quantity` read-only (UI opening stock routes through `createStockAdjustment`), unified all stock mutations through `apply_stock_adjustment()` in `backend/inventory/services.py` (with `select_for_update()` and FEFO `ProductBatch` reconciliation + `check_stock_integrity` command), and retired legacy `upload_csv` (`410 Gone`) in favor of Stage 13 `bulk_import.py`.
3. **Offline Sync Broken-Chain Adoption & Disallowed Credit Mutation:** Updated `backend/sales/offline_sync.py` so `HASH_CHAIN_BROKEN` never persists client hashes as device chain head, tracks `PosDevice.broken_chain_count` against `ShopSettings.lock_device_after_broken_chain` (configured in `SettingsPage.tsx`), and holds disallowed/over-limit credit sales (`offline_credit_posted=False`, `PENDING_REVIEW`) for explicit OWNER/MANAGER resolution in `OfflineSyncReviewTab.tsx` (`APPROVE_AND_POST_CREDIT`, `RECLASSIFY_AS_CASH`, `REJECT_FOR_MANUAL_HANDLING`).
4. **Dashboard `cash_collected` Tender Mixing & Deleted Record Leakage:** Updated `DashboardAnalyticsView` and `DashboardSummaryView` to aggregate only physical cash tenders (`CASH` + split `cash_paid_amount`, excluding Card/QR) and enforce `is_deleted=False` on low-stock & customer credit queries.
5. **Unvalidated Integer Filters on `?customer=` & `?category=`:** Enforced UUID `public_id` validation via `parse_uuid_query_param` in `backend/core/filters.py`, `ProductViewSet`, and `CreditPaymentViewSet`, and updated `InventoryPage.tsx` category filter options to send `c.public_id`.
6. **QR Reuse SQL Filtering & Per-Flag Status Resolution:** Moved `QrReuseAlertsView` filtering into SQL (JSONB / Cast queries) and updated `QrReuseResolveView` to mark `QR_REFERENCE_REUSED` inside `Invoice.resolved_flags` without overwriting unresolved tamper or stock flags globally.
7. **`INVENTORY_MANAGER` Financial AP Access:** Added `_assert_financial_ap_role` in `backend/purchasing/views.py` restricting financial payables (`SupplierPaymentViewSet` retrieve/list/create/reverse, `SupplierLedgerEntryViewSet`, AP aging, outgoing PD cheques) to `OWNER`/`MANAGER`/`ACCOUNTANT` while permitting `INVENTORY_MANAGER` on physical `SupplierReturn` debit notes.
8. **Legacy Return Bypass & Exchange QR Reuse Check:** Retired `POST /api/sales/invoices/{public_id}/return/` (`410 Gone`), enforced Stage 9 `/api/sales/returns/` (with 48h `check_qr_reference_reused_48h` on QR exchange balance payments), and wired exchange QR tender inputs into `ReturnExchangeModal.tsx`.
9. **100-Item Dropdown Limits, Placeholder Bank Details & Unbuilt Claims:** Replaced all `page_size: 100` selectors with reusable debounced scroll-paginated `AsyncSearchableSelect` (`BatchesTab`, `AdjustmentsTab`, `NewAdjustmentModal`, `NewGRNModal`, `PurchasingPage`, `SupplierPaymentModal`, `SupplierReturnModal`, `SupplierReturnsTab`, `ChequesPage`, `PriceListsPage`, `CustomersPage`, `PosCheckoutPage`); removed hardcoded bank placeholders (`1000-XXXX-XXXX`, `8001234567`) and unbuilt multi-branch / SMS-WhatsApp pack claims from `pricing.ts` & marketing/legal/billing pages, wired `GET /api/billing/bank-details/` with `"Contact us to complete payment"` unconfigured fallback, and added automated checks in `frontend/tests/integrity.test.mjs`.
