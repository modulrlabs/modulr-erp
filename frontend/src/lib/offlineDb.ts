import Decimal from 'decimal.js';
import type {
  CartItem,
  Customer,
  InvoiceResponse,
  OfflineCatalogPriceList,
  OfflineCatalogResponse,
  OfflineSyncBillPayload,
  PaymentMethod,
  Product,
  ProductUnit,
  QrProvider,
  ShopProfile,
  SplitPaymentsInput,
  TaxMode,
  UIMode,
  UserRole,
} from '../types/erp';
import { formatMoneyFixed, formatQuantityFixed } from './money';

const DB_NAME = 'modulr_pos_offline_v1';
const DB_VERSION = 2;

const STORE_PRODUCTS = 'products';
const STORE_CUSTOMERS = 'customers';
const STORE_OFFLINE_BILLS = 'offline_bills';
const STORE_OFFLINE_META = 'offline_meta';

const META_SESSION_GRANT_KEY = 'session_grant';
const META_CATALOG_SHOP_KEY = 'catalog_shop_public_id';
const META_PRICE_LISTS_KEY = 'cached_price_lists';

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
  units?: ProductUnit[];
  unit_barcodes?: string[];
}

export interface OfflineCustomerCacheRecord {
  id: number;
  public_id: string;
  name: string;
  phone?: string;
  price_list_id?: number | null;
  credit_limit: string | null;
  current_balance: string;
}

export interface OfflineCachedPriceLists {
  key: string;
  shop_public_id: string;
  price_lists_enabled: boolean;
  default_price_list: OfflineCatalogPriceList | null;
  customer_price_lists: OfflineCatalogPriceList[];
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
  multi_unit_enabled?: boolean;
  price_lists_enabled?: boolean;
  qr_payments_enabled?: boolean;
  require_qr_reference?: boolean;
  ui_mode?: UIMode;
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
    unit_id?: number | null;
    unit_name_snapshot?: string;
    unit_factor_snapshot?: string;
    qty_in_unit?: string;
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
        prodStore.createIndex('unit_barcodes', 'unit_barcodes', { unique: false, multiEntry: true });
        prodStore.createIndex('name', 'name', { unique: false });
      } else if (request.transaction) {
        const prodStore = request.transaction.objectStore(STORE_PRODUCTS);
        if (!prodStore.indexNames.contains('unit_barcodes')) {
          prodStore.createIndex('unit_barcodes', 'unit_barcodes', {
            unique: false,
            multiEntry: true,
          });
        }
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

function hydrateOfflineProduct(item: OfflineCatalogProduct): Product {
  return {
    id: item.id,
    public_id: item.public_id,
    category: null,
    category_name: null,
    name: item.name,
    barcode: item.barcode,
    sku: item.sku ?? '',
    unit_of_measure: item.unit_of_measure || 'pcs',
    selling_price: item.selling_price,
    stock_quantity: item.stock_quantity,
    reorder_level: '0.000',
    is_low_stock: false,
    units: item.units ?? [],
  };
}

/**
 * Persists minimal non-sensitive Stage 15A catalog (products, pack units, unit barcodes,
 * default & customer price lists ONLY when price_lists_enabled=True, NEVER cost_price).
 */
export async function syncOfflineCatalogFromResponse(
  catalog: OfflineCatalogResponse,
  shopTaxRatePct: string
): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;

  const tx = db.transaction(
    [STORE_PRODUCTS, STORE_CUSTOMERS, STORE_OFFLINE_META],
    'readwrite'
  );
  const prodStore = tx.objectStore(STORE_PRODUCTS);
  const custStore = tx.objectStore(STORE_CUSTOMERS);
  const metaStore = tx.objectStore(STORE_OFFLINE_META);

  prodStore.clear();
  custStore.clear();
  metaStore.put({ key: META_CATALOG_SHOP_KEY, value: catalog.shop_public_id });

  for (const p of catalog.products) {
    const hydratedUnits: ProductUnit[] = (p.units || []).map((u) => ({
      id: u.id,
      public_id: u.public_id,
      product: p.id,
      product_public_id: p.public_id,
      name: u.name,
      conversion_factor: u.conversion_factor,
      barcode: u.barcode,
      selling_price: u.selling_price,
      effective_selling_price: u.effective_selling_price,
      is_active: true,
      sort_order: u.sort_order,
    }));
    const minimal: OfflineCatalogProduct = {
      id: p.id,
      public_id: p.public_id,
      name: p.name,
      barcode: p.barcode ?? null,
      sku: p.sku || null,
      selling_price: formatMoneyFixed(p.selling_price),
      tax_rate: formatMoneyFixed(shopTaxRatePct),
      stock_quantity: formatQuantityFixed(p.stock_quantity),
      unit_of_measure: p.unit_of_measure || 'pcs',
      units: hydratedUnits,
      unit_barcodes: p.unit_barcodes ?? hydratedUnits.map((u) => u.barcode).filter(Boolean) as string[],
    };
    prodStore.put(minimal);
  }

  for (const c of catalog.customers || []) {
    const custRecord: OfflineCustomerCacheRecord = {
      id: c.id,
      public_id: c.public_id,
      name: c.name,
      phone: c.phone || '',
      price_list_id: catalog.price_lists_enabled ? (c.price_list_id ?? null) : null,
      credit_limit: c.credit_limit ?? null,
      current_balance: c.total_credit_balance ? formatMoneyFixed(c.total_credit_balance) : '0.00',
    };
    custStore.put(custRecord);
  }

  if (catalog.price_lists_enabled) {
    const cachedLists: OfflineCachedPriceLists = {
      key: META_PRICE_LISTS_KEY,
      shop_public_id: catalog.shop_public_id,
      price_lists_enabled: true,
      default_price_list: catalog.default_price_list ?? null,
      customer_price_lists: catalog.customer_price_lists ?? [],
    };
    metaStore.put(cachedLists);
  } else {
    metaStore.delete(META_PRICE_LISTS_KEY);
  }

  await txCompletePromise(tx);
  db.close();
}

