import Decimal from 'decimal.js';
import type {
  CartItem,
  Customer,
  InvoiceResponse,
  OfflineSyncBillPayload,
  PaymentMethod,
  Product,
  ShopProfile,
  TaxMode,
  UserRole,
} from '../types/erp';
import { formatMoneyFixed, formatQuantityFixed } from './money';

const DB_NAME = 'modulr_pos_offline_v1';
const DB_VERSION = 1;

const STORE_PRODUCTS = 'products';
const STORE_CUSTOMERS = 'customers';
const STORE_OFFLINE_BILLS = 'offline_bills';
const STORE_OFFLINE_META = 'offline_meta';

const META_SESSION_GRANT_KEY = 'session_grant';
const META_CATALOG_SHOP_KEY = 'catalog_shop_public_id';

export interface OfflineCatalogProduct {
  id: number;
  public_id: string;
  name: string;
  barcode: string | null;
  sku: string | null;
  selling_price: string;
  tax_rate: string;
  stock_quantity: string;
  unit_of_measure: string;
}

export interface OfflineCustomerCacheRecord {
  id: number;
  public_id: string;
  name: string;
  credit_limit: string | null;
  current_balance: string;
}

export interface OfflineSessionGrant {
  key: string;
  shop_public_id: string;
  shop_id: number;
  shop_name: string;
  shop_address: string;
  shop_phone: string;
  tax_mode: TaxMode;
  tax_rate_pct: string;
  tax_label: string;
  offline_mode_enabled: boolean;
  allow_offline_credit_sales: boolean;
  enable_credit_module: boolean;
  enable_pos_customer_phone: boolean;
  client_device_uuid: string;
  device_public_id: string;
  device_code: string;
  device_name: string;
  offline_grant_expires_at: string;
  operator_id: number;
  operator_public_id?: string;
  operator_username: string;
  operator_role: UserRole;
  can_apply_discount: boolean;
}

export interface TerminalChainRecord {
  key: string; // chain_<shop_public_id>
  client_device_uuid: string;
  device_code: string;
  last_sequence_number: number;
  last_bill_hash: string;
}

export interface StoredOfflineBillRecord {
  client_uuid: string;
  shop_public_id: string;
  sync_state: 'QUEUED' | 'SYNCED' | 'FLAGGED' | 'FAILED';
  payload: OfflineSyncBillPayload;
  prev_hash: string;
  customer_name: string | null;
  subtotal: string;
  tax_mode: TaxMode;
  tax_rate_pct: string;
  tax_label: string;
  tax_amount: string;
  credit_amount: string;
  items_display: {
    product_id: number;
    product_name: string;
    quantity: string;
    unit_price: string;
    line_total: string;
  }[];
  server_invoice_number?: string;
  sync_error?: string;
  sync_flags?: string[];
  created_at: string;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {
        const prodStore = db.createObjectStore(STORE_PRODUCTS, { keyPath: 'id' });
        prodStore.createIndex('barcode', 'barcode', { unique: false });
        prodStore.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
        const custStore = db.createObjectStore(STORE_CUSTOMERS, { keyPath: 'id' });
        custStore.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OFFLINE_BILLS)) {
        const billsStore = db.createObjectStore(STORE_OFFLINE_BILLS, {
          keyPath: 'client_uuid',
        });
        billsStore.createIndex('shop_public_id', 'shop_public_id', { unique: false });
        billsStore.createIndex('sync_state', 'sync_state', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OFFLINE_META)) {
        db.createObjectStore(STORE_OFFLINE_META, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbRequestPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txCompletePromise(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Graceful fallback when browser blocks storage persistence prompt
  }
  return false;
}

/**
 * Strips any sensitive fields (e.g. cost_price) and caches ONLY non-sensitive
 * POS catalog data for the currently active shop.
 */
export async function syncCatalogToIndexedDB(
  shopPublicId: string,
  shopTaxRatePct: string,
  products: Product[]
): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;

  const tx = db.transaction([STORE_PRODUCTS, STORE_OFFLINE_META], 'readwrite');
  const productStore = tx.objectStore(STORE_PRODUCTS);
  const metaStore = tx.objectStore(STORE_OFFLINE_META);

  const prevShopMeta = await idbRequestPromise(
    metaStore.get(META_CATALOG_SHOP_KEY) as IDBRequest<{ key: string; value?: string } | undefined>
  );

  // If switching shops cleanly, wipe all cached products first
  if (prevShopMeta?.value !== shopPublicId || products.length > 0) {
    productStore.clear();
  }
  metaStore.put({ key: META_CATALOG_SHOP_KEY, value: shopPublicId });

  for (const p of products) {
    const maybeExtended = p as Product & { sku?: string | null; unit_of_measure?: string };
    const minimal: OfflineCatalogProduct = {
      id: p.id,
      public_id: p.public_id,
      name: p.name,
      barcode: p.barcode ?? null,
      sku: typeof maybeExtended.sku === 'string' ? maybeExtended.sku : null,
      selling_price: formatMoneyFixed(p.selling_price),
      tax_rate: formatMoneyFixed(shopTaxRatePct),
      stock_quantity: formatQuantityFixed(p.stock_quantity),
      unit_of_measure: maybeExtended.unit_of_measure || 'unit',
    };
    productStore.put(minimal);
  }

  await txCompletePromise(tx);
  db.close();
}

