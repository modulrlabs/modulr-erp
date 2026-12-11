/**
 * TypeScript Data Contracts for Modulr ERP + POS SaaS
 * Strictly aligned with Stage 1 Django REST Framework serializers.
 */

export type UserRole =
  | 'OWNER'
  | 'MANAGER'
  | 'CASHIER'
  | 'INVENTORY_MANAGER'
  | 'ACCOUNTANT';

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export type PlanTier = 'TRIAL' | 'STARTER' | 'GROWTH' | 'BUSINESS_PRO';
export type BillingCycle = 'MONTHLY' | 'ANNUAL';
export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
export type UIMode = 'SIMPLE' | 'ADVANCED';
export type PreferredLanguage = 'en' | 'si' | 'ta';
export type BusinessType =
  | 'GROCERIES'
  | 'FRUITS_VEGETABLES'
  | 'BAKERY_SWEETS'
  | 'CLOTHING_FASHION'
  | 'BEAUTY_COSMETICS'
  | 'MOBILE_ACCESSORIES'
  | 'ELECTRONICS_GADGETS'
  | 'COMPUTERS_IT'
  | 'HOME_FURNITURE'
  | 'HARDWARE_CONSTRUCTION'
  | 'VEHICLE_SPARE_PARTS'
  | 'AGRICULTURE_FARMING'
  | 'PETS_ANIMALS'
  | 'KIDS_BABY'
  | 'SPORTS_OUTDOOR'
  | 'BOOKS_STATIONERY'
  | 'OTHER_RETAIL';

export interface UserProfile {
  id: number;
  public_id?: string;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  role: UserRole;
  is_superuser?: boolean;
  must_change_password?: boolean;
  has_manager_approval_pin?: boolean;
  preferred_language?: PreferredLanguage;
  is_owner?: boolean;
  is_cashier?: boolean;
}

export interface ShopFeatures {
  enable_credit_module: boolean;
  enable_whatsapp_alerts: boolean;
}

export interface ShopProfile {
  id: number;
  public_id: string;
  name: string;
  address: string;
  phone: string;
  is_active?: boolean;
  plan_tier?: PlanTier;
  billing_cycle?: BillingCycle;
  requested_plan?: PlanTier | '';
  applied_coupon?: string | null;
  discount_percent?: number;
  discount_ends_at?: string | null;
  payment_reference?: string;
  subscription_status?: SubscriptionStatus;
  effective_subscription_status?: SubscriptionStatus;
  trial_ends_at?: string | null;
  subscription_ends_at?: string | null;
  days_remaining?: number | null;
  days_until_expiry?: number | null;
  is_subscription_valid?: boolean;
  max_staff?: number;
  staff_count?: number;
  referral_code?: string;
  tax_mode?: TaxMode;
  tax_rate_pct?: string;
  tax_label?: string;
  require_pos_shift?: boolean;
  enable_pos_customer_phone?: boolean;
  return_window_days?: number;
  require_manager_approval_for_returns?: boolean;
  whatsapp_supplier_alerts_enabled?: boolean;
  offline_mode_enabled?: boolean;
  allow_offline_credit_sales?: boolean;
  lock_device_after_broken_chain?: number;
  multi_unit_enabled?: boolean;
  price_lists_enabled?: boolean;
  qr_payments_enabled?: boolean;
  require_qr_reference?: boolean;
  block_sale_below_cost?: BelowCostPolicy;
  business_type?: BusinessType;
  ui_mode?: UIMode;
  onboarding_completed?: boolean;
  enable_batch_expiry?: boolean;
  receipt_footer?: string;
  features: ShopFeatures;
}

export type TaxMode = 'NONE' | 'INCLUSIVE' | 'EXCLUSIVE';
export type BelowCostPolicy = 'OFF' | 'WARN' | 'BLOCK';

export interface ShopSettings {
  managers_can_edit_products: boolean;
  managers_can_view_cost_price: boolean;
  managers_can_view_profit: boolean;
  managers_can_manage_purchasing: boolean;
  managers_can_manage_cashiers: boolean;
  cashier_max_discount_pct: string;
  tax_mode: TaxMode;
  tax_rate_pct: string;
  tax_label: string;
  require_pos_shift: boolean;
  enable_pos_customer_phone: boolean;
  return_window_days?: number;
  require_manager_approval_for_returns?: boolean;
  whatsapp_supplier_alerts_enabled?: boolean;
  offline_mode_enabled?: boolean;
  allow_offline_credit_sales?: boolean;
  lock_device_after_broken_chain?: number;
  multi_unit_enabled?: boolean;
  price_lists_enabled?: boolean;
  qr_payments_enabled?: boolean;
  require_qr_reference?: boolean;
  block_sale_below_cost?: BelowCostPolicy;
  business_type?: BusinessType;
  ui_mode?: UIMode;
  onboarding_completed?: boolean;
  enable_batch_expiry?: boolean;
  receipt_footer?: string;
}

export interface Category {
  id: number;
  public_id: string;
  name: string;
  description: string;
  product_count?: number;
}