export async function getCachedPriceLists(): Promise<OfflineCachedPriceLists | null> {
  const db = await openOfflineDb();
  if (!db) return null;

  const tx = db.transaction(STORE_OFFLINE_META, 'readonly');
  const data = (await idbRequestPromise(
    tx.objectStore(STORE_OFFLINE_META).get(META_PRICE_LISTS_KEY)
  )) as OfflineCachedPriceLists | undefined;
  await txCompletePromise(tx);
  db.close();
  return data ?? null;
}

/**
 * Mirrors server `resolve_line_price` precedence offline using cached non-sensitive price lists:
 * 1. Explicit list -> 2. Customer price list -> 3. Shop default list -> 4. ProductUnit -> 5. Base Product.
 */
export function resolveOfflineLinePrice(params: {
  product: Product;
  unit?: ProductUnit | null;
  qtyInUnit: string | Decimal;
  customerPriceListId?: number | null;
  explicitPriceListId?: number | null;
  cachedPriceLists?: OfflineCachedPriceLists | null;
}): {
  unitPrice: string;
  priceSource: string;
  priceListId: number | null;
  priceListName: string | null;
} {
  const { product, unit = null, qtyInUnit, customerPriceListId, explicitPriceListId, cachedPriceLists } = params;
  const qtyDec = new Decimal(qtyInUnit || '1').toDecimalPlaces(3, Decimal.ROUND_HALF_UP);

  if (cachedPriceLists && cachedPriceLists.price_lists_enabled) {
    const allLists: OfflineCatalogPriceList[] = [];
    if (cachedPriceLists.default_price_list) {
      allLists.push(cachedPriceLists.default_price_list);
    }
    for (const pl of cachedPriceLists.customer_price_lists || []) {
      if (!allLists.some((existing) => existing.id === pl.id)) {
        allLists.push(pl);
      }
    }

    const candidates: { source: string; list: OfflineCatalogPriceList }[] = [];
    const seen = new Set<number>();
    const pushList = (source: string, listId?: number | null) => {
      if (!listId || seen.has(listId)) return;
      const found = allLists.find((l) => l.id === listId);
      if (found) {
        seen.add(found.id);
        candidates.push({ source, list: found });
      }
    };

    pushList('EXPLICIT_PRICE_LIST', explicitPriceListId);
    pushList('CUSTOMER_PRICE_LIST', customerPriceListId);
    pushList('DEFAULT_PRICE_LIST', cachedPriceLists.default_price_list?.id);

    for (const cand of candidates) {
      const matchingRules = cand.list.items
        .filter((rule) => {
          if (rule.product_id !== product.id) return false;
          if (unit ? rule.unit_id !== unit.id : rule.unit_id !== null) return false;
          return new Decimal(rule.min_qty).lte(qtyDec);
        })
        .sort((a, b) => new Decimal(b.min_qty).comparedTo(new Decimal(a.min_qty)));

      if (matchingRules.length > 0) {
        return {
          unitPrice: formatMoneyFixed(matchingRules[0].price),
          priceSource: cand.source,
          priceListId: cand.list.id,
          priceListName: cand.list.name,
        };
      }
    }
  }

  if (unit) {
    return {
      unitPrice: formatMoneyFixed(unit.effective_selling_price),
      priceSource: 'PRODUCT_UNIT',
      priceListId: null,
      priceListName: null,
    };
  }

  return {
    unitPrice: formatMoneyFixed(product.selling_price),
    priceSource: 'PRODUCT_BASE',
    priceListId: null,
    priceListName: null,
  };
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
    const unitBarcodes = (p.units || [])
      .filter((u) => u.is_active !== false && u.barcode)
      .map((u) => u.barcode as string);
    const minimal: OfflineCatalogProduct = {
      id: p.id,
      public_id: p.public_id,
      name: p.name,
      barcode: p.barcode ?? null,
      sku: typeof p.sku === 'string' ? p.sku : null,
      selling_price: formatMoneyFixed(p.selling_price),
      tax_rate: formatMoneyFixed(shopTaxRatePct),
      stock_quantity: formatQuantityFixed(p.stock_quantity),
      unit_of_measure: p.unit_of_measure || 'pcs',
      units: p.units ?? [],
      unit_barcodes: unitBarcodes,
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

  for (const c of customers) {
    if (!allowOfflineCreditSales && !c.price_list) continue;
    const minimal: OfflineCustomerCacheRecord = {
      id: c.id,
      public_id: c.public_id,
      name: c.name,
      phone: c.phone || '',
      price_list_id: c.price_list ?? null,
      credit_limit: allowOfflineCreditSales ? (c.credit_limit ?? null) : null,
      current_balance: allowOfflineCreditSales
        ? formatMoneyFixed(c.total_credit_balance)
        : '0.00',
    };
    custStore.put(minimal);
  }

  await txCompletePromise(tx);
  db.close();
}

export async function lookupCachedBarcodeWithUnit(barcode: string): Promise<{
  product: Product;
  matchedUnit: ProductUnit | null;
} | null> {
  const db = await openOfflineDb();
  if (!db) return null;

  const code = barcode.trim();
  const tx = db.transaction(STORE_PRODUCTS, 'readonly');
  const store = tx.objectStore(STORE_PRODUCTS);
  const directMatch = (await idbRequestPromise(
    store.index('barcode').get(code)
  )) as OfflineCatalogProduct | undefined;

  if (directMatch) {
    await txCompletePromise(tx);
    db.close();
    return { product: hydrateOfflineProduct(directMatch), matchedUnit: null };
  }

  let unitProduct: OfflineCatalogProduct | undefined;
  if (store.indexNames.contains('unit_barcodes')) {
    unitProduct = (await idbRequestPromise(
      store.index('unit_barcodes').get(code)
    )) as OfflineCatalogProduct | undefined;
  }
  await txCompletePromise(tx);
  db.close();

  if (!unitProduct) return null;
  const hydrated = hydrateOfflineProduct(unitProduct);
  const matchedUnit =
    (hydrated.units || []).find((u) => (u.barcode || '').trim() === code) ?? null;
  return { product: hydrated, matchedUnit };
}

export async function getCachedProductByBarcode(barcode: string): Promise<Product | null> {
  const res = await lookupCachedBarcodeWithUnit(barcode);
  return res ? res.product : null;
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
      const unitMatch = (item.unit_barcodes || []).some((b) => b.toLowerCase().includes(q));
      return (
        item.name.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false) ||
        (item.sku?.toLowerCase().includes(q) ?? false) ||
        unitMatch
      );
    })
    .slice(0, 40)
    .map(hydrateOfflineProduct);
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
    phone: c.phone || '',
    price_list: c.price_list_id ?? null,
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
    multi_unit_enabled: Boolean(params.shop.multi_unit_enabled),
    price_lists_enabled: Boolean(params.shop.price_lists_enabled),
    qr_payments_enabled: params.shop.qr_payments_enabled ?? true,
    require_qr_reference: params.shop.require_qr_reference ?? true,
    ui_mode: params.shop.ui_mode ?? 'SIMPLE',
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
    tx.objectStore(STORE_OFFLINE_META).delete(META_PRICE_LISTS_KEY);
    await txCompletePromise(tx);
    db.close();
  } catch {
    // Ignore storage cleanup errors
  }
}