export async function syncCustomersToIndexedDB(
  customers: Customer[],
  allowOfflineCreditSales: boolean
): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;

  const tx = db.transaction(STORE_CUSTOMERS, 'readwrite');
  const custStore = tx.objectStore(STORE_CUSTOMERS);
  custStore.clear();

  if (allowOfflineCreditSales) {
    for (const c of customers) {
      const minimal: OfflineCustomerCacheRecord = {
        id: c.id,
        public_id: c.public_id,
        name: c.name,
        credit_limit: c.credit_limit ?? null,
        current_balance: formatMoneyFixed(c.total_credit_balance),
      };
      custStore.put(minimal);
    }
  }

  await txCompletePromise(tx);
  db.close();
}

export async function getCachedProductByBarcode(barcode: string): Promise<Product | null> {
  const db = await openOfflineDb();
  if (!db) return null;

  const code = barcode.trim();
  const tx = db.transaction(STORE_PRODUCTS, 'readonly');
  const store = tx.objectStore(STORE_PRODUCTS);
  const index = store.index('barcode');
  const match = (await idbRequestPromise(index.get(code))) as OfflineCatalogProduct | undefined;
  await txCompletePromise(tx);
  db.close();

  if (!match) return null;
  return {
    id: match.id,
    public_id: match.public_id,
    category: null,
    category_name: null,
    name: match.name,
    barcode: match.barcode,
    selling_price: match.selling_price,
    stock_quantity: match.stock_quantity,
    reorder_level: '0.000',
    is_low_stock: false,
  };
}

export async function searchCachedProducts(query: string): Promise<Product[]> {
  const db = await openOfflineDb();
  if (!db) return [];

  const q = query.trim().toLowerCase();
  const tx = db.transaction(STORE_PRODUCTS, 'readonly');
  const all = (await idbRequestPromise(tx.objectStore(STORE_PRODUCTS).getAll())) as OfflineCatalogProduct[];
  await txCompletePromise(tx);
  db.close();

  return all
    .filter((item) => {
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false) ||
        (item.sku?.toLowerCase().includes(q) ?? false)
      );
    })
    .slice(0, 40)
    .map((item) => ({
      id: item.id,
      public_id: item.public_id,
      category: null,
      category_name: null,
      name: item.name,
      barcode: item.barcode,
      selling_price: item.selling_price,
      stock_quantity: item.stock_quantity,
      reorder_level: '0.000',
      is_low_stock: false,
    }));
}