export interface ProductUnit {
  id: number;
  public_id: string;
  product: number;
  product_public_id?: string;
  name: string;
  conversion_factor: string;
  barcode: string | null;
  selling_price: string | null;
  effective_selling_price: string;
  is_active: boolean;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

export interface Product {
  id: number;
  public_id: string;
  category: number | null;
  category_name: string | null;
  name: string;
  barcode: string | null;
  sku?: string;
  unit_of_measure?: string;
  cost_price?: string; // Absent when user lacks inventory.view_cost_price
  selling_price: string;
  stock_quantity: string;
  reorder_level: string;
  is_low_stock: boolean;
  needs_label_reprint?: boolean;
  is_sample?: boolean;
  units?: ProductUnit[];
  created_at?: string;
  updated_at?: string;
}

export interface ProductBarcodeLookupResponse extends Product {
  matched_unit?: ProductUnit | null;
}

export interface Customer {
  id: number;
  public_id: string;
  name: string;
  phone: string;
  address?: string;
  total_credit_balance: string;
  credit_limit?: string | null;
  price_list?: number | null;
  price_list_public_id?: string | null;
  price_list_name?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CreateCustomerPayload {
  name: string;
  phone?: string;
  address?: string;
  price_list?: number | null;
}

export type UpdateCustomerPayload = Partial<CreateCustomerPayload>;

export type CreditPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';

export interface CreditPaymentPayload {
  customer: number;
  amount_paid: string;
  payment_method: CreditPaymentMethod;
  notes?: string;
}

export interface CreditPaymentResponse {
  id: number;
  public_id: string;
  customer: number;
  customer_name: string;
  amount_paid: string;
  payment_method: CreditPaymentMethod;
  notes?: string;
  received_by: number | null;
  received_by_name?: string;
  created_at: string;
}

export type PDChequeDirection = 'INCOMING' | 'OUTGOING';
export type PDChequeStatus = 'PENDING' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED' | 'CANCELLED';

export interface PDCheque {
  id: number;
  public_id: string;
  direction: PDChequeDirection;
  direction_display?: string;
  customer: number | null;
  customer_name: string | null;
  supplier: number | null;
  supplier_public_id?: string | null;
  supplier_name: string | null;
  cheque_number: string;
  bank_name: string;
  amount: string;
  due_date: string;
  status: PDChequeStatus;
  status_display?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CreatePDChequePayload {
  direction?: PDChequeDirection;
  customer?: number | null;
  supplier?: number | null;
  cheque_number: string;
  bank_name: string;
  amount: string;
  due_date: string;
  notes?: string;
}

export interface UpdatePDChequeStatusPayload {
  status: 'PENDING' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED' | 'CANCELLED';
  notes?: string;
}

export interface InvoiceItemResponse {
  id: number;
  product: number;
  product_name: string;
  unit?: number | null;
  unit_public_id?: string | null;
  unit_name_snapshot?: string;
  unit_factor_snapshot?: string;
  qty_in_unit?: string;
  quantity: string;
  unit_price: string;
  cost_price_at_sale?: string;
  line_total: string;
  display_line?: string;
}

export type PaymentMethod = 'CASH' | 'CARD' | 'QR' | 'CREDIT' | 'MIXED';
export type QrProvider = 'LANKAQR' | 'BANK_APP' | 'WALLET' | 'OTHER';
export type InvoiceStatus = 'COMPLETED' | 'VOIDED' | 'PARTIALLY_RETURNED' | 'RETURNED';

export type ReturnMethod = 'CASH' | 'QR' | 'CUSTOMER_CREDIT' | 'EXCHANGE';
export type ReturnItemCondition = 'RESTOCK' | 'DAMAGED';

export interface SalesReturnItemResponse {
  id: number;
  public_id: string;
  product: number;
  product_name: string;
  invoice_item: number;
  unit?: number | null;
  unit_public_id?: string | null;
  unit_name_snapshot?: string;
  unit_factor_snapshot?: string;
  qty_in_unit?: string;
  quantity: string;
  return_qty?: string;
  condition?: ReturnItemCondition;
  condition_display?: string;
  unit_price: string;
  unit_refund_price?: string;
  cost_price_at_sale?: string;
  unit_cost_snapshot?: string;
  line_total: string;
  line_refund_amount?: string;
  display_line?: string;
}

export interface SalesReturnResponse {
  id: number;
  public_id: string;
  return_number: string;
  credit_note_number?: string;
  invoice: number;
  original_invoice_public_id?: string;
  invoice_number: string;
  shift_public_id?: string | null;
  refund_method?: ReturnMethod;
  refund_method_display?: string;
  exchange_invoice?: number | null;
  exchange_invoice_public_id?: string | null;
  exchange_invoice_number?: string | null;
  exchange_invoice_total?: string | null;
  exchange_invoice_amount_paid?: string | null;
  reason: string;
  total_refund_amount: string;
  total_cost_reversed?: string;
  credit_reversed: string;
  cash_refunded: string;
  qr_refunded?: string;
  qr_reference?: string;
  processed_by: number | null;
  processed_by_name?: string;
  approved_by?: number | null;
  approved_by_name?: string | null;
  items: SalesReturnItemResponse[];
  created_at: string;
}

export type SyncReviewStatus =
  | 'NONE'
  | 'PENDING_REVIEW'
  | 'FLAGGED'
  | 'STOCK_CONFLICT'
  | 'RESOLVED';

export type OfflineCreditAction =
  | ''
  | 'APPROVE_AND_POST_CREDIT'
  | 'RECLASSIFY_AS_CASH'
  | 'REJECT_FOR_MANUAL_HANDLING';

export interface InvoiceResponse {
  id: number;
  public_id: string;
  invoice_number: string;
  status: InvoiceStatus;
  status_display?: string;
  customer?: number | null;
  customer_name?: string;
  customer_phone?: string;
  cashier?: number;
  cashier_name?: string;
  shift_public_id?: string | null;
  shift_counter_name?: string | null;
  subtotal: string;
  discount: string;
  tax_mode: TaxMode;
  tax_rate_pct: string;
  tax_label: string;
  tax_amount: string;
  total_amount: string;
  payment_method: PaymentMethod;
  payment_method_display?: string;
  amount_paid: string;
  cash_paid_amount?: string;
  card_paid_amount?: string;
  qr_paid_amount?: string;
  payment_reference?: string;
  qr_provider?: QrProvider | '';
  qr_provider_display?: string;
  confirmed_by_cashier?: boolean;
  credit_amount: string;
  exchange_credit_applied?: string;
  price_list_used?: number | null;
  price_list_used_public_id?: string | null;
  price_list_used_name?: string | null;
  below_cost_warning?: boolean;
  price_override_approved_by?: number | null;
  price_override_approved_by_name?: string | null;
  notes?: string;
  void_reason?: string | null;
  voided_at?: string | null;
  voided_by?: number | null;
  is_offline_synced?: boolean;
  offline_device_code?: string | null;
  offline_sequence_no?: number | null;
  offline_bill_number?: string;
  client_created_at?: string | null;
  sync_review_status?: SyncReviewStatus;
  sync_review_status_display?: string;
  sync_flags?: string[];
  resolved_flags?: string[];
  sync_flag_details?: string;
  offline_credit_posted?: boolean;
  offline_credit_action?: OfflineCreditAction;
  sync_resolved_by_name?: string | null;
  sync_resolved_at?: string | null;
  sync_resolution_notes?: string;
  is_provisional_offline?: boolean;
  items: InvoiceItemResponse[];
  returns?: SalesReturnResponse[];
  whatsapp_share_url: string;
  created_at: string;
  updated_at?: string;
}

export interface PosDevice {
  id: number;
  public_id: string;
  device_code: string;
  client_device_uuid: string;
  device_name: string;
  registered_by: number;
  registered_by_name: string;
  is_active: boolean;
  revoked_by: number | null;
  revoked_by_name: string | null;
  revoked_at: string | null;
  offline_grant_expires_at: string | null;
  last_seen_at: string;
  last_sequence_number: number;
  last_bill_hash: string;
  broken_chain_count?: number;
  created_at: string;
  server_time?: string;
}

export interface SplitPaymentsInput {
  cash?: string;
  card?: string;
  qr?: string;
}

export interface OfflineSyncBillItemPayload {
  product_id: number;
  unit_id?: number | null;
  quantity: string;
  unit_price: string;
}

export interface OfflineSyncBillPayload {
  payload_version?: number;
  client_uuid: string;
  device_uuid: string;
  sequence_number: number;
  offline_bill_number: string;
  payload_hash: string;
  client_created_at: string;
  payment_method: PaymentMethod | 'CHEQUE';
  payment_reference?: string;
  qr_provider?: QrProvider | '';
  confirmed_by_cashier?: boolean;
  price_list_id?: number | string | null;
  split_payments?: SplitPaymentsInput | null;
  discount: string;
  amount_paid: string;
  client_reported_total: string;
  customer_id: number | null;
  customer_phone?: string;
  shift_id?: string | null;
  notes?: string;
  items: OfflineSyncBillItemPayload[];
}

export interface OfflineBillSyncResult {
  client_uuid: string | null;
  status: 'OK' | 'DUPLICATE' | 'FLAGGED' | 'PENDING_REVIEW' | 'STOCK_CONFLICT' | 'REJECTED';
  public_id?: string;
  invoice_number?: string;
  offline_bill_number?: string;
  total_amount?: string;
  sync_review_status?: SyncReviewStatus;
  sync_flags?: string[];
  sync_flag_details?: string;
  detail?: string;
}

export interface OfflineSyncBatchResponse {
  summary: {
    total: number;
    synced: number;
    duplicate: number;
    flagged: number;
    pending_review: number;
    stock_conflict: number;
    rejected: number;
  };
  results: OfflineBillSyncResult[];
}

export interface SalesReturnCreatePayload {
  reason: string;
  items: {
    invoice_item_id: number;
    quantity: string;
  }[];
}

export interface Stage9SalesReturnPayload {
  original_invoice: string;
  refund_method: ReturnMethod;
  qr_reference?: string;
  payment_reference?: string;
  qr_provider?: QrProvider | '';
  reason?: string;
  items: {
    invoice_item_id: number;
    unit_id?: number | string | null;
    return_qty: string;
    condition: ReturnItemCondition;
  }[];
  shift_id?: string | null;
  approver_username?: string;
  approver_password?: string;
  approver_pin?: string;
  exchange_items?: {
    product_id: number;
    unit_id?: number | string | null;
    quantity: string;
  }[];
  exchange_payment_method?: 'CASH' | 'CARD' | 'QR';
}

export interface DashboardOperationalSection {
  today_sales_total: string | number;
  today_invoice_count: number;
  sales_per_cashier_today: {
    cashier__username: string | null;
    invoice_count: number;
    total_sales: string | number;
  }[];
  low_stock_count: number;
  today_voided_count: number;
  today_discounted_count: number;
}

export interface DashboardProfitSection {
  today_gross_profit: string | number;
  thirty_day_gross_profit: string | number;
  thirty_day_expenses?: string | number;
  thirty_day_net_profit?: string | number;
  month_expenses?: string | number;
  month_gross_profit?: string | number;
  month_net_profit?: string | number;
}

export interface DashboardCashierSection {
  my_sales_today_count: number;
  my_sales_today_total: string | number;
}

export interface DashboardInventorySection {
  low_stock_count: number;
  low_stock_items: {
    public_id: string;
    name: string;
    stock_quantity: string;
    reorder_level: string;
  }[];
  recent_stock_movements: {
    public_id: string;
    product__name: string;
    movement_type: string;
    quantity_change: string;
    balance_after: string;
    created_at: string;
  }[];
  top_moving_items: {
    product__public_id: string;
    product__name: string;
    units_sold: string;
  }[];
}

export interface DashboardFinanceSection {
  today_sales_total: string | number;
  thirty_day_sales_total: string | number;
  today_cash_collected: string | number;
  total_tax_collected: string | number;
  today_credit_issued?: string | number;
  outstanding_credit_total?: string | number;
  upcoming_cheques_7d_count?: number;
}

export interface DashboardSummaryResponse {
  operational?: DashboardOperationalSection;
  profit?: DashboardProfitSection;
  cashier?: DashboardCashierSection;
  inventory?: DashboardInventorySection;
  finance?: DashboardFinanceSection;
}

export interface CartItem {
  product: Product;
  unit?: ProductUnit | null;
  quantity: string; // Precision decimal string in selected unit (or base unit if unit is null)
  unitPrice: string;
  lineTotal: string;
  priceSource?: string;
  priceListName?: string | null;
}

export interface CheckoutPayload {
  customer?: number | null;
  customer_phone?: string;
  payment_method: PaymentMethod;
  payment_reference?: string;
  qr_provider?: QrProvider | '';
  confirmed_by_cashier?: boolean;
  split_payments?: SplitPaymentsInput | null;
  price_list_id?: number | string | null;
  approver_username?: string;
  approver_password?: string;
  approver_pin?: string;
  discount: string;
  amount_paid: string;
  notes?: string;
  shift_id?: string | null;
  items: {
    product_id: number;
    unit_id?: number | string | null;
    quantity: string;
  }[];
}

export interface LoginResponse {
  access: string;
  user: UserProfile;
  shop: ShopProfile | null;
  permissions: string[];
  must_change_password: boolean;
}

export interface MeResponse extends UserProfile {
  shop: (Omit<ShopProfile, 'features'> & {
    enable_credit_module?: boolean;
    enable_whatsapp_alerts?: boolean;
    features?: ShopFeatures;
  }) | null;
  permissions: string[];
  must_change_password: boolean;
}

export interface RegisterShopPayload {
  shop_name: string;
  address?: string;
  phone?: string;
  username: string;
  email?: string;
  password: string;
  first_name?: string;
  last_name?: string;
  selected_plan?: PlanTier;
  billing_cycle?: BillingCycle;
  coupon_code?: string;
  referral_code?: string;
}

export interface PromoStatusResponse {
  code: string;
  valid: boolean;
  discount_percent: number;
  duration_months: number;
  max_redemptions: number;
  redeemed_count: number;
  spots_remaining: number;
  message: string;
}

export interface SubmitSubscriptionPaymentPayload {
  requested_plan: Exclude<PlanTier, 'TRIAL'>;
  billing_cycle: BillingCycle;
  payment_reference: string;
  coupon_code?: string;
}

export interface StaffMember {
  id: number;
  public_id: string;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  date_joined: string;
}

export interface CreateStaffPayload {
  first_name: string;
  last_name?: string;
  email?: string;
  role: UserRole;
}

export interface CreateStaffResponse extends StaffMember {
  temporary_password: string;
}

export interface ResetPasswordResponse {
  public_id: string;
  username: string;
  temporary_password: string;
  must_change_password: boolean;
}

export type UpdateShopSettingsPayload = Partial<ShopSettings>;

export interface AuditLogEntry {
  id: number;
  public_id: string;
  actor_username: string;
  action: string;
  target_model: string;
  target_id: string;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  ip_address: string | null;
  user_agent: string;
  created_at: string;
}

export interface CsvImportResponse {
  message: string;
  created: number;
  updated: number;
  errors: string[];
}

export interface ReportPeriod {
  date_from: string;
  date_to: string;
}

export interface PaymentBreakdownItem {
  payment_method: PaymentMethod;
  invoice_count: number;
  total_amount: string;
  amount_paid: string;
  credit_amount: string;
}

export interface DailySalesPoint {
  date: string;
  invoice_count: number;
  net_sales: string;
}

export interface SalesSummaryReport {
  period: ReportPeriod;
  invoice_count: number;
  gross_sales: string;
  total_discount: string;
  total_tax: string;
  total_returns: string;
  net_sales: string;
  voided_count: number;
  voided_amount: string;
  total_cash_collected: string;
  total_credit_issued: string;
  payment_breakdown: PaymentBreakdownItem[];
  daily_trend: DailySalesPoint[];
}

export interface DailyProfitPoint {
  date: string;
  net_revenue: string;
  cogs: string;
  gross_profit: string;
  expenses?: string;
  net_profit?: string;
  margin_pct: string;
}

export interface TopProductProfitItem {
  product_id: string;
  product_name: string;
  sku: string;
  units_sold: string;
  net_revenue: string;
  cogs: string;
  gross_profit: string;
  margin_pct: string;
}

export interface ProfitReport {
  period: ReportPeriod;
  net_revenue: string;
  total_discount: string;
  net_cogs: string;
  gross_profit: string;
  margin_pct: string;
  total_expenses: string;
  net_profit: string;
  net_margin_pct: string;
  daily_profit: DailyProfitPoint[];
  top_products: TopProductProfitItem[];
}

export interface CashierReturnSummaryRow {
  cashier_id: number;
  cashier_username: string;
  cashier_name: string;
  cashier_role: UserRole;
  return_count: number;
  total_refund_amount: string;
  cash_refunded: string;
  credit_reversed: string;
  exchange_count: number;
  damaged_qty: string;
  damaged_value: string;
  approving_managers: string[];
}

export interface ReturnsByCashierReport {
  period: ReportPeriod;
  totals: {
    return_count: number;
    total_refund_amount: string;
    cash_refunded: string;
    credit_reversed: string;
    exchange_count: number;
    damaged_qty: string;
    damaged_value: string;
  };
  by_cashier: CashierReturnSummaryRow[];
}

export type ReportExportType = 'summary' | 'profit';

export interface Supplier {
  id: number;
  public_id: string;
  name: string;
  contact_person: string;
  phone: string;
  email: string;
  address: string;
  total_payable_balance: string;
  advance_credit_balance?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CreateSupplierPayload {
  name: string;
  contact_person?: string;
  phone?: string;
  email?: string;
  address?: string;
}

export type UpdateSupplierPayload = Partial<CreateSupplierPayload>;

export type GRNPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'CREDIT';

export interface GRNItem {
  id: number;
  public_id: string;
  product: number;
  product_name: string;
  product_barcode: string;
  unit?: number | null;
  unit_public_id?: string | null;
  unit_name_snapshot?: string;
  unit_factor_snapshot?: string;
  qty_in_unit?: string;
  unit_cost_in_unit?: string;
  quantity: string;
  unit_cost: string;
  line_total: string;
}

export interface GRN {
  id: number;
  public_id: string;
  grn_number: string;
  supplier: number;
  supplier_public_id: string;
  supplier_name: string;
  supplier_invoice_number: string;
  received_by: number;
  received_by_name: string;
  received_date: string;
  total_amount: string;
  amount_paid: string;
  credit_amount: string;
  allocated_paid_amount?: string;
  returned_credit_amount?: string;
  remaining_unpaid?: string;
  payment_method: GRNPaymentMethod;
  notes: string;
  items: GRNItem[];
  created_at: string;
  updated_at?: string;
}

export interface CreateGRNItemPayload {
  product_id: number;
  unit_id?: number | string | null;
  quantity: string;
  unit_cost: string;
  batch_number?: string;
  expiry_date?: string | null;
}

export interface CreateGRNPayload {
  supplier: number;
  supplier_invoice_number?: string;
  received_date?: string;
  payment_method: GRNPaymentMethod;
  amount_paid?: string | null;
  notes?: string;
  items: CreateGRNItemPayload[];
}

export type SupplierPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';
export type SupplierPaymentStatus = 'POSTED' | 'REVERSED';

export interface SupplierPaymentAllocation {
  id: number;
  public_id: string;
  grn: number;
  grn_public_id: string;
  grn_number: string;
  grn_received_date: string;
  allocated_amount: string;
}

export interface SupplierPayment {
  id: number;
  public_id: string;
  voucher_number: string;
  supplier: number;
  supplier_public_id: string;
  supplier_name: string;
  payment_date: string;
  amount_paid: string;
  advance_amount: string;
  payment_method: SupplierPaymentMethod;
  reference_number: string;
  cheque_record?: number | null;
  cheque_public_id?: string | null;
  cheque_number?: string | null;
  cheque_bank_name?: string | null;
  cheque_due_date?: string | null;
  cheque_status?: PDChequeStatus | null;
  status: SupplierPaymentStatus;
  reversed_by?: number | null;
  reversed_by_name?: string | null;
  reversed_at?: string | null;
  reversal_reason?: string;
  allocations?: SupplierPaymentAllocation[];
  notes: string;
  paid_by: number;
  paid_by_name: string;
  created_at: string;
}

export interface CreateSupplierPaymentAllocationInput {
  grn_id: number;
  amount: string;
}

export interface CreateSupplierPaymentPayload {
  supplier: number;
  amount_paid: string;
  payment_date?: string;
  payment_method: SupplierPaymentMethod;
  reference_number?: string;
  notes?: string;
  allow_advance?: boolean;
  allocations?: CreateSupplierPaymentAllocationInput[];
  cheque_number?: string;
  bank_name?: string;
  due_date?: string;
}

export interface SupplierOpenGRN {
  id: number;
  public_id: string;
  grn_number: string;
  supplier_invoice_number: string;
  received_date: string;
  age_days: number;
  total_amount: string;
  amount_paid: string;
  allocated_paid_amount: string;
  returned_credit_amount: string;
  remaining_unpaid: string;
}

export type SupplierLedgerEntryType =
  | 'GRN_PURCHASE'
  | 'PAYMENT'
  | 'PAYMENT_REVERSAL'
  | 'SUPPLIER_RETURN'
  | 'ADVANCE_ADJUSTMENT';

export interface SupplierLedgerEntry {
  id: number;
  public_id: string;
  supplier: number;
  supplier_name: string;
  entry_type: SupplierLedgerEntryType;
  entry_type_display: string;
  reference_number: string;
  grn: number | null;
  grn_number: string | null;
  payment: number | null;
  payment_voucher: string | null;
  supplier_return: number | null;
  debit_note_number: string | null;
  debit_amount: string;
  credit_amount: string;
  running_balance?: string;
  notes: string;
  created_by: number;
  created_by_name: string;
  created_at: string;
}

export interface SupplierLedgerResponse {
  supplier: Supplier;
  open_grns: SupplierOpenGRN[];
  entries: SupplierLedgerEntry[];
}

export interface SupplierReturnItem {
  id: number;
  public_id: string;
  product: number;
  product_public_id: string;
  product_name: string;
  product_barcode: string;
  batch: number | null;
  batch_number: string | null;
  return_qty: string;
  unit_cost: string;
  line_total: string;
}

export interface SupplierReturn {
  id: number;
  public_id: string;
  debit_note_number: string;
  supplier: number;
  supplier_public_id: string;
  supplier_name: string;
  grn: number | null;
  grn_public_id: string | null;
  grn_number: string | null;
  total_amount: string;
  reason: string;
  created_by: number;
  created_by_name: string;
  items: SupplierReturnItem[];
  created_at: string;
}

export interface CreateSupplierReturnItemInput {
  product_id: number;
  batch_id?: number | null;
  return_qty: string;
  unit_cost?: string;
}

export interface CreateSupplierReturnPayload {
  supplier: number;
  grn?: number | null;
  reason?: string;
  items: CreateSupplierReturnItemInput[];
}

export interface PayablesAgingSupplierRow {
  supplier_id: number;
  supplier_public_id: string;
  supplier_name: string;
  phone: string;
  open_grn_count: number;
  bucket_0_30: string;
  bucket_31_60: string;
  bucket_60_plus: string;
  total_payable: string;
  advance_credit: string;
}

export interface UpcomingOutgoingCheque {
  id: number;
  public_id: string;
  cheque_number: string;
  bank_name: string;
  amount: string;
  due_date: string;
  days_until_due: number;
  status: PDChequeStatus;
  supplier_id: number | null;
  supplier_public_id: string | null;
  supplier_name: string;
  supplier_phone: string;
}

export interface PayablesAgingReport {
  as_of_date: string;
  whatsapp_supplier_alerts_enabled: boolean;
  summary: {
    supplier_count: number;
    bucket_0_30: string;
    bucket_31_60: string;
    bucket_60_plus: string;
    total_payable: string;
    total_advance_credit: string;
    upcoming_cheques_count: number;
    upcoming_cheques_total: string;
  };
  suppliers: PayablesAgingSupplierRow[];
  upcoming_outgoing_cheques: UpcomingOutgoingCheque[];
}

export interface ProductBatch {
  id: number;
  public_id: string;
  product: number;
  product_public_id: string;
  product_name: string;
  batch_number: string;
  expiry_date: string | null;
  is_expired: boolean;
  quantity_received: string;
  quantity_remaining: string;
  unit_cost?: string;
  grn_item: number | null;
  created_at: string;
  updated_at?: string;
}

export type StockAdjustmentType =
  | 'DAMAGE'
  | 'EXPIRED'
  | 'THEFT_LOSS'
  | 'AUDIT_CORRECTION'
  | 'RETURN_TO_SUPPLIER';

export interface StockAdjustment {
  id: number;
  public_id: string;
  product: number;
  product_public_id: string;
  product_name: string;
  batch: number | null;
  batch_public_id: string | null;
  batch_number: string | null;
  adjustment_type: StockAdjustmentType;
  adjustment_type_display?: string;
  quantity_change: string;
  reason: string;
  adjusted_by: number;
  adjusted_by_name: string;
  created_at: string;
}

export interface CreateStockAdjustmentPayload {
  product: number;
  batch?: number | null;
  adjustment_type: StockAdjustmentType;
  quantity_change: string;
  reason: string;
}

export type RegisterShiftStatus = 'OPEN' | 'CLOSED';

export interface RegisterShift {
  id: number;
  public_id: string;
  counter_name: string;
  opened_by: number;
  opened_by_username: string;
  closed_by: number | null;
  closed_by_username: string | null;
  cashier_name: string;
  status: RegisterShiftStatus;
  status_display: string;
  opening_float: string;
  closing_cash_actual: string | null;
  expected_cash: string;
  variance: string | null;
  notes: string;
  opened_at: string;
  closed_at: string | null;
  invoice_count: number;
  cash_sales_total: string;
  card_sales_total: string;
  qr_sales_total?: string;
  credit_sales_total: string;
  cash_expenses_total?: string;
  cash_refunds_total?: string;
  qr_refunds_total?: string;
  total_cash_refunds?: string;
}

export interface OpenRegisterShiftPayload {
  counter_name: string;
  cashier_name: string;
  opening_float: string;
  notes?: string;
}

export interface CloseRegisterShiftPayload {
  closing_cash_actual: string;
  notes?: string;
}

export type ExpenseCategory =
  | 'RENT'
  | 'UTILITIES'
  | 'SALARIES'
  | 'TRANSPORT'
  | 'MAINTENANCE'
  | 'PACKAGING'
  | 'MARKETING'
  | 'OTHER';

export type ExpensePaymentMethod = 'CASH' | 'BANK' | 'CHEQUE';

export interface StoreExpense {
  id: number;
  public_id: string;
  category: ExpenseCategory;
  category_display: string;
  title: string;
  amount: string;
  payment_method: ExpensePaymentMethod;
  payment_method_display: string;
  expense_date: string;
  paid_from_drawer: boolean;
  shift_public_id: string | null;
  shift_counter_name: string | null;
  reference_no: string;
  notes: string;
  recorded_by: number;
  recorded_by_name: string;
  created_at: string;
  updated_at?: string;
}

export interface StoreExpensePayload {
  category: ExpenseCategory;
  title: string;
  amount: string;
  payment_method: ExpensePaymentMethod;
  expense_date: string;
  paid_from_drawer?: boolean;
  reference_no?: string;
  notes?: string;
}

export interface StoreExpenseCategoryBreakdown {
  category: ExpenseCategory;
  category_display: string;
  total: string;
  count: number;
}

export interface StoreExpenseSummary {
  total_expenses: string;
  expense_count: number;
  cash_drawer_payouts: string;
  top_category: StoreExpenseCategoryBreakdown | null;
  by_category: StoreExpenseCategoryBreakdown[];
}

export interface PlatformMetrics {
  total_shops: number;
  active_shops: number;
  trial_shops: number;
  expired_shops: number;
  total_users: number;
  total_invoices_system_wide: number;
}

export interface PlatformShop {
  id: number;
  public_id: string;
  name: string;
  phone: string;
  is_active: boolean;
  owner_name: string;
  owner_email: string;
  plan_tier: PlanTier;
  billing_cycle: BillingCycle;
  requested_plan: string;
  applied_coupon: string | null;
  discount_percent: number;
  discount_ends_at: string | null;
  payment_reference: string;
  subscription_status: SubscriptionStatus;
  trial_ends_at: string | null;
  subscription_ends_at: string | null;
  days_remaining: number | null;
  is_subscription_valid: boolean;
  max_staff: number;
  has_credit_module: boolean;
  require_pos_shift: boolean;
  staff_count: number;
  invoice_count: number;
  referral_code?: string;
  is_demo?: boolean;
  created_at: string;
}

export interface PlatformShopsResponse {
  metrics: PlatformMetrics;
  shops: PlatformShop[];
}

export interface PlatformSubscriptionUpdatePayload {
  plan_tier?: PlanTier;
  billing_cycle?: BillingCycle;
  subscription_status?: SubscriptionStatus;
  trial_ends_at?: string | null;
  subscription_ends_at?: string | null;
  extend_trial_days?: number;
  extend_subscription_days?: number;
  max_staff?: number;
  has_credit_module?: boolean;
  require_pos_shift?: boolean;
  is_demo?: boolean;
  clear_payment_request?: boolean;
}

export interface OnboardingTemplate {
  key: BusinessType;
  icon: string;
  label_en: string;
  label_si: string;
  label_ta: string;
  description_en: string;
  description_si: string;
  categories: { name: string; description: string }[];
  units: { symbol: string; name: string; allow_decimal: boolean }[];
  recommended_flags: {
    enable_credit_module: boolean;
    enable_batch_expiry: boolean;
    require_pos_shift: boolean;
  };
  receipt_footer: string;
  sample_products: {
    name: string;
    category: string;
    unit_of_measure: string;
    sku: string;
    cost_price: string;
    selling_price: string;
    reorder_level: string;
    stock_quantity: string;
  }[];
}

export interface OnboardingApplyPayload {
  business_type: BusinessType;
  include_samples?: boolean;
  apply_recommended_flags?: boolean;
  mark_completed?: boolean;
}

export interface OnboardingApplyResponse {
  message: string;
  business_type: BusinessType;
  categories_created: number;
  units_created: number;
  samples_created: number;
  shop: ShopProfile;
}

export type ImportModuleType = 'products' | 'customers' | 'suppliers' | 'price_list_items';

export interface BulkImportRowResult {
  row_number: number;
  status: 'OK' | 'ERROR';
  message: string;
  data: Record<string, string | null>;
}

export interface BulkImportResponse {
  dry_run: boolean;
  module: ImportModuleType;
  file_name: string;
  total_rows: number;
  valid_count: number;
  error_count: number;
  imported_count: number;
  rows: BulkImportRowResult[];
  error_report_csv: string;
  detail?: string;
}

// -----------------------------------------------------------------------------
// Stage 14: Subscription Billing Automation, Referrals & Revenue Analytics
// -----------------------------------------------------------------------------

export interface BankTransferDetails {
  bank_name: string;
  branch: string;
  account_name: string;
  account_number: string;
  whatsapp_intl: string;
  whatsapp_display: string;
}

export interface SubscriptionPlanItem {
  code: PlanTier;
  name: string;
  tagline: string;
  monthly_price_lkr: string;
  annual_price_lkr: string;
  max_staff: number;
  features_json: {
    flags?: Record<string, boolean>;
    highlights?: string[];
  };
  is_trial: boolean;
  is_active: boolean;
  sort_order: number;
}

export interface BillingPlansConfigResponse {
  plans: SubscriptionPlanItem[];
  configured?: boolean;
  bank_details: BankTransferDetails | null;
  payhere_enabled: boolean;
}

export interface BankDetailsStatusResponse {
  configured: boolean;
  bank_details: BankTransferDetails | null;
  whatsapp_intl: string;
  whatsapp_display: string;
}

export interface BillingQuoteResponse {
  plan: SubscriptionPlanItem;
  billing_period: BillingCycle;
  subtotal_lkr: string;
  discount_percent: number;
  discount_lkr: string;
  amount_lkr: string;
  coupon_code: string;
}

export type BillingPaymentMethod = 'BANK_TRANSFER' | 'PAYHERE' | 'CASH_AGENT' | 'COMPLIMENTARY';
export type BillingPaymentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REFUNDED';

export interface SubscriptionPaymentRecord {
  public_id: string;
  shop_public_id: string;
  shop_name: string;
  shop_phone: string;
  owner_name: string;
  plan_code: PlanTier;
  plan_name: string;
  billing_period: BillingCycle;
  subtotal_lkr: string;
  discount_lkr: string;
  amount_lkr: string;
  method: BillingPaymentMethod;
  status: BillingPaymentStatus;
  reference_code: string;
  bank_reference: string;
  has_slip_image: boolean;
  slip_image_url: string | null;
  submitted_by_name: string;
  reviewed_by_name: string;
  reviewed_at: string | null;
  review_note: string;
  coupon_code: string;
  period_start: string | null;
  period_end: string | null;
  provider_txn_id: string;
  invoice_public_id: string | null;
  invoice_number: string | null;
  created_at: string;
}

export interface SubscriptionPaymentCheckout {
  provider: BillingPaymentMethod;
  mode: 'MANUAL_BANK_TRANSFER' | 'GATEWAY_FORM' | 'DISABLED';
  payment_public_id: string;
  reference_code: string;
  amount_lkr: string;
  currency: string;
  instructions: {
    bank_details?: BankTransferDetails;
    transfer_remark?: string;
    whatsapp_url?: string;
    checkout_url?: string;
    message?: string;
  };
  redirect_url?: string | null;
  form_fields?: Record<string, string> | null;
}

export interface SubscriptionPaymentCreateResponse {
  payment: SubscriptionPaymentRecord;
  checkout: SubscriptionPaymentCheckout;
}

export interface SubscriptionInvoiceRecord {
  public_id: string;
  invoice_number: string;
  shop_public_id: string;
  payment_public_id: string;
  shop_name: string;
  shop_address: string;
  shop_phone: string;
  plan_code: PlanTier;
  plan_name: string;
  billing_period: BillingCycle;
  period_start: string;
  period_end: string;
  subtotal_lkr: string;
  discount_lkr: string;
  total_lkr: string;
  coupon_code: string;
  payment_method: BillingPaymentMethod;
  reference_code: string;
  issued_at: string;
  pdf_url: string;
}

export interface ReferralRecord {
  public_id: string;
  referrer_shop_name: string;
  referred_shop_name: string;
  code: string;
  status: 'PENDING' | 'QUALIFIED' | 'REWARDED';
  reward_days: number;
  reward_applied_at: string | null;
  is_flagged_abuse: boolean;
  flagged_reason: string;
  created_at: string;
}

export interface OwnerReferralSummaryResponse {
  referral_code: string;
  share_url: string;
  whatsapp_share_url: string;
  share_message: string;
  stats: {
    total_referred: number;
    pending_count: number;
    rewarded_count: number;
    total_reward_days_earned: number;
  };
  referrals: ReferralRecord[];
}

export interface PlatformRevenueMonthlyPoint {
  month: string;
  label: string;
  revenue_lkr: string;
  payment_count: number;
}

export interface PlatformRevenueMetrics {
  mrr_lkr: string;
  arr_estimate_lkr: string;
  total_revenue_lkr: string;
  total_shops: number;
  active_paid_shops: number;
  trial_shops: number;
  expired_shops: number;
  ever_paid_shops: number;
  conversion_rate_30d_pct: number;
  conversion_rate_90d_pct: number;
  churn_count_30d: number;
  churn_total_count: number;
  churn_rate_pct: number;
  pending_payments_count: number;
  founder50_redeemed: number;
  founder50_max: number;
  referral_total: number;
  referral_rewarded: number;
  referral_flagged_count: number;
  revenue_by_month: PlatformRevenueMonthlyPoint[];
  bank_details: BankTransferDetails;
}

export interface PlatformRevenueResponse {
  metrics: PlatformRevenueMetrics;
  flagged_referrals: ReferralRecord[];
  reminders_logged_total: number;
}

// -----------------------------------------------------------------------------
// Stage 15A: Selling Flexibility (Multi-Unit, Price Lists, Preview, Offline v2)
// -----------------------------------------------------------------------------

export interface ProductUnitPayload {
  name: string;
  conversion_factor: string;
  barcode?: string | null;
  selling_price?: string | null;
  is_active?: boolean;
  sort_order?: number;
}

export type PriceListKind = 'RETAIL' | 'WHOLESALE' | 'CUSTOM';

export interface PriceList {
  id: number;
  public_id: string;
  name: string;
  kind: PriceListKind;
  kind_display?: string;
  is_default: boolean;
  is_active: boolean;
  item_count?: number;
  created_at: string;
  updated_at: string;
}

export interface CreatePriceListPayload {
  name: string;
  kind: PriceListKind;
  is_default?: boolean;
  is_active?: boolean;
}

export type UpdatePriceListPayload = Partial<CreatePriceListPayload>;

export interface PriceListItem {
  id: number;
  public_id: string;
  price_list: number;
  price_list_public_id?: string;
  price_list_name?: string;
  product: number;
  product_public_id?: string;
  product_name?: string;
  unit: number | null;
  unit_public_id?: string | null;
  unit_name?: string | null;
  min_qty: string;
  price: string;
  created_at?: string;
  updated_at?: string;
}

export interface CreatePriceListItemPayload {
  price_list: number;
  product: number;
  unit?: number | null;
  min_qty: string;
  price: string;
}

export type UpdatePriceListItemPayload = Partial<CreatePriceListItemPayload>;

export interface PricePreviewRequestPayload {
  customer?: number | null;
  price_list_id?: number | string | null;
  discount?: string;
  items: {
    product_id: number;
    unit_id?: number | string | null;
    quantity: string;
  }[];
}

export interface PricePreviewLineItem {
  product_id: number;
  product_public_id: string;
  product_name: string;
  unit_id: number | null;
  unit_public_id: string | null;
  unit_name: string;
  conversion_factor: string;
  qty_in_unit: string;
  base_qty: string;
  unit_price: string;
  line_total: string;
  price_source: string;
  price_list_id: number | null;
  price_list_name: string | null;
}

export interface BelowCostWarningLine {
  product_id: number;
  product_name: string;
  cost_price?: string;
  effective_base_sell?: string;
  message?: string;
}

export interface PricePreviewResponse {
  lines: PricePreviewLineItem[];
  subtotal: string;
  discount: string;
  tax_mode: TaxMode;
  tax_rate_pct: string;
  tax_label: string;
  tax_amount: string;
  total_amount: string;
  block_sale_below_cost_policy: BelowCostPolicy;
  below_cost_warning: boolean;
  blocked_below_cost: boolean;
  warnings: BelowCostWarningLine[];
}

export interface OfflineCatalogPriceListItem {
  product_id: number;
  unit_id: number | null;
  min_qty: string;
  price: string;
}

export interface OfflineCatalogPriceList {
  id: number;
  public_id: string;
  name: string;
  kind: PriceListKind;
  items: OfflineCatalogPriceListItem[];
}

export interface OfflineCatalogCustomerEntry {
  id: number;
  public_id: string;
  name: string;
  phone: string;
  price_list_id: number | null;
  total_credit_balance?: string;
  credit_limit?: string | null;
}

export interface OfflineCatalogResponse {
  shop_public_id: string;
  catalog_version: number;
  payload_version: number;
  multi_unit_enabled: boolean;
  price_lists_enabled: boolean;
  qr_payments_enabled: boolean;
  require_qr_reference: boolean;
  products: {
    id: number;
    public_id: string;
    name: string;
    barcode: string | null;
    sku: string;
    unit_of_measure: string;
    selling_price: string;
    stock_quantity: string;
    category: number | null;
    category_name: string | null;
    units: {
      id: number;
      public_id: string;
      name: string;
      conversion_factor: string;
      barcode: string | null;
      selling_price: string | null;
      effective_selling_price: string;
      sort_order: number;
    }[];
    unit_barcodes: string[];
  }[];
  default_price_list: OfflineCatalogPriceList | null;
  customer_price_lists: OfflineCatalogPriceList[];
  customers: OfflineCatalogCustomerEntry[];
}