export function buildCanonicalOfflinePayloadString(params: {
  payloadVersion?: number;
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
  priceListId?: number | string | null;
  paymentReference?: string;
  qrProvider?: QrProvider | '';
  splitPayments?: SplitPaymentsInput | null;
  items: { product_id: number; unit_id?: number | null; quantity: string; unit_price: string }[];
}): string {
  const version = params.payloadVersion ?? 2;
  if (version >= 2) {
    const sortedItems = [...params.items].sort((a, b) => {
      if (a.product_id !== b.product_id) return a.product_id - b.product_id;
      const ua = a.unit_id != null ? String(a.unit_id) : '';
      const ub = b.unit_id != null ? String(b.unit_id) : '';
      return ua < ub ? -1 : ua > ub ? 1 : 0;
    });
    const itemsPart = sortedItems
      .map((item) => {
        const unitPart = item.unit_id != null ? String(item.unit_id).trim() : '';
        return `${item.product_id}:${unitPart}:${formatQuantityFixed(item.quantity)}:${formatMoneyFixed(item.unit_price)}`;
      })
      .join(',');
    const customerPart = params.customerId !== null ? String(params.customerId) : '';
    const priceListPart =
      params.priceListId !== undefined && params.priceListId !== null
        ? String(params.priceListId).trim()
        : '';
    const payRefPart = (params.paymentReference || '').trim();
    const qrProvPart = (params.qrProvider || '').trim().toUpperCase();
    const sp = params.splitPayments || {};
    const splitPart = [
      formatMoneyFixed(sp.cash || '0.00'),
      formatMoneyFixed(sp.card || '0.00'),
      formatMoneyFixed(sp.qr || '0.00'),
    ].join(':');

    return [
      'v2',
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
      priceListPart,
      payRefPart,
      qrProvPart,
      splitPart,
      itemsPart,
    ].join('|');
  }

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
  paymentReference?: string;
  qrProvider?: QrProvider | '';
  confirmedByCashier?: boolean;
  priceListId?: number | null;
  priceListName?: string | null;
  splitPayments?: SplitPaymentsInput | null;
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
    unit_id: c.unit?.id ?? null,
    quantity: formatQuantityFixed(c.quantity),
    unit_price: formatMoneyFixed(c.unitPrice),
  }));

  const cleanedPayRef = (params.paymentReference || '').trim();
  const cleanedQrProv = (params.qrProvider || '').trim().toUpperCase() as QrProvider | '';

  const canonical = buildCanonicalOfflinePayloadString({
    payloadVersion: 2,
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
    priceListId: params.priceListId ?? null,
    paymentReference: cleanedPayRef,
    qrProvider: cleanedQrProv,
    splitPayments: params.splitPayments ?? null,
    items: syncItems,
  });

  const payloadHash = await computeSha256ChainHex(prevHash, canonical);

  const syncPayload: OfflineSyncBillPayload = {
    payload_version: 2,
    client_uuid: clientUuid,
    device_uuid: params.deviceUuid,
    sequence_number: nextSeq,
    offline_bill_number: offlineBillNumber,
    payload_hash: payloadHash,
    client_created_at: createdAtIso,
    payment_method: params.paymentMethod,
    payment_reference: cleanedPayRef,
    qr_provider: cleanedQrProv,
    confirmed_by_cashier: params.confirmedByCashier ?? true,
    price_list_id: params.priceListId ?? null,
    split_payments: params.splitPayments ?? null,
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
    items_display: params.cart.map((c) => {
      const factor = c.unit ? new Decimal(c.unit.conversion_factor) : new Decimal('1');
      const qtyInUnit = formatQuantityFixed(c.quantity);
      const baseQty = new Decimal(qtyInUnit).times(factor).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
      return {
        product_id: c.product.id,
        product_name: c.product.name,
        unit_id: c.unit?.id ?? null,
        unit_name_snapshot: c.unit ? c.unit.name : (c.product.unit_of_measure || 'pcs'),
        unit_factor_snapshot: factor.toFixed(3),
        qty_in_unit: qtyInUnit,
        quantity: baseQty,
        unit_price: formatMoneyFixed(c.unitPrice),
        line_total: formatMoneyFixed(c.lineTotal),
      };
    }),
    created_at: createdAtIso,
  };

  // Step 2: Persist bill, update chain state, and decrement local cached base stock quantities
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
      const factor = item.unit ? new Decimal(item.unit.conversion_factor) : new Decimal('1');
      const baseQty = new Decimal(item.quantity).times(factor);
      const nextStock = new Decimal(cached.stock_quantity)
        .minus(baseQty)
        .toDecimalPlaces(3, Decimal.ROUND_HALF_UP)
        .toFixed(3);
      prodStore.put({ ...cached, stock_quantity: nextStock });
    }
  }

  await txCompletePromise(writeTx);
  db.close();

  const totalDec = new Decimal(params.grandTotal);
  const paidDec = new Decimal(params.amountPaid);
  const netPaid = paidDec.gt(totalDec) ? totalDec : paidDec;
  const sp = params.splitPayments || {};
  let cashPaidStr = '0.00';
  let cardPaidStr = '0.00';
  let qrPaidStr = '0.00';
  if (params.paymentMethod === 'CASH') {
    cashPaidStr = netPaid.toFixed(2);
  } else if (params.paymentMethod === 'CARD') {
    cardPaidStr = netPaid.toFixed(2);
  } else if (params.paymentMethod === 'QR') {
    qrPaidStr = netPaid.toFixed(2);
  } else if (params.paymentMethod === 'MIXED') {
    const rawCash = new Decimal(sp.cash || '0');
    const change = paidDec.gt(netPaid) ? paidDec.minus(netPaid) : new Decimal(0);
    const cashVal = Decimal.max(0, rawCash.minus(change));
    const cardVal = Decimal.min(new Decimal(sp.card || '0'), Decimal.max(0, netPaid.minus(cashVal)));
    const qrVal = Decimal.min(
      new Decimal(sp.qr || '0'),
      Decimal.max(0, netPaid.minus(cashVal).minus(cardVal))
    );
    cashPaidStr = cashVal.toFixed(2);
    cardPaidStr = cardVal.toFixed(2);
    qrPaidStr = qrVal.toFixed(2);
  } else {
    cashPaidStr = netPaid.toFixed(2);
  }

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
    cash_paid_amount: cashPaidStr,
    card_paid_amount: cardPaidStr,
    qr_paid_amount: qrPaidStr,
    payment_reference: cleanedPayRef,
    qr_provider: cleanedQrProv,
    confirmed_by_cashier: Boolean(params.confirmedByCashier ?? true),
    credit_amount: stored.credit_amount,
    price_list_used: params.priceListId ?? null,
    price_list_used_name: params.priceListName ?? null,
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
      unit: line.unit_id ?? null,
      unit_name_snapshot: line.unit_name_snapshot,
      unit_factor_snapshot: line.unit_factor_snapshot,
      qty_in_unit: line.qty_in_unit,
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