export async function getCachedCustomers(): Promise<Customer[]> {
  const db = await openOfflineDb();
  if (!db) return [];

  const tx = db.transaction(STORE_CUSTOMERS, 'readonly');
  const all = (await idbRequestPromise(
    tx.objectStore(STORE_CUSTOMERS).getAll()
  )) as OfflineCustomerCacheRecord[];
  await txCompletePromise(tx);
  db.close();

  return all.map((c) => ({
    id: c.id,
    public_id: c.public_id,
    name: c.name,
    phone: '',
    total_credit_balance: c.current_balance,
    credit_limit: c.credit_limit,
  }));
}

export async function getOrCreateTerminalChain(
  shopPublicId: string
): Promise<TerminalChainRecord> {
  const chainKey = `chain_${shopPublicId}`;
  const db = await openOfflineDb();
  if (!db) {
    return {
      key: chainKey,
      client_device_uuid: crypto.randomUUID(),
      device_code: '',
      last_sequence_number: 0,
      last_bill_hash: '',
    };
  }

  const tx = db.transaction(STORE_OFFLINE_META, 'readwrite');
  const store = tx.objectStore(STORE_OFFLINE_META);
  const existing = (await idbRequestPromise(store.get(chainKey))) as
    | TerminalChainRecord
    | undefined;

  if (existing && existing.client_device_uuid) {
    await txCompletePromise(tx);
    db.close();
    return existing;
  }

  const created: TerminalChainRecord = {
    key: chainKey,
    client_device_uuid: crypto.randomUUID(),
    device_code: '',
    last_sequence_number: 0,
    last_bill_hash: '',
  };
  store.put(created);
  await txCompletePromise(tx);
  db.close();
  return created;
}

export async function saveTerminalBindingAndGrant(params: {
  shop: ShopProfile;
  userId: number;
  userPublicId?: string;
  username: string;
  role: UserRole;
  canApplyDiscount: boolean;
  clientDeviceUuid: string;
  devicePublicId: string;
  deviceCode: string;
  deviceName: string;
  offlineGrantExpiresAt: string;
  serverLastSequence: number;
  serverLastHash: string;
}): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;

  const chainKey = `chain_${params.shop.public_id}`;
  const tx = db.transaction(STORE_OFFLINE_META, 'readwrite');
  const store = tx.objectStore(STORE_OFFLINE_META);

  const existingChain = (await idbRequestPromise(store.get(chainKey))) as
    | TerminalChainRecord
    | undefined;

  // Keep highest monotonic counter & hash when local un-synced bills may be ahead
  const nextSeq = Math.max(
    existingChain?.last_sequence_number ?? 0,
    params.serverLastSequence
  );
  const nextHash =
    existingChain && existingChain.last_sequence_number > params.serverLastSequence
      ? existingChain.last_bill_hash
      : params.serverLastHash || existingChain?.last_bill_hash || '';

  const chainRecord: TerminalChainRecord = {
    key: chainKey,
    client_device_uuid: params.clientDeviceUuid,
    device_code: params.deviceCode,
    last_sequence_number: nextSeq,
    last_bill_hash: nextHash,
  };
  store.put(chainRecord);

  const grant: OfflineSessionGrant = {
    key: META_SESSION_GRANT_KEY,
    shop_public_id: params.shop.public_id,
    shop_id: params.shop.id,
    shop_name: params.shop.name,
    shop_address: params.shop.address,
    shop_phone: params.shop.phone,
    tax_mode: params.shop.tax_mode ?? 'NONE',
    tax_rate_pct: params.shop.tax_rate_pct ?? '0.00',
    tax_label: params.shop.tax_label ?? 'VAT',
    offline_mode_enabled: Boolean(params.shop.offline_mode_enabled),
    allow_offline_credit_sales: Boolean(params.shop.allow_offline_credit_sales),
    enable_credit_module: Boolean(params.shop.features.enable_credit_module),
    enable_pos_customer_phone: params.shop.enable_pos_customer_phone ?? true,
    client_device_uuid: params.clientDeviceUuid,
    device_public_id: params.devicePublicId,
    device_code: params.deviceCode,
    device_name: params.deviceName,
    offline_grant_expires_at: params.offlineGrantExpiresAt,
    operator_id: params.userId,
    operator_public_id: params.userPublicId,
    operator_username: params.username,
    operator_role: params.role,
    can_apply_discount: params.canApplyDiscount,
  };
  store.put(grant);

  await txCompletePromise(tx);
  db.close();
}

export async function getStoredOfflineSessionGrant(): Promise<OfflineSessionGrant | null> {
  const db = await openOfflineDb();
  if (!db) return null;

  const tx = db.transaction(STORE_OFFLINE_META, 'readonly');
  const grant = (await idbRequestPromise(
    tx.objectStore(STORE_OFFLINE_META).get(META_SESSION_GRANT_KEY)
  )) as OfflineSessionGrant | undefined;
  await txCompletePromise(tx);
  db.close();
  return grant ?? null;
}

export async function purgeOfflineCachesOnLogout(): Promise<void> {
  try {
    const db = await openOfflineDb();
    if (!db) return;
    const tx = db.transaction(
      [STORE_PRODUCTS, STORE_CUSTOMERS, STORE_OFFLINE_META],
      'readwrite'
    );
    tx.objectStore(STORE_PRODUCTS).clear();
    tx.objectStore(STORE_CUSTOMERS).clear();
    tx.objectStore(STORE_OFFLINE_META).delete(META_SESSION_GRANT_KEY);
    tx.objectStore(STORE_OFFLINE_META).delete(META_CATALOG_SHOP_KEY);
    await txCompletePromise(tx);
    db.close();
  } catch {
    // Ignore storage cleanup errors
  }
}

export function buildCanonicalOfflinePayloadString(params: {
  deviceUuid: string;
  deviceCode: string;
  sequenceNumber: number;
  clientUuid: string;
  clientCreatedAtIso: string;
  paymentMethod: PaymentMethod | 'CHEQUE';
  discount: string;
  amountPaid: string;
  clientTotal: string;
  customerId: number | null;
  items: { product_id: number; quantity: string; unit_price: string }[];
}): string {
  const sortedItems = [...params.items].sort((a, b) => a.product_id - b.product_id);
  const itemsPart = sortedItems
    .map(
      (item) =>
        `${item.product_id}:${formatQuantityFixed(item.quantity)}:${formatMoneyFixed(item.unit_price)}`
    )
    .join(',');
  const customerPart = params.customerId !== null ? String(params.customerId) : '';

  return [
    'v1',
    params.deviceUuid.toLowerCase(),
    params.deviceCode,
    String(params.sequenceNumber),
    params.clientUuid.toLowerCase(),
    params.clientCreatedAtIso,
    params.paymentMethod,
    formatMoneyFixed(params.discount),
    formatMoneyFixed(params.amountPaid),
    formatMoneyFixed(params.clientTotal),
    customerPart,
    itemsPart,
  ].join('|');
}

export async function computeSha256ChainHex(
  prevHash: string,
  canonicalPayload: string
): Promise<string> {
  const input = `${prevHash || ''}|${canonicalPayload}`;
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Web Crypto API is required for tamper-evident offline bills.');
  }
  const encoded = new TextEncoder().encode(input);
  const digestBuffer = await crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digestBuffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createAndQueueOfflineBill(params: {
  shopPublicId: string;
  deviceUuid: string;
  deviceCode: string;
  cashierId: number;
  cashierUsername: string;
  cart: CartItem[];
  paymentMethod: PaymentMethod;
  discount: string;
  amountPaid: string;
  subtotal: string;
  taxMode: TaxMode;
  taxRatePct: string;
  taxLabel: string;
  taxAmount: string;
  grandTotal: string;
  creditAmount: string;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string;
  shiftId: string | null;
  notes: string;
}): Promise<{ stored: StoredOfflineBillRecord; provisionalInvoice: InvoiceResponse }> {
  const db = await openOfflineDb();
  if (!db) {
    throw new Error('IndexedDB is unavailable in this browser.');
  }

  const chainKey = `chain_${params.shopPublicId}`;
  const clientUuid = crypto.randomUUID();
  const createdAtIso = new Date().toISOString();

  // Step 1: Read current chain pointer first before awaiting subtle.digest
  const readTx = db.transaction(STORE_OFFLINE_META, 'readonly');
  const existingChain = (await idbRequestPromise(
    readTx.objectStore(STORE_OFFLINE_META).get(chainKey)
  )) as TerminalChainRecord | undefined;
  await txCompletePromise(readTx);

  const prevHash = existingChain?.last_bill_hash ?? '';
  const nextSeq = (existingChain?.last_sequence_number ?? 0) + 1;
  const paddedSeq = String(nextSeq).padStart(6, '0');
  const offlineBillNumber = `${params.deviceCode}-${paddedSeq}`;

  const syncItems = params.cart.map((c) => ({
    product_id: c.product.id,
    quantity: formatQuantityFixed(c.quantity),
    unit_price: formatMoneyFixed(c.unitPrice),
  }));

  const canonical = buildCanonicalOfflinePayloadString({
    deviceUuid: params.deviceUuid,
    deviceCode: params.deviceCode,
    sequenceNumber: nextSeq,
    clientUuid,
    clientCreatedAtIso: createdAtIso,
    paymentMethod: params.paymentMethod,
    discount: params.discount,
    amountPaid: params.amountPaid,
    clientTotal: params.grandTotal,
    customerId: params.customerId,
    items: syncItems,
  });

  const payloadHash = await computeSha256ChainHex(prevHash, canonical);

  const syncPayload: OfflineSyncBillPayload = {
    client_uuid: clientUuid,
    device_uuid: params.deviceUuid,
    sequence_number: nextSeq,
    offline_bill_number: offlineBillNumber,
    payload_hash: payloadHash,
    client_created_at: createdAtIso,
    payment_method: params.paymentMethod,
    discount: formatMoneyFixed(params.discount),
    amount_paid: formatMoneyFixed(params.amountPaid),
    client_reported_total: formatMoneyFixed(params.grandTotal),
    customer_id: params.customerId,
    customer_phone: params.customerPhone || '',
    shift_id: params.shiftId,
    notes: params.notes,
    items: syncItems,
  };

  const stored: StoredOfflineBillRecord = {
    client_uuid: clientUuid,
    shop_public_id: params.shopPublicId,
    sync_state: 'QUEUED',
    payload: syncPayload,
    prev_hash: prevHash,
    customer_name: params.customerName,
    subtotal: formatMoneyFixed(params.subtotal),
    tax_mode: params.taxMode,
    tax_rate_pct: formatMoneyFixed(params.taxRatePct),
    tax_label: params.taxLabel,
    tax_amount: formatMoneyFixed(params.taxAmount),
    credit_amount: formatMoneyFixed(params.creditAmount),
    items_display: params.cart.map((c) => ({
      product_id: c.product.id,
      product_name: c.product.name,
      quantity: formatQuantityFixed(c.quantity),
      unit_price: formatMoneyFixed(c.unitPrice),
      line_total: formatMoneyFixed(c.lineTotal),
    })),
    created_at: createdAtIso,
  };

  // Step 2: Persist bill, update chain state, and decrement local cached product quantities
  const writeTx = db.transaction(
    [STORE_OFFLINE_BILLS, STORE_OFFLINE_META, STORE_PRODUCTS],
    'readwrite'
  );
  writeTx.objectStore(STORE_OFFLINE_BILLS).put(stored);
  writeTx.objectStore(STORE_OFFLINE_META).put({
    key: chainKey,
    client_device_uuid: params.deviceUuid,
    device_code: params.deviceCode,
    last_sequence_number: nextSeq,
    last_bill_hash: payloadHash,
  } satisfies TerminalChainRecord);

  const prodStore = writeTx.objectStore(STORE_PRODUCTS);
  for (const item of params.cart) {
    const cached = (await idbRequestPromise(prodStore.get(item.product.id))) as
      | OfflineCatalogProduct
      | undefined;
    if (cached) {
      const nextStock = new Decimal(cached.stock_quantity)
        .minus(new Decimal(item.quantity))
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toFixed(3);
      prodStore.put({ ...cached, stock_quantity: nextStock });
    }
  }

  await txCompletePromise(writeTx);
  db.close();

  const provisionalInvoice: InvoiceResponse = {
    id: -nextSeq,
    public_id: clientUuid,
    invoice_number: offlineBillNumber,
    status: 'COMPLETED',
    status_display: 'Completed (Queued Offline)',
    customer: params.customerId,
    customer_name: params.customerName || 'Walk-in Customer',
    customer_phone: params.customerPhone,
    cashier: params.cashierId,
    cashier_name: params.cashierUsername,
    subtotal: stored.subtotal,
    discount: formatMoneyFixed(params.discount),
    tax_mode: params.taxMode,
    tax_rate_pct: formatMoneyFixed(params.taxRatePct),
    tax_label: params.taxLabel,
    tax_amount: stored.tax_amount,
    total_amount: formatMoneyFixed(params.grandTotal),
    payment_method: params.paymentMethod,
    amount_paid: formatMoneyFixed(params.amountPaid),
    credit_amount: stored.credit_amount,
    notes: params.notes,
    is_offline_synced: false,
    is_provisional_offline: true,
    offline_device_code: params.deviceCode,
    offline_sequence_no: nextSeq,
    offline_bill_number: offlineBillNumber,
    client_created_at: createdAtIso,
    items: stored.items_display.map((line, index) => ({
      id: index + 1,
      product: line.product_id,
      product_name: line.product_name,
      quantity: line.quantity,
      unit_price: line.unit_price,
      line_total: line.line_total,
    })),
    whatsapp_share_url: '',
    created_at: createdAtIso,
  };

  return { stored, provisionalInvoice };
}

export async function getPendingOfflineBills(
  shopPublicId: string
): Promise<StoredOfflineBillRecord[]> {
  const db = await openOfflineDb();
  if (!db) return [];

  const tx = db.transaction(STORE_OFFLINE_BILLS, 'readonly');
  const idx = tx.objectStore(STORE_OFFLINE_BILLS).index('shop_public_id');
  const rows = (await idbRequestPromise(idx.getAll(shopPublicId))) as StoredOfflineBillRecord[];
  await txCompletePromise(tx);
  db.close();

  return rows
    .filter((r) => r.sync_state === 'QUEUED' || r.sync_state === 'FAILED')
    .sort((a, b) => a.payload.sequence_number - b.payload.sequence_number);
}

export async function markOfflineBillsSyncResult(
  updates: {
    client_uuid: string;
    sync_state: StoredOfflineBillRecord['sync_state'];
    server_invoice_number?: string;
    sync_flags?: string[];
    sync_error?: string;
  }[]
): Promise<void> {
  if (updates.length === 0) return;
  const db = await openOfflineDb();
  if (!db) return;

  const tx = db.transaction(STORE_OFFLINE_BILLS, 'readwrite');
  const store = tx.objectStore(STORE_OFFLINE_BILLS);

  for (const upd of updates) {
    const existing = (await idbRequestPromise(store.get(upd.client_uuid))) as
      | StoredOfflineBillRecord
      | undefined;
    if (!existing) continue;

    if (upd.sync_state === 'SYNCED') {
      // Remove cleanly synced bills once finalized by the server
      store.delete(upd.client_uuid);
    } else {
      store.put({
        ...existing,
        sync_state: upd.sync_state,
        server_invoice_number: upd.server_invoice_number ?? existing.server_invoice_number,
        sync_flags: upd.sync_flags ?? existing.sync_flags,
        sync_error: upd.sync_error,
      });
    }
  }

  await txCompletePromise(tx);
  db.close();
}
