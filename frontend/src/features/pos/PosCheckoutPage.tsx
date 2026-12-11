import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  Barcode,
  CheckCircle,
  Clock,
  CreditCard,
  DollarSign,
  Layers,
  Lock,
  Minus,
  Package,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShoppingCart,
  Tags,
  Trash2,
  UploadCloud,
  UserCheck,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { getProductByBarcode, getProducts } from '../../api/inventory';
import { getOfflineCatalog, registerPosDevice, syncOfflineBills } from '../../api/offline';
import { createInvoice, getAllCustomers, previewCartPrices } from '../../api/sales';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { EmptyState } from '../../components/EmptyState';
import { PrintReceiptModal } from '../../components/ThermalReceipt';
import { extractFriendlyApiError } from '../../lib/errors';
import {
  createAndQueueOfflineBill,
  getCachedCustomers,
  getCachedPriceLists,
  getOrCreateTerminalChain,
  getPendingOfflineBills,
  getStoredOfflineSessionGrant,
  lookupCachedBarcodeWithUnit,
  markOfflineBillsSyncResult,
  requestPersistentStorage,
  resolveOfflineLinePrice,
  saveTerminalBindingAndGrant,
  searchCachedProducts,
  syncCustomersToIndexedDB,
  syncOfflineCatalogFromResponse,
  type OfflineCachedPriceLists,
} from '../../lib/offlineDb';
import { getStoredReceiptWidth, type ReceiptWidth } from '../../lib/receipt';
import { formatSriLankanWhatsAppPhone } from '../../lib/whatsapp';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { useOnline } from '../../hooks/useOnline';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  multiplyMoney,
  parseMoney,
  parseQuantity,
  subtractMoney,
  sumMoney,
} from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type {
  CartItem,
  CheckoutPayload,
  Customer,
  InvoiceResponse,
  PaymentMethod,
  PriceList,
  PricePreviewResponse,
  Product,
  ProductUnit,
  QrProvider,
  RegisterShift,
  SplitPaymentsInput,
} from '../../types/erp';
import { getCustomers as fetchCustomersPage } from '../customers/customers.api';
import { getPriceLists } from '../sales/priceLists.api';
import { ManagerApprovalModal } from './ManagerApprovalModal';
import { CloseShiftModal, OpenShiftModal } from './ShiftModals';
import { getActiveShift } from './shifts.api';

function getCartLineKey(productId: number, unitId?: number | null): string {
  return `${productId}:${unitId ?? 'base'}`;
}

const QR_PROVIDER_OPTIONS: { value: QrProvider; label: string }[] = [
  { value: 'LANKAQR', label: 'LankaQR' },
  { value: 'BANK_APP', label: 'Bank App' },
  { value: 'WALLET', label: 'Wallet' },
  { value: 'OTHER', label: 'Other' },
];

const POS_MUTE_STORAGE_KEY = 'modulr_pos_sound_muted';
const POS_AUTO_PRINT_STORAGE_KEY = 'modulr_pos_auto_print';

function getStoredMuted(): boolean {
  try {
    return localStorage.getItem(POS_MUTE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function getStoredAutoPrint(): boolean {
  try {
    return localStorage.getItem(POS_AUTO_PRINT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let sharedAudioCtx: AudioContext | null = null;

function playScanBeep(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1174.66, sharedAudioCtx.currentTime); // Crisp POS tone (D6)
    gain.gain.setValueAtTime(0.08, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.085);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.09);
  } catch {
    // Ignore Web Audio API restrictions / unsupported environments
  }
}

function extractCheckoutErrorMessage(err: unknown): string {
  return extractFriendlyApiError(err, 'Checkout failed. Unable to process transaction.');
}

const ProductTour = React.lazy(() => import('../../components/ProductTour'));

export const PosCheckoutPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { shop, user, accessToken, permissions } = useAuthStore();
  const isOnline = useOnline();
  const queryClient = useQueryClient();
  const [tourReplayCount, setTourReplayCount] = useState<number>(0);

  useEffect(() => {
    const handler = (evt: Event) => {
      const custom = evt as CustomEvent<{ tourKey?: string }>;
      if (custom.detail?.tourKey === 'pos') {
        setTourReplayCount((c) => c + 1);
      }
    };
    window.addEventListener('modulr:replay-tour', handler);
    return () => window.removeEventListener('modulr:replay-tour', handler);
  }, []);

  const catalogCountQuery = useQuery({
    queryKey: ['products', 'pos-count'],
    queryFn: () => getProducts({ page: 1 }),
    enabled: isOnline && Boolean(accessToken),
    staleTime: 60_000,
  });
  const hasZeroProducts =
    isOnline &&
    !catalogCountQuery.isLoading &&
    catalogCountQuery.data !== undefined &&
    catalogCountQuery.data.count === 0;

  const shopPublicId = shop?.public_id;
  const offlineModeEnabled = Boolean(shop?.offline_mode_enabled);
  const allowOfflineCredit = Boolean(shop?.allow_offline_credit_sales);
  const multiUnitEnabled = Boolean(shop?.multi_unit_enabled);
  const priceListsEnabled = Boolean(shop?.price_lists_enabled);
  const qrPaymentsEnabled = shop?.qr_payments_enabled ?? true;
  const requireQrReference = shop?.require_qr_reference ?? true;
  const canManagePriceLists = permissions.includes('sales.manage_price_lists');
  const isManagerOrOwner = user?.role === 'OWNER' || user?.role === 'MANAGER';

  // ---------------------------------------------------------------------------
  // Offline Terminal Binding & Queue State (Stage 11)
  // ---------------------------------------------------------------------------
  const [terminalDeviceUuid, setTerminalDeviceUuid] = useState<string | null>(null);
  const [terminalDeviceCode, setTerminalDeviceCode] = useState<string | null>(null);
  const [offlineGrantExpiresAt, setOfflineGrantExpiresAt] = useState<string | null>(null);
  const [deviceRevokedError, setDeviceRevokedError] = useState<string | null>(null);
  const activeDeviceRevokedError = offlineModeEnabled ? deviceRevokedError : null;
  const [pendingOfflineCount, setPendingOfflineCount] = useState<number>(0);
  const [isSyncingOffline, setIsSyncingOffline] = useState<boolean>(false);
  const [offlineSyncBanner, setOfflineSyncBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const syncLockRef = useRef<boolean>(false);

  // ---------------------------------------------------------------------------
  // Register Shift State
  // ---------------------------------------------------------------------------
  const [isOpenShiftModalOpen, setIsOpenShiftModalOpen] = useState(false);
  const [closingShift, setClosingShift] = useState<RegisterShift | null>(null);

  const {
    data: activeShift,
    isLoading: isLoadingShift,
  } = useQuery({
    queryKey: ['shifts', 'active'],
    queryFn: () => getActiveShift(),
    enabled: isOnline && Boolean(accessToken),
  });

  const requirePosShift = Boolean(shop?.require_pos_shift);
  const isShiftBlocked = isOnline && requirePosShift && !activeShift;

  // ---------------------------------------------------------------------------
  // Cart, Pricing & Payment Tender State (Stage 15A)
  // ---------------------------------------------------------------------------
  const [cart, setCart] = useState<CartItem[]>([]);
  const [discount, setDiscount] = useState<string>('0.00');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [amountPaid, setAmountPaid] = useState<string>('');
  const [splitCash, setSplitCash] = useState<string>('');
  const [splitCard, setSplitCard] = useState<string>('');
  const [splitQr, setSplitQr] = useState<string>('');
  const [qrProvider, setQrProvider] = useState<QrProvider>('LANKAQR');
  const [paymentReference, setPaymentReference] = useState<string>('');
  const [confirmedByCashier, setConfirmedByCashier] = useState<boolean>(true);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [selectedCustomerObj, setSelectedCustomerObj] = useState<Customer | null>(null);
  const [selectedPriceListId, setSelectedPriceListId] = useState<number | null>(null);
  const [selectedPriceListObj, setSelectedPriceListObj] = useState<PriceList | null>(null);
  const [cachedPriceLists, setCachedPriceLists] = useState<OfflineCachedPriceLists | null>(null);
  const [previewState, setPreviewState] = useState<{
    signature: string;
    data: PricePreviewResponse;
  } | null>(null);
  const [isApprovalModalOpen, setIsApprovalModalOpen] = useState<boolean>(false);
  const [approvalReasonText, setApprovalReasonText] = useState<string>('');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  // ---------------------------------------------------------------------------
  // Barcode & Product Search State
  // ---------------------------------------------------------------------------
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [scanErrorToast, setScanErrorToast] = useState<string | null>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [isMuted, setIsMuted] = useState<boolean>(getStoredMuted);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<Product[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);

  // ---------------------------------------------------------------------------
  // Customers List (for Credit / Mixed)
  // ---------------------------------------------------------------------------
  const [customers, setCustomers] = useState<Customer[]>([]);

  // ---------------------------------------------------------------------------
  // Checkout & Receipt State
  // ---------------------------------------------------------------------------
  const [isCheckingOut, setIsCheckingOut] = useState<boolean>(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [createdInvoice, setCreatedInvoice] = useState<InvoiceResponse | null>(null);
  const [receiptWidth, setReceiptWidth] = useState<ReceiptWidth>(getStoredReceiptWidth);
  const [autoPrintEnabled, setAutoPrintEnabled] = useState<boolean>(getStoredAutoPrint);

  const triggerScanError = useCallback((message: string) => {
    setBarcodeError(message);
    setScanErrorToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setScanErrorToast(null);
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Auto-focus barcode scanner input on mount
  useEffect(() => {
    barcodeRef.current?.focus();
  }, []);

  // Preload/read customers ONLY for offline mode cache (online search uses AsyncSearchableSelect)
  useEffect(() => {
    if (!offlineModeEnabled) return;
    if (!shop?.features.enable_credit_module && !priceListsEnabled) return;
    if (isOnline && accessToken) {
      getAllCustomers()
        .then((allCustomers) => {
          setCustomers(allCustomers);
          void syncCustomersToIndexedDB(allCustomers, allowOfflineCredit);
        })
        .catch(() => {});
    } else if (allowOfflineCredit || priceListsEnabled) {
      void getCachedCustomers().then(setCustomers).catch(() => {});
    }
  }, [
    shop?.features.enable_credit_module,
    isOnline,
    accessToken,
    offlineModeEnabled,
    allowOfflineCredit,
    priceListsEnabled,
  ]);

  const refreshPendingOfflineCount = useCallback(async () => {
    if (!shopPublicId) return;
    try {
      const rows = await getPendingOfflineBills(shopPublicId);
      setPendingOfflineCount(rows.length);
    } catch {
      // Ignore IndexedDB count read failures
    }
  }, [shopPublicId]);

  // Register POS terminal & preload minimal non-sensitive catalog for Offline Mode
  useEffect(() => {
    if (!shop || !shopPublicId) return;
    let cancelled = false;

    void getPendingOfflineBills(shopPublicId)
      .then((rows) => {
        if (!cancelled) {
          setPendingOfflineCount(rows.length);
        }
      })
      .catch(() => {});

    if (!offlineModeEnabled) {
      return () => {
        cancelled = true;
      };
    }

    const initOfflineTerminalAndCatalog = async () => {
      void requestPersistentStorage();
      const chain = await getOrCreateTerminalChain(shopPublicId);
      if (cancelled) return;
      setTerminalDeviceUuid(chain.client_device_uuid);
      if (chain.device_code) {
        setTerminalDeviceCode(chain.device_code);
      }

      const storedGrant = await getStoredOfflineSessionGrant();
      if (cancelled) return;
      if (storedGrant && storedGrant.shop_public_id === shop.public_id) {
        setOfflineGrantExpiresAt(storedGrant.offline_grant_expires_at);
        if (!chain.device_code && storedGrant.device_code) {
          setTerminalDeviceCode(storedGrant.device_code);
        }
      }

      const storedLists = await getCachedPriceLists();
      if (!cancelled) {
        setCachedPriceLists(storedLists);
      }

      if (!isOnline || !accessToken || !user) {
        return;
      }

      try {
        const reg = await registerPosDevice(chain.client_device_uuid, 'POS Terminal');
        if (cancelled) return;
        setDeviceRevokedError(null);
        setTerminalDeviceCode(reg.device_code);
        setOfflineGrantExpiresAt(reg.offline_grant_expires_at);

        await saveTerminalBindingAndGrant({
          shop,
          userId: user.id,
          userPublicId: user.public_id,
          username: user.username,
          role: user.role,
          canApplyDiscount: permissions.includes('sales.apply_discount'),
          clientDeviceUuid: chain.client_device_uuid,
          devicePublicId: reg.public_id,
          deviceCode: reg.device_code,
          deviceName: reg.device_name,
          offlineGrantExpiresAt:
            reg.offline_grant_expires_at ||
            new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
          serverLastSequence: reg.last_sequence_number,
          serverLastHash: reg.last_bill_hash,
        });
      } catch (err: unknown) {
        if (cancelled) return;
        if (axios.isAxiosError(err) && err.response?.status === 403) {
          const code = (err.response.data as { code?: string } | undefined)?.code;
          if (code === 'DEVICE_REVOKED') {
            setDeviceRevokedError(
              'This POS terminal has been revoked by an Owner or Manager. Offline mode is blocked.'
            );
            setTerminalDeviceCode(null);
            return;
          }
        }
      }

      // Preload minimal Stage 15A offline catalog (products, pack units, unit barcodes,
      // default & customer price lists if enabled; NEVER cost_price)
      try {
        const catalog = await getOfflineCatalog();
        if (cancelled) return;
        await syncOfflineCatalogFromResponse(catalog, shop.tax_rate_pct ?? '0.00');
        const refreshedLists = await getCachedPriceLists();
        if (!cancelled) {
          setCachedPriceLists(refreshedLists);
        }
      } catch {
        // Silent fallback: existing IndexedDB catalog remains intact
      }
    };

    void initOfflineTerminalAndCatalog();
    return () => {
      cancelled = true;
    };
  }, [
    shop,
    shopPublicId,
    user,
    accessToken,
    permissions,
    isOnline,
    offlineModeEnabled,
  ]);

  // Debounced product search (Online API -> IndexedDB offline fallback)
  useEffect(() => {
    if (!searchQuery.trim()) {
      return;
    }

    const timer = setTimeout(async () => {
      const q = searchQuery.trim();
      if (!isOnline) {
        if (offlineModeEnabled) {
          try {
            setIsSearching(true);
            const cached = await searchCachedProducts(q);
            setSearchResults(cached);
          } catch {
            setSearchResults([]);
          } finally {
            setIsSearching(false);
          }
        } else {
          setSearchResults([]);
        }
        return;
      }

      try {
        setIsSearching(true);
        const data = await getProducts({
          search: q,
          include_units: multiUnitEnabled || undefined,
        });
        setSearchResults(data.results);
      } catch (err: unknown) {
        if (offlineModeEnabled && axios.isAxiosError(err) && !err.response) {
          const cached = await searchCachedProducts(q);
          setSearchResults(cached);
        } else {
          setSearchResults([]);
        }
      } finally {
        setIsSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [searchQuery, isOnline, offlineModeEnabled, multiUnitEnabled]);

  const selectedCustomer = useMemo(() => {
    if (!selectedCustomerId) return null;
    if (selectedCustomerObj && selectedCustomerObj.id === selectedCustomerId) {
      return selectedCustomerObj;
    }
    return customers.find((c) => c.id === selectedCustomerId) ?? null;
  }, [selectedCustomerId, selectedCustomerObj, customers]);

  // ---------------------------------------------------------------------------
  // Cart Actions (Unit & Price-List Aware)
  // ---------------------------------------------------------------------------
  const addProductToCart = useCallback(
    (product: Product, quantityToAdd: string = '1.000', unit: ProductUnit | null = null) => {
      const targetKey = getCartLineKey(product.id, unit?.id ?? null);
      const customerPlId = selectedCustomer?.price_list ?? null;
      const explicitPlId = canManagePriceLists ? selectedPriceListId : null;

      setCart((prev) => {
        const existingIdx = prev.findIndex(
          (item) => getCartLineKey(item.product.id, item.unit?.id ?? null) === targetKey
        );

        if (existingIdx >= 0) {
          const existing = prev[existingIdx];
          const newQtyDec = parseQuantity(existing.quantity).plus(parseQuantity(quantityToAdd));
          const newQty = formatQuantityFixed(newQtyDec);
          const resolved = resolveOfflineLinePrice({
            product,
            unit,
            qtyInUnit: newQty,
            customerPriceListId: customerPlId,
            explicitPriceListId: explicitPlId,
            cachedPriceLists,
          });
          const newTotal = multiplyMoney(newQty, resolved.unitPrice).toFixed(2);
          const updated = [...prev];
          updated[existingIdx] = {
            ...existing,
            product,
            unit,
            quantity: newQty,
            unitPrice: resolved.unitPrice,
            lineTotal: newTotal,
            priceSource: resolved.priceSource,
            priceListName: resolved.priceListName,
          };
          return updated;
        }

        const qtyFixed = formatQuantityFixed(quantityToAdd || '1');
        const resolved = resolveOfflineLinePrice({
          product,
          unit,
          qtyInUnit: qtyFixed,
          customerPriceListId: customerPlId,
          explicitPriceListId: explicitPlId,
          cachedPriceLists,
        });
        return [
          ...prev,
          {
            product,
            unit,
            quantity: qtyFixed,
            unitPrice: resolved.unitPrice,
            lineTotal: multiplyMoney(qtyFixed, resolved.unitPrice).toFixed(2),
            priceSource: resolved.priceSource,
            priceListName: resolved.priceListName,
          },
        ];
      });

      setBarcodeError(null);
      setScanErrorToast(null);
    },
    [selectedCustomer, canManagePriceLists, selectedPriceListId, cachedPriceLists]
  );

  const updateQuantity = (productId: number, unitId: number | null, newQtyStr: string) => {
    const targetKey = getCartLineKey(productId, unitId);
    const customerPlId = selectedCustomer?.price_list ?? null;
    const explicitPlId = canManagePriceLists ? selectedPriceListId : null;

    setCart((prev) =>
      prev
        .map((item) => {
          if (getCartLineKey(item.product.id, item.unit?.id ?? null) !== targetKey) return item;
          if (newQtyStr.trim() === '') {
            return { ...item, quantity: newQtyStr, lineTotal: '0.00' };
          }
          const qtyDec = parseQuantity(newQtyStr);
          if (qtyDec.lte(0)) {
            return { ...item, quantity: newQtyStr, lineTotal: '0.00' };
          }
          const resolved = resolveOfflineLinePrice({
            product: item.product,
            unit: item.unit ?? null,
            qtyInUnit: qtyDec,
            customerPriceListId: customerPlId,
            explicitPriceListId: explicitPlId,
            cachedPriceLists,
          });
          return {
            ...item,
            quantity: newQtyStr,
            unitPrice: resolved.unitPrice,
            lineTotal: multiplyMoney(qtyDec, resolved.unitPrice).toFixed(2),
            priceSource: resolved.priceSource,
            priceListName: resolved.priceListName,
          };
        })
        .filter((item) => item.quantity === '' || parseQuantity(item.quantity).gt(0))
    );
  };

  const switchCartUnit = (productId: number, prevUnitId: number | null, nextUnitIdStr: string) => {
    const prevKey = getCartLineKey(productId, prevUnitId);
    const nextUnitId = nextUnitIdStr ? parseInt(nextUnitIdStr, 10) : null;
    const nextKey = getCartLineKey(productId, nextUnitId);
    if (prevKey === nextKey) return;

    const customerPlId = selectedCustomer?.price_list ?? null;
    const explicitPlId = canManagePriceLists ? selectedPriceListId : null;

    setCart((prev) => {
      const sourceItem = prev.find(
        (i) => getCartLineKey(i.product.id, i.unit?.id ?? null) === prevKey
      );
      if (!sourceItem) return prev;
      const nextUnitObj =
        nextUnitId !== null
          ? sourceItem.product.units?.find((u) => u.id === nextUnitId) ?? null
          : null;

      const existingTargetIdx = prev.findIndex(
        (i) => getCartLineKey(i.product.id, i.unit?.id ?? null) === nextKey
      );
      if (existingTargetIdx >= 0) {
        const target = prev[existingTargetIdx];
        const mergedQty = formatQuantityFixed(
          parseQuantity(target.quantity).plus(parseQuantity(sourceItem.quantity))
        );
        const resolved = resolveOfflineLinePrice({
          product: target.product,
          unit: nextUnitObj,
          qtyInUnit: mergedQty,
          customerPriceListId: customerPlId,
          explicitPriceListId: explicitPlId,
          cachedPriceLists,
        });
        return prev
          .filter((i) => getCartLineKey(i.product.id, i.unit?.id ?? null) !== prevKey)
          .map((i) =>
            getCartLineKey(i.product.id, i.unit?.id ?? null) === nextKey
              ? {
                  ...i,
                  quantity: mergedQty,
                  unitPrice: resolved.unitPrice,
                  lineTotal: multiplyMoney(mergedQty, resolved.unitPrice).toFixed(2),
                  priceSource: resolved.priceSource,
                  priceListName: resolved.priceListName,
                }
              : i
          );
      }

      const resolved = resolveOfflineLinePrice({
        product: sourceItem.product,
        unit: nextUnitObj,
        qtyInUnit: sourceItem.quantity,
        customerPriceListId: customerPlId,
        explicitPriceListId: explicitPlId,
        cachedPriceLists,
      });
      return prev.map((i) =>
        getCartLineKey(i.product.id, i.unit?.id ?? null) === prevKey
          ? {
              ...i,
              unit: nextUnitObj,
              unitPrice: resolved.unitPrice,
              lineTotal: multiplyMoney(sourceItem.quantity, resolved.unitPrice).toFixed(2),
              priceSource: resolved.priceSource,
              priceListName: resolved.priceListName,
            }
          : i
      );
    });
  };

  const removeCartItem = (productId: number, unitId: number | null = null) => {
    const targetKey = getCartLineKey(productId, unitId);
    setCart((prev) =>
      prev.filter((item) => getCartLineKey(item.product.id, item.unit?.id ?? null) !== targetKey)
    );
  };

  const clearCart = () => {
    setCart([]);
    setDiscount('0.00');
    setAmountPaid('');
    setSplitCash('');
    setSplitCard('');
    setSplitQr('');
    setQrProvider('LANKAQR');
    setPaymentReference('');
    setConfirmedByCashier(true);
    setSelectedCustomerId(null);
    setSelectedCustomerObj(null);
    setSelectedPriceListId(null);
    setSelectedPriceListObj(null);
    setPreviewState(null);
    setIsApprovalModalOpen(false);
    setApprovalError(null);
    setCustomerPhone('');
    setNotes('');
    setCheckoutError(null);
    barcodeRef.current?.focus();
  };

  // ---------------------------------------------------------------------------
  // Barcode Scan Handlers (Base & Multi-Unit Barcodes)
  // ---------------------------------------------------------------------------
  const lookupAndAddBarcode = useCallback(
    async (rawCode: string): Promise<boolean> => {
      const code = rawCode.trim();
      if (!code) return false;

      setBarcodeError(null);
      if (!isOnline) {
        if (!offlineModeEnabled) {
          triggerScanError('You are offline and Offline POS Mode is disabled.');
          return false;
        }
        const hit = await lookupCachedBarcodeWithUnit(code);
        if (hit) {
          addProductToCart(hit.product, '1.000', hit.matchedUnit);
          if (!isMuted) {
            playScanBeep();
          }
          return true;
        }
        triggerScanError(`No cached product found offline for barcode "${code}"`);
        return false;
      }

      try {
        const lookup = await getProductByBarcode(code);
        addProductToCart(lookup, '1.000', lookup.matched_unit ?? null);
        if (!isMuted) {
          playScanBeep();
        }
        return true;
      } catch (err: unknown) {
        if (offlineModeEnabled && axios.isAxiosError(err) && !err.response) {
          const hit = await lookupCachedBarcodeWithUnit(code);
          if (hit) {
            addProductToCart(hit.product, '1.000', hit.matchedUnit);
            if (!isMuted) {
              playScanBeep();
            }
            return true;
          }
        }
        if (axios.isAxiosError(err) && err.response?.status === 404) {
          triggerScanError(`No product found with barcode "${code}"`);
        } else {
          triggerScanError('Failed to scan barcode. Please check connection.');
        }
        return false;
      }
    },
    [addProductToCart, isMuted, isOnline, offlineModeEnabled, triggerScanError]
  );

  // Global keyboard-wedge USB/Bluetooth scanner listener
  useBarcodeScanner({
    enabled: !createdInvoice && !isOpenShiftModalOpen && !closingShift && !isApprovalModalOpen,
    minLength: 4,
    maxIntervalMs: 50,
    onScan: (scannedCode) => {
      void lookupAndAddBarcode(scannedCode);
    },
  });

  const handleBarcodeScan = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;

    const added = await lookupAndAddBarcode(code);
    if (added) {
      setBarcodeInput('');
    }
    barcodeRef.current?.focus();
  };

  const handleSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    e.preventDefault();

    const lower = trimmed.toLowerCase();
    for (const p of searchResults) {
      const barcodeMatch = p.barcode?.trim().toLowerCase() === lower;
      const skuMatch = typeof p.sku === 'string' && p.sku.trim().toLowerCase() === lower;
      const matchedUnit = p.units?.find((u) => u.barcode?.trim().toLowerCase() === lower) ?? null;
      if (barcodeMatch || skuMatch || matchedUnit) {
        addProductToCart(p, '1.000', matchedUnit);
        if (!isMuted) {
          playScanBeep();
        }
        setSearchQuery('');
        setSearchResults([]);
        return;
      }
    }

    // Fallback for rapid scan before 250ms search debounce finishes
    if (!isOnline) {
      if (offlineModeEnabled) {
        const hit = await lookupCachedBarcodeWithUnit(trimmed);
        if (hit) {
          addProductToCart(hit.product, '1.000', hit.matchedUnit);
          if (!isMuted) {
            playScanBeep();
          }
          setSearchQuery('');
          setSearchResults([]);
          return;
        }
      }
      if (searchResults.length === 0) {
        triggerScanError(`No cached product matched barcode "${trimmed}"`);
      }
      return;
    }

    try {
      const lookup = await getProductByBarcode(trimmed);
      addProductToCart(lookup, '1.000', lookup.matched_unit ?? null);
      if (!isMuted) {
        playScanBeep();
      }
      setSearchQuery('');
      setSearchResults([]);
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        if (searchResults.length === 0) {
          triggerScanError(`No product found with barcode "${trimmed}"`);
        }
      } else if (offlineModeEnabled && axios.isAxiosError(err) && !err.response) {
        const hit = await lookupCachedBarcodeWithUnit(trimmed);
        if (hit) {
          addProductToCart(hit.product, '1.000', hit.matchedUnit);
          if (!isMuted) playScanBeep();
          setSearchQuery('');
          setSearchResults([]);
          return;
        }
      } else {
        triggerScanError('Failed to look up barcode. Please check connection.');
      }
    }
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(POS_MUTE_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleToggleAutoPrint = (enabled: boolean) => {
    setAutoPrintEnabled(enabled);
    try {
      localStorage.setItem(POS_AUTO_PRINT_STORAGE_KEY, String(enabled));
    } catch {
      // Ignore storage error
    }
  };

  // ---------------------------------------------------------------------------
  // Calculations & Server Price Preview Sync (Decimal-safe, mirrored strictly)
  // ---------------------------------------------------------------------------
  const hasCreditModule = Boolean(shop?.features.enable_credit_module);
  const discountDec = useMemo(() => {
    const rawDiscountDec = parseMoney(discount);
    return rawDiscountDec.isNegative()
      ? new Decimal(0)
      : rawDiscountDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }, [discount]);

  const previewEligibleItems = useMemo(
    () =>
      cart
        .filter((item) => parseQuantity(item.quantity).gt(0))
        .map((item) => ({
          product_id: item.product.id,
          unit_id: item.unit?.id ?? null,
          quantity: formatQuantityFixed(item.quantity),
        })),
    [cart]
  );

  const cartPreviewSignature = useMemo(
    () =>
      JSON.stringify({
        c: selectedCustomerId ?? null,
        pl: canManagePriceLists ? selectedPriceListId : null,
        d: formatMoneyFixed(discountDec),
        i: previewEligibleItems,
      }),
    [selectedCustomerId, canManagePriceLists, selectedPriceListId, discountDec, previewEligibleItems]
  );

  useEffect(() => {
    if (!isOnline || !accessToken || previewEligibleItems.length === 0) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const resp = await previewCartPrices({
          customer: selectedCustomerId,
          price_list_id: canManagePriceLists ? selectedPriceListId : null,
          discount: formatMoneyFixed(discountDec),
          items: previewEligibleItems,
        });
        if (!cancelled) {
          setPreviewState({ signature: cartPreviewSignature, data: resp });
        }
      } catch {
        // Keep graceful local Decimal pricing on transient preview errors
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    isOnline,
    accessToken,
    previewEligibleItems,
    selectedCustomerId,
    canManagePriceLists,
    selectedPriceListId,
    discountDec,
    cartPreviewSignature,
  ]);

  const syncedPreview =
    isOnline && previewState?.signature === cartPreviewSignature ? previewState.data : null;

  const displayCartLines = useMemo(() => {
    const customerPlId = selectedCustomer?.price_list ?? null;
    const explicitPlId = canManagePriceLists ? selectedPriceListId : null;
    return cart.map((item) => {
      const qtyDec = parseQuantity(item.quantity);
      const itemUnitId = item.unit?.id ?? null;
      const previewMatch = syncedPreview?.lines.find(
        (pl) =>
          pl.product_id === item.product.id &&
          (pl.unit_id ?? null) === itemUnitId &&
          pl.qty_in_unit === formatQuantityFixed(qtyDec)
      );
      if (previewMatch) {
        return {
          ...item,
          unitPrice: formatMoneyFixed(previewMatch.unit_price),
          lineTotal: formatMoneyFixed(previewMatch.line_total),
          priceSource: previewMatch.price_source,
          priceListName: previewMatch.price_list_name,
        };
      }
      if (qtyDec.lte(0) || item.quantity.trim() === '') {
        return { ...item, lineTotal: '0.00' };
      }
      const offlinePrice = resolveOfflineLinePrice({
        product: item.product,
        unit: item.unit ?? null,
        qtyInUnit: qtyDec,
        customerPriceListId: customerPlId,
        explicitPriceListId: explicitPlId,
        cachedPriceLists,
      });
      return {
        ...item,
        unitPrice: offlinePrice.unitPrice,
        lineTotal: multiplyMoney(qtyDec, offlinePrice.unitPrice).toFixed(2),
        priceSource: offlinePrice.priceSource,
        priceListName: offlinePrice.priceListName,
      };
    });
  }, [cart, syncedPreview, selectedCustomer, canManagePriceLists, selectedPriceListId, cachedPriceLists]);

  const subtotalDec = syncedPreview
    ? parseMoney(syncedPreview.subtotal)
    : sumMoney(displayCartLines.map((item) => item.lineTotal));

  const rawTaxableDec = subtractMoney(subtotalDec, discountDec);
  const taxableAmountDec = rawTaxableDec.isNegative() ? new Decimal(0) : rawTaxableDec;

  const taxMode = syncedPreview?.tax_mode ?? shop?.tax_mode ?? 'NONE';
  const taxRatePctDec = parseMoney(syncedPreview?.tax_rate_pct ?? shop?.tax_rate_pct ?? '0.00');
  const taxLabel = syncedPreview?.tax_label || shop?.tax_label || 'VAT';

  let taxAmountDec = new Decimal(0);
  let grandTotalDec = taxableAmountDec;

  if (syncedPreview) {
    taxAmountDec = parseMoney(syncedPreview.tax_amount);
    grandTotalDec = parseMoney(syncedPreview.total_amount);
  } else if (taxMode === 'EXCLUSIVE' && taxRatePctDec.gt(0)) {
    taxAmountDec = taxableAmountDec
      .times(taxRatePctDec)
      .dividedBy(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotalDec = taxableAmountDec.plus(taxAmountDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  } else if (taxMode === 'INCLUSIVE' && taxRatePctDec.gt(0)) {
    const divisor = new Decimal(1).plus(taxRatePctDec.dividedBy(100));
    const netAmountDec = taxableAmountDec.dividedBy(divisor);
    taxAmountDec = taxableAmountDec
      .minus(netAmountDec)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    grandTotalDec = taxableAmountDec;
  }

  const belowCostWarning = Boolean(syncedPreview?.below_cost_warning);
  const blockedBelowCost = Boolean(syncedPreview?.blocked_below_cost);

  const activeLineListName =
    displayCartLines.find((l) => Boolean(l.priceListName))?.priceListName ??
    selectedPriceListObj?.name ??
    selectedCustomer?.price_list_name ??
    null;

  const hasTypedAmountPaid = amountPaid.trim() !== '';
  const parsedAmountPaidDec = parseMoney(amountPaid);
  const splitCashDec = parseMoney(splitCash);
  const splitCardDec = parseMoney(splitCard);
  const splitQrDec = qrPaymentsEnabled ? parseMoney(splitQr) : new Decimal(0);
  const mixedSumDec = splitCashDec.plus(splitCardDec).plus(splitQrDec);

  const effectivePaidDec =
    paymentMethod === 'CARD' || paymentMethod === 'QR'
      ? grandTotalDec
      : paymentMethod === 'CREDIT'
        ? new Decimal(0)
        : paymentMethod === 'MIXED'
          ? mixedSumDec
          : !hasTypedAmountPaid
            ? grandTotalDec
            : parsedAmountPaidDec;

  const rawChangeDueDec = subtractMoney(effectivePaidDec, grandTotalDec);
  const changeDueDec = rawChangeDueDec.isNegative() ? new Decimal(0) : rawChangeDueDec;
  const rawCreditDebtDec = subtractMoney(grandTotalDec, effectivePaidDec);
  const creditDebtDec = rawCreditDebtDec.isNegative() ? new Decimal(0) : rawCreditDebtDec;

  // ---------------------------------------------------------------------------
  // Offline Batch Sync Engine (Auto-sync on reconnect + Manual Sync Now)
  // ---------------------------------------------------------------------------
  const handleSyncPendingBills = useCallback(async () => {
    if (
      !shopPublicId ||
      !terminalDeviceUuid ||
      !accessToken ||
      !isOnline ||
      !offlineModeEnabled ||
      syncLockRef.current
    ) {
      return;
    }

    syncLockRef.current = true;
    setIsSyncingOffline(true);
    try {
      const pending = await getPendingOfflineBills(shopPublicId);
      if (pending.length === 0) {
        setPendingOfflineCount(0);
        return;
      }

      let totalSynced = 0;
      let totalFlaggedOrConflict = 0;
      let totalRejected = 0;

      for (let idx = 0; idx < pending.length; idx += 50) {
        const chunk = pending.slice(idx, idx + 50);
        const batchResp = await syncOfflineBills(
          terminalDeviceUuid,
          chunk.map((entry) => entry.payload)
        );

        const updates: {
          client_uuid: string;
          sync_state: 'QUEUED' | 'SYNCED' | 'FLAGGED' | 'FAILED';
          server_invoice_number?: string;
          sync_flags?: string[];
          sync_error?: string;
        }[] = [];

        for (const r of batchResp.results) {
          if (!r.client_uuid) continue;
          if (r.status === 'REJECTED') {
            totalRejected += 1;
            updates.push({
              client_uuid: r.client_uuid,
              sync_state: 'FAILED',
              sync_error: r.detail || 'Rejected by server.',
            });
          } else {
            totalSynced += 1;
            if (
              r.status === 'FLAGGED' ||
              r.status === 'PENDING_REVIEW' ||
              r.status === 'STOCK_CONFLICT'
            ) {
              totalFlaggedOrConflict += 1;
            }
            updates.push({
              client_uuid: r.client_uuid,
              sync_state: 'SYNCED',
              server_invoice_number: r.invoice_number,
              sync_flags: r.sync_flags,
            });
          }
        }

        await markOfflineBillsSyncResult(updates);
      }

      await refreshPendingOfflineCount();
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['offline-review-queue'] });
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });

      if (totalRejected > 0 || totalFlaggedOrConflict > 0) {
        setOfflineSyncBanner({
          kind: 'warning',
          message: `Synced ${totalSynced} bill(s). ${totalFlaggedOrConflict} flagged for Owner Review${
            totalRejected > 0 ? `, ${totalRejected} rejected` : ''
          }.`,
        });
      } else if (totalSynced > 0) {
        setOfflineSyncBanner({
          kind: 'success',
          message: `Synced ${totalSynced} offline bill(s) to server cleanly.`,
        });
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        const code = (err.response.data as { code?: string } | undefined)?.code;
        if (code === 'DEVICE_REVOKED') {
          setDeviceRevokedError(
            'POS device was revoked by an Owner or Manager. Queued bills cannot sync from this device.'
          );
        }
      } else {
        setOfflineSyncBanner({
          kind: 'error',
          message: extractCheckoutErrorMessage(err),
        });
      }
    } finally {
      syncLockRef.current = false;
      setIsSyncingOffline(false);
    }
  }, [
    shopPublicId,
    terminalDeviceUuid,
    accessToken,
    isOnline,
    offlineModeEnabled,
    refreshPendingOfflineCount,
    queryClient,
  ]);

  useEffect(() => {
    if (
      !isOnline ||
      !accessToken ||
      !offlineModeEnabled ||
      !terminalDeviceUuid ||
      pendingOfflineCount <= 0 ||
      activeDeviceRevokedError
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      void handleSyncPendingBills();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    isOnline,
    accessToken,
    offlineModeEnabled,
    terminalDeviceUuid,
    pendingOfflineCount,
    activeDeviceRevokedError,
    handleSyncPendingBills,
  ]);

  // ---------------------------------------------------------------------------
  // Atomic POS Checkout (Online + Hash-Chained Offline Fallback + Manager PIN)
  // ---------------------------------------------------------------------------
  const submitCheckout = async (approverCreds?: {
    approver_username: string;
    approver_pin?: string;
    approver_password?: string;
  }) => {
    setCheckoutError(null);
    setApprovalError(null);

    if (!isOnline && !offlineModeEnabled) {
      setCheckoutError('You are offline. Reconnect or enable Offline POS Mode in Settings.');
      return;
    }

    if (!isOnline && activeDeviceRevokedError) {
      setCheckoutError(activeDeviceRevokedError);
      return;
    }

    if (displayCartLines.length === 0) {
      setCheckoutError('Cart is empty. Scan or select products to checkout.');
      return;
    }

    const effectiveMethod: PaymentMethod =
      !isOnline && offlineModeEnabled && !allowOfflineCredit && paymentMethod === 'CREDIT'
        ? 'CASH'
        : paymentMethod;

    if (effectiveMethod === 'QR' && !qrPaymentsEnabled) {
      setCheckoutError('QR / Digital payments are currently disabled in Shop Settings.');
      return;
    }

    const effectiveSplit: SplitPaymentsInput | null =
      effectiveMethod === 'MIXED'
        ? {
            cash: formatMoneyFixed(splitCashDec),
            card: formatMoneyFixed(splitCardDec),
            qr: formatMoneyFixed(splitQrDec),
          }
        : null;

    const effectivePaid =
      effectiveMethod === 'CARD' || effectiveMethod === 'QR'
        ? grandTotalDec
        : effectiveMethod === 'CREDIT'
          ? new Decimal(0)
          : effectiveMethod === 'MIXED'
            ? mixedSumDec
            : !hasTypedAmountPaid
              ? grandTotalDec
              : parsedAmountPaidDec;

    const rawCredit = subtractMoney(grandTotalDec, effectivePaid);
    const effectiveCreditDebt = rawCredit.isNegative() ? new Decimal(0) : rawCredit;

    const usesQrTender =
      effectiveMethod === 'QR' || (effectiveMethod === 'MIXED' && splitQrDec.gt(0));
    const trimmedQrRef = paymentReference.trim();

    if (effectiveMethod === 'MIXED' && effectivePaid.lte(0) && grandTotalDec.gt(0)) {
      setCheckoutError('Enter split tender amounts for Cash, Card, or QR.');
      return;
    }

    if (usesQrTender) {
      if (!confirmedByCashier) {
        setCheckoutError(t('pos.qrNotice'));
        return;
      }
      if (requireQrReference && trimmedQrRef.length < 4) {
        setCheckoutError(
          'Enter the QR transaction reference (at least 4 characters) before completing checkout.'
        );
        return;
      }
    }

    if (effectivePaid.isNegative()) {
      setCheckoutError('Payment amount cannot be negative.');
      return;
    }

    if (!hasCreditModule && effectivePaid.lt(grandTotalDec)) {
      setCheckoutError('Payment amount cannot be less than Grand Total.');
      return;
    }

    if (
      !isOnline &&
      !allowOfflineCredit &&
      (effectiveMethod === 'CREDIT' || effectiveCreditDebt.gt(0))
    ) {
      setCheckoutError('Credit sales are disabled while offline in Shop Settings.');
      return;
    }

    if ((effectiveMethod === 'CREDIT' || effectiveCreditDebt.gt(0)) && !selectedCustomerId) {
      setCheckoutError('A registered customer must be selected when issuing store credit / pay later.');
      return;
    }

    if (isShiftBlocked) {
      setCheckoutError('An open cash register shift is required before billing.');
      setIsOpenShiftModalOpen(true);
      return;
    }

    const showCustomerPhoneInput = shop?.enable_pos_customer_phone ?? true;
    const trimmedPhone = customerPhone.trim();
    if (showCustomerPhoneInput && trimmedPhone && !formatSriLankanWhatsAppPhone(trimmedPhone)) {
      setCheckoutError(
        'Enter a valid Sri Lankan phone number (e.g. 0771234567) or leave Customer Phone blank.'
      );
      return;
    }

    if (isOnline && blockedBelowCost && !isManagerOrOwner && !approverCreds) {
      setApprovalReasonText(t('pos.belowCostBlockBanner'));
      setIsApprovalModalOpen(true);
      return;
    }

    const effectiveListId =
      (canManagePriceLists ? selectedPriceListId : null) ??
      selectedCustomer?.price_list ??
      cachedPriceLists?.default_price_list?.id ??
      null;

    const queueOfflineSale = async () => {
      if (!shop?.public_id || !terminalDeviceUuid || !terminalDeviceCode || !user) {
        setCheckoutError(
          'POS terminal must register online at least once before queuing offline bills.'
        );
        return;
      }

      const linkedCustomer = selectedCustomerId
        ? customers.find((c) => c.id === selectedCustomerId) ?? null
        : null;

      const { provisionalInvoice } = await createAndQueueOfflineBill({
        shopPublicId: shop.public_id,
        deviceUuid: terminalDeviceUuid,
        deviceCode: terminalDeviceCode,
        cashierId: user.id,
        cashierUsername: user.username,
        cart: displayCartLines,
        paymentMethod: effectiveMethod,
        paymentReference: usesQrTender ? trimmedQrRef : '',
        qrProvider: usesQrTender ? qrProvider : '',
        confirmedByCashier: usesQrTender ? confirmedByCashier : false,
        priceListId: canManagePriceLists ? selectedPriceListId : null,
        priceListName: activeLineListName,
        splitPayments: effectiveSplit,
        discount: formatMoneyFixed(discountDec),
        amountPaid: formatMoneyFixed(effectivePaid),
        subtotal: formatMoneyFixed(subtotalDec),
        taxMode,
        taxRatePct: formatMoneyFixed(taxRatePctDec),
        taxLabel,
        taxAmount: formatMoneyFixed(taxAmountDec),
        grandTotal: formatMoneyFixed(grandTotalDec),
        creditAmount: formatMoneyFixed(effectiveCreditDebt),
        customerId: selectedCustomerId,
        customerName: linkedCustomer?.name ?? null,
        customerPhone: showCustomerPhoneInput ? trimmedPhone : '',
        shiftId: activeShift?.public_id || null,
        notes: notes.trim(),
      });

      await refreshPendingOfflineCount();
      setCreatedInvoice(provisionalInvoice);
      clearCart();
    };

    if (!isOnline) {
      try {
        setIsCheckingOut(true);
        await queueOfflineSale();
      } catch (err: unknown) {
        setCheckoutError(
          err instanceof Error ? err.message : 'Failed to queue offline bill.'
        );
      } finally {
        setIsCheckingOut(false);
      }
      return;
    }

    // Online Checkout with Idempotency-Key + Network Timeout Offline Fallback
    const idempotencyKey = crypto.randomUUID();
    const payload: CheckoutPayload = {
      customer: selectedCustomerId,
      customer_phone: showCustomerPhoneInput && trimmedPhone ? trimmedPhone : undefined,
      payment_method: effectiveMethod,
      ...(usesQrTender
        ? {
            payment_reference: trimmedQrRef,
            qr_provider: qrProvider,
            confirmed_by_cashier: confirmedByCashier,
          }
        : {}),
      ...(effectiveSplit ? { split_payments: effectiveSplit } : {}),
      ...(canManagePriceLists && selectedPriceListId
        ? { price_list_id: selectedPriceListId }
        : effectiveListId && canManagePriceLists
          ? {}
          : {}),
      ...(approverCreds ?? {}),
      discount: formatMoneyFixed(discountDec),
      amount_paid: formatMoneyFixed(effectivePaid),
      notes: notes.trim(),
      shift_id: activeShift?.public_id || null,
      items: displayCartLines.map((item) => ({
        product_id: item.product.id,
        ...(item.unit ? { unit_id: item.unit.id } : {}),
        quantity: formatQuantityFixed(item.quantity),
      })),
    };

    try {
      setIsCheckingOut(true);
      const invoice = await createInvoice(payload, idempotencyKey);

      setIsApprovalModalOpen(false);
      setCreatedInvoice(invoice);
      clearCart();
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
    } catch (err: unknown) {
      if (
        offlineModeEnabled &&
        !activeDeviceRevokedError &&
        terminalDeviceCode &&
        axios.isAxiosError(err) &&
        !err.response
      ) {
        try {
          await queueOfflineSale();
          return;
        } catch (queueErr: unknown) {
          setCheckoutError(
            queueErr instanceof Error ? queueErr.message : 'Failed to queue offline bill.'
          );
          return;
        }
      }
      const friendly = extractCheckoutErrorMessage(err);
      if (
        axios.isAxiosError(err) &&
        err.response?.status === 403 &&
        (friendly.toLowerCase().includes('approval') ||
          friendly.toLowerCase().includes('below wholesale cost'))
      ) {
        if (isApprovalModalOpen) {
          setApprovalError(friendly);
        } else {
          setApprovalReasonText(friendly);
          setIsApprovalModalOpen(true);
        }
        return;
      }
      if (isApprovalModalOpen) {
        setApprovalError(friendly);
      } else {
        setCheckoutError(friendly);
      }
    } finally {
      setIsCheckingOut(false);
    }
  };

  const handleCheckout = () => {
    void submitCheckout();
  };

  return (
    <>
      {/* Floating Scan Error Toast */}
      {scanErrorToast && (
        <div
          role="alert"
          className="print:hidden fixed top-4 right-4 z-50 flex max-w-sm items-center gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs sm:text-sm font-semibold text-red-700 shadow-lg"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
          <span className="flex-1">{scanErrorToast}</span>
          <button
            type="button"
            onClick={() => setScanErrorToast(null)}
            aria-label="Dismiss scan error"
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-red-500 hover:bg-red-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Offline Mode & Pending Queue Status Bar (Stage 11) */}
      {(offlineModeEnabled || activeDeviceRevokedError || pendingOfflineCount > 0 || offlineSyncBanner) && (
        <div className="print:hidden mb-3 space-y-2">
          {activeDeviceRevokedError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs sm:text-sm font-semibold text-red-800"
            >
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0 text-red-600" />
                <span>{activeDeviceRevokedError}</span>
              </div>
            </div>
          )}

          {offlineModeEnabled && (!isOnline || pendingOfflineCount > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs sm:text-sm text-amber-950 shadow-2xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <WifiOff className="h-3 w-3" />
                  <span>{!isOnline ? 'OFFLINE MODE' : 'QUEUE PENDING SYNC'}</span>
                </span>
                <span className="font-bold">
                  Bills Queued Locally ({pendingOfflineCount} pending)
                </span>
                {terminalDeviceCode && (
                  <span className="rounded bg-white/80 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-900 border border-amber-200">
                    Terminal: {terminalDeviceCode}
                  </span>
                )}
                {offlineGrantExpiresAt && (
                  <span className="text-[11px] text-amber-800">
                    Grant until {new Date(offlineGrantExpiresAt).toLocaleDateString()}
                  </span>
                )}
              </div>

              {isOnline && pendingOfflineCount > 0 && (
                <button
                  type="button"
                  disabled={isSyncingOffline || Boolean(activeDeviceRevokedError)}
                  onClick={() => void handleSyncPendingBills()}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {isSyncingOffline ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <UploadCloud className="h-4 w-4" />
                  )}
                  <span>{isSyncingOffline ? 'Syncing...' : 'Sync Now'}</span>
                </button>
              )}
            </div>
          )}

          {offlineSyncBanner && (
            <div
              className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold ${
                offlineSyncBanner.kind === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : offlineSyncBanner.kind === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              <span>{offlineSyncBanner.message}</span>
              <button
                type="button"
                onClick={() => setOfflineSyncBanner(null)}
                className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Compact POS Cash Register Shift Status Bar */}
      <div className="print:hidden mb-4">
        {isLoadingShift ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
            Checking register shift status...
          </div>
        ) : activeShift ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-2.5 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                <Clock className="h-3 w-3" />
                <span>Shift Open</span>
              </span>
              <span className="font-bold text-slate-900">
                {activeShift.cashier_name} ({activeShift.counter_name})
              </span>
              <span className="text-slate-600">
                • Float: <span className="font-semibold text-slate-900">{formatLKR(activeShift.opening_float)}</span>
                {' '}• Bills: <span className="font-semibold text-slate-900">{activeShift.invoice_count}</span>
              </span>
            </div>

            <button
              type="button"
              onClick={() => setClosingShift(activeShift)}
              className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-4 py-2 text-xs font-bold text-amber-800 hover:bg-amber-50 cursor-pointer shrink-0"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Close Shift</span>
            </button>
          </div>
        ) : isShiftBlocked ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 shadow-xs">
            <div className="flex items-center gap-2.5 text-xs sm:text-sm text-amber-900">
              <Lock className="h-5 w-5 text-amber-700 shrink-0" />
              <div>
                <p className="font-bold">Open Cash Register Shift Required</p>
                <p className="text-xs text-amber-800">
                  Open a shift with your starting drawer float before billing customers.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpenShiftModalOpen(true)}
              className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer shrink-0"
            >
              <Clock className="h-4 w-4" />
              <span>Open Register Shift</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Clock className="h-4 w-4 text-slate-400" />
              <span>No active shift open (optional drawer tracking)</span>
            </div>
            <button
              type="button"
              onClick={() => setIsOpenShiftModalOpen(true)}
              className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer shrink-0"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Open Shift</span>
            </button>
          </div>
        )}
      </div>

      <div className="print:hidden grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* -------------------------------------------------------------------- */}
        {/* LEFT COLUMN: Product Catalog & Barcode Scanner (7 cols)             */}
        {/* -------------------------------------------------------------------- */}
        <div className="lg:col-span-7 space-y-4">
          {/* Fast Scanner Input + Sound Toggle */}
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-sm">
            <form onSubmit={handleBarcodeScan} className="flex flex-wrap sm:flex-nowrap gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-indigo-500">
                  <Barcode className="h-5 w-5" />
                </div>
                <input
                  ref={barcodeRef}
                  type="text"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder="Scan barcode or type and press Enter..."
                  className="block w-full min-h-[44px] rounded-lg border-2 border-indigo-100 bg-indigo-50/20 pl-11 pr-4 py-2.5 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                />
              </div>

              <button
                type="submit"
                className="min-h-[44px] rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 transition-colors cursor-pointer shrink-0"
              >
                Scan
              </button>

              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={isMuted ? 'Unmute scanner beep' : 'Mute scanner beep'}
                title={isMuted ? 'Scanner sound muted — click to unmute' : 'Scanner beep on — click to mute'}
                className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  isMuted
                    ? 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                    : 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                }`}
              >
                {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                <span className="hidden sm:inline">{isMuted ? 'Muted' : 'Beep'}</span>
              </button>
            </form>

            {barcodeError && (
              <div className="mt-2.5 flex items-center gap-2 text-xs font-semibold text-red-600 bg-red-50 p-2.5 rounded-lg border border-red-200">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{barcodeError}</span>
              </div>
            )}
          </div>

          {/* Live Search & Catalog Quick-Add */}
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-sm">
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
                <Search className="h-4 w-4" />
              </div>
              <input
                type="text"
                value={searchQuery}
                onKeyDown={handleSearchKeyDown}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim()) {
                    setSearchResults([]);
                  }
                }}
                placeholder={t('pos.searchPlaceholder')}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-10 pr-4 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
            </div>

            {/* Search Results Dropdown / Grid */}
            {searchQuery && (
              <div className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white">
                {isSearching ? (
                  <div className="p-4 text-center text-xs text-slate-500">Searching inventory...</div>
                ) : searchResults.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500">
                    No products matched &quot;{searchQuery}&quot;
                  </div>
                ) : (
                  searchResults.map((product) => (
                    <div
                      key={product.id}
                      onClick={() => {
                        addProductToCart(product, '1.000', null);
                        if (!isMuted) {
                          playScanBeep();
                        }
                        setSearchQuery('');
                        setSearchResults([]);
                        barcodeRef.current?.focus();
                      }}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-h-[44px] p-3 hover:bg-indigo-50/60 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900">{product.name}</div>
                        <div className="text-xs text-slate-500">
                          {product.category_name || 'Uncategorized'} • Barcode: {product.barcode || 'N/A'} • Available:{' '}
                          <span
                            className={`font-semibold ${
                              product.is_low_stock ? 'text-amber-600' : 'text-slate-700'
                            }`}
                          >
                            {product.stock_quantity} {product.unit_of_measure || 'pcs'}
                          </span>
                        </div>
                        {multiUnitEnabled && product.units && product.units.length > 0 && (
                          <div
                            className="mt-1.5 flex flex-wrap gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {product.units.map((u) => (
                              <button
                                key={u.public_id}
                                type="button"
                                onClick={() => {
                                  addProductToCart(product, '1.000', u);
                                  if (!isMuted) playScanBeep();
                                  setSearchQuery('');
                                  setSearchResults([]);
                                  barcodeRef.current?.focus();
                                }}
                                className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                              >
                                <Plus className="h-3 w-3" />
                                <span>
                                  {u.name} ({formatLKR(u.effective_selling_price)})
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="text-right shrink-0 flex sm:block items-center justify-between">
                        <div className="text-sm font-bold text-indigo-600">
                          {formatLKR(product.selling_price)}
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">
                          <Plus className="h-3 w-3" /> Add
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Current Cart Item Table */}
          <div className="rounded-xl border border-slate-200/90 bg-white shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-slate-700" />
                <h3 className="text-sm font-bold text-slate-800">Cart Items ({cart.length})</h3>
              </div>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className="inline-flex min-h-[44px] items-center gap-1 px-2.5 text-xs font-semibold text-red-600 hover:text-red-700 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Clear
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              hasZeroProducts ? (
                <div className="p-6">
                  <EmptyState
                    icon={Package}
                    title={t('pos.emptyCatalogTitle')}
                    description={t('pos.emptyCatalogDesc')}
                    ctaLabel={t('pos.emptyCatalogCta')}
                    ctaIcon={Plus}
                    onCtaClick={() => navigate('/inventory?new=1')}
                  />
                </div>
              ) : (
                <div className="p-12 text-center text-slate-400">
                  <ShoppingCart className="h-10 w-10 mx-auto text-slate-300 stroke-[1.5]" />
                  <p className="mt-2 text-sm font-medium">{t('pos.emptyCart')}</p>
                </div>
              )
            ) : (
              <>
                {/* Mobile Cards (< sm, usable comfortably down to 360px width) */}
                <div className="sm:hidden divide-y divide-slate-100">
                  {displayCartLines.map((item) => {
                    const hasAltUnits =
                      multiUnitEnabled &&
                      Boolean(item.product.units && item.product.units.length > 0);
                    const unitId = item.unit?.id ?? null;
                    const baseUom = item.product.unit_of_measure || 'pcs';
                    return (
                      <div key={getCartLineKey(item.product.id, unitId)} className="p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-sm text-slate-900 leading-tight">
                              {item.product.name}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                              <span>
                                Stock: {item.product.stock_quantity} {baseUom}
                              </span>
                              {item.priceListName && (
                                <span className="inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                                  <Tags className="h-2.5 w-2.5" />
                                  {item.priceListName}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-bold text-sm text-slate-900">
                              {formatLKR(item.lineTotal)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              @ {formatMoneyFixed(item.unitPrice)}
                            </div>
                          </div>
                        </div>

                        {hasAltUnits && (
                          <div>
                            <select
                              aria-label={`${t('pos.unitSelectLabel')} for ${item.product.name}`}
                              value={unitId !== null ? String(unitId) : ''}
                              onChange={(e) =>
                                switchCartUnit(item.product.id, unitId, e.target.value)
                              }
                              className="block w-full min-h-[44px] rounded-lg border border-indigo-200 bg-indigo-50/40 px-2.5 py-1.5 text-xs font-bold text-indigo-900 focus:border-indigo-600 focus:outline-none"
                            >
                              <option value="">{t('pos.baseUnitLabel', { uom: baseUom })}</option>
                              {item.product.units!.map((u) => (
                                <option key={u.public_id} value={u.id}>
                                  {u.name} (x{parseQuantity(u.conversion_factor).toString()})
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label="Decrease quantity"
                              onClick={() => {
                                const curr = parseQuantity(item.quantity);
                                if (curr.gt(1)) {
                                  updateQuantity(
                                    item.product.id,
                                    unitId,
                                    formatQuantityFixed(curr.minus(1))
                                  );
                                }
                              }}
                              className="min-h-[44px] min-w-[44px] rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 cursor-pointer"
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              aria-label={`Quantity for ${item.product.name}`}
                              value={item.quantity}
                              onChange={(e) =>
                                updateQuantity(item.product.id, unitId, e.target.value)
                              }
                              className="w-20 min-h-[44px] rounded-lg border border-slate-300 py-1 px-2 text-center text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                            />
                            <button
                              type="button"
                              aria-label="Increase quantity"
                              onClick={() => {
                                const curr = parseQuantity(item.quantity);
                                updateQuantity(
                                  item.product.id,
                                  unitId,
                                  formatQuantityFixed(curr.plus(1))
                                );
                              }}
                              className="min-h-[44px] min-w-[44px] rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 cursor-pointer"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </div>

                          <button
                            type="button"
                            aria-label={`Remove ${item.product.name}`}
                            onClick={() => removeCartItem(item.product.id, unitId)}
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Tablet / Desktop Table */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-left text-sm divide-y divide-slate-100">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="py-2.5 pl-4 pr-2">Product</th>
                        <th className="py-2.5 px-2 text-right">Price</th>
                        <th className="py-2.5 px-2 text-center w-44">Quantity</th>
                        <th className="py-2.5 px-2 text-right">Total</th>
                        <th className="py-2.5 pr-4 pl-2 w-12 text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {displayCartLines.map((item) => {
                        const hasAltUnits =
                          multiUnitEnabled &&
                          Boolean(item.product.units && item.product.units.length > 0);
                        const unitId = item.unit?.id ?? null;
                        const baseUom = item.product.unit_of_measure || 'pcs';
                        return (
                          <tr
                            key={getCartLineKey(item.product.id, unitId)}
                            className="hover:bg-slate-50/50"
                          >
                            <td className="py-3 pl-4 pr-2 space-y-1">
                              <div className="font-semibold text-slate-900 leading-tight">
                                {item.product.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                                <span>
                                  Stock: {item.product.stock_quantity} {baseUom}
                                </span>
                                {item.priceListName && (
                                  <span className="inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                                    <Tags className="h-2.5 w-2.5" />
                                    {item.priceListName}
                                  </span>
                                )}
                              </div>
                              {hasAltUnits && (
                                <div className="pt-0.5">
                                  <select
                                    aria-label={`${t('pos.unitSelectLabel')} for ${item.product.name}`}
                                    value={unitId !== null ? String(unitId) : ''}
                                    onChange={(e) =>
                                      switchCartUnit(item.product.id, unitId, e.target.value)
                                    }
                                    className="min-h-[36px] rounded-lg border border-indigo-200 bg-indigo-50/40 px-2 py-1 text-[11px] font-bold text-indigo-900 focus:border-indigo-600 focus:outline-none"
                                  >
                                    <option value="">{t('pos.baseUnitLabel', { uom: baseUom })}</option>
                                    {item.product.units!.map((u) => (
                                      <option key={u.public_id} value={u.id}>
                                        {u.name} (x{parseQuantity(u.conversion_factor).toString()})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-2 text-right text-slate-600">
                              {formatMoneyFixed(item.unitPrice)}
                            </td>
                            <td className="py-3 px-2">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  aria-label="Decrease quantity"
                                  onClick={() => {
                                    const curr = parseQuantity(item.quantity);
                                    if (curr.gt(1)) {
                                      updateQuantity(
                                        item.product.id,
                                        unitId,
                                        formatQuantityFixed(curr.minus(1))
                                      );
                                    }
                                  }}
                                  className="min-h-[44px] min-w-[44px] rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 cursor-pointer"
                                >
                                  <Minus className="h-3.5 w-3.5" />
                                </button>
                                <input
                                  type="number"
                                  step="0.001"
                                  min="0.001"
                                  aria-label={`Quantity for ${item.product.name}`}
                                  value={item.quantity}
                                  onChange={(e) =>
                                    updateQuantity(item.product.id, unitId, e.target.value)
                                  }
                                  className="w-16 min-h-[44px] rounded-lg border border-slate-300 py-1 px-1.5 text-center text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                                />
                                <button
                                  type="button"
                                  aria-label="Increase quantity"
                                  onClick={() => {
                                    const curr = parseQuantity(item.quantity);
                                    updateQuantity(
                                      item.product.id,
                                      unitId,
                                      formatQuantityFixed(curr.plus(1))
                                    );
                                  }}
                                  className="min-h-[44px] min-w-[44px] rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 cursor-pointer"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                            <td className="py-3 px-2 text-right font-bold text-slate-900">
                              {formatMoneyFixed(item.lineTotal)}
                            </td>
                            <td className="py-3 pr-4 pl-2 text-center">
                              <button
                                type="button"
                                aria-label={`Remove ${item.product.name}`}
                                onClick={() => removeCartItem(item.product.id, unitId)}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>

        {/* -------------------------------------------------------------------- */}
        {/* RIGHT COLUMN: Bill Summary & Checkout Panel (5 cols)                */}
        {/* -------------------------------------------------------------------- */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-800">
                Order Summary
              </h3>
              {priceListsEnabled && activeLineListName && (
                <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                  <Tags className="h-3 w-3" />
                  <span>{activeLineListName}</span>
                </span>
              )}
            </div>

            {priceListsEnabled && canManagePriceLists && isOnline && (
              <div>
                <label
                  htmlFor="posPriceListSelect"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1"
                >
                  {t('pos.priceListLabel')}
                </label>
                <AsyncSearchableSelect<PriceList>
                  id="posPriceListSelect"
                  ariaLabel={t('pos.priceListLabel')}
                  value={selectedPriceListId ? String(selectedPriceListId) : ''}
                  onChange={(val, picked) => {
                    const next = val ? parseInt(val, 10) : null;
                    setSelectedPriceListId(next);
                    setSelectedPriceListObj(picked);
                  }}
                  fetchPage={async ({ page: p, pageSize, search }) => {
                    const res = await getPriceLists({
                      page: p,
                      page_size: pageSize,
                      search: search || undefined,
                    });
                    return {
                      ...res,
                      results: res.results.filter((pl) => pl.is_active),
                    };
                  }}
                  queryKeyPrefix={['price-lists', 'async-select']}
                  getOptionValue={(pl) => String(pl.id)}
                  getOptionLabel={(pl) => pl.name}
                  getOptionSublabel={(pl) => pl.kind_display || pl.kind}
                  selectedLabelFallback={selectedPriceListObj?.name}
                  allowClear
                  placeholder={t('pos.priceListAuto')}
                  clearLabel={t('pos.priceListAuto')}
                  searchPlaceholder="Search price lists..."
                />
              </div>
            )}

            {belowCostWarning && (
              <div
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs font-semibold ${
                  blockedBelowCost && !isManagerOrOwner
                    ? 'border-red-200 bg-red-50 text-red-800'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  {blockedBelowCost && !isManagerOrOwner
                    ? t('pos.belowCostBlockBanner')
                    : t('pos.belowCostWarningBanner')}
                </span>
              </div>
            )}

            {/* Subtotal & Discount Inputs */}
            <div className="space-y-2.5 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="font-semibold text-slate-900">{formatLKR(subtotalDec)}</span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <label htmlFor="discount" className="text-slate-600 text-xs font-bold uppercase">
                  Discount (LKR)
                </label>
                <input
                  id="discount"
                  type="number"
                  min="0"
                  step="0.01"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  className="w-32 min-h-[44px] rounded-lg border border-slate-300 py-1.5 px-3 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                />
              </div>

              {taxMode === 'EXCLUSIVE' && taxRatePctDec.gt(0) && (
                <div className="flex justify-between text-slate-600">
                  <span>
                    {taxLabel} ({taxRatePctDec.toFixed(2)}%)
                  </span>
                  <span className="font-semibold text-slate-900">{formatLKR(taxAmountDec)}</span>
                </div>
              )}

              {taxMode === 'INCLUSIVE' && taxRatePctDec.gt(0) && (
                <div className="flex justify-between text-xs text-slate-500">
                  <span>
                    Includes {taxLabel} ({taxRatePctDec.toFixed(2)}%)
                  </span>
                  <span className="font-medium text-slate-600">{formatLKR(taxAmountDec)}</span>
                </div>
              )}

              <div className="border-t border-slate-100 pt-3 flex justify-between items-baseline">
                <span className="text-base font-bold text-slate-900">Grand Total</span>
                <span className="text-2xl font-black text-indigo-700">{formatLKR(grandTotalDec)}</span>
              </div>
            </div>

            {/* Payment Method Selector (CASH / CARD / QR / CREDIT / MIXED) */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                Payment Method
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    'CASH',
                    'CARD',
                    ...(qrPaymentsEnabled ? (['QR'] as PaymentMethod[]) : []),
                    'CREDIT',
                    'MIXED',
                  ] as PaymentMethod[]
                ).map((method) => {
                  const isCreditBlockedOffline =
                    !isOnline && offlineModeEnabled && !allowOfflineCredit;
                  const isCreditDisabled =
                    method === 'CREDIT' &&
                    (!shop?.features.enable_credit_module || isCreditBlockedOffline);
                  const isMixedDisabled =
                    method === 'MIXED' && !qrPaymentsEnabled && (!shop?.features.enable_credit_module || isCreditBlockedOffline);
                  const isDisabled = isCreditDisabled || isMixedDisabled;

                  const methodLabel =
                    method === 'QR'
                      ? t('pos.paymentQr')
                      : method === 'MIXED'
                        ? t('pos.paymentMixed')
                        : method;

                  return (
                    <button
                      key={method}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => {
                        setPaymentMethod(method);
                        if (method === 'CARD' || method === 'QR' || method === 'CREDIT') {
                          setAmountPaid('');
                        }
                        if (method === 'MIXED' && !splitCash && !splitCard && !splitQr && grandTotalDec.gt(0)) {
                          setSplitCash(formatMoneyFixed(grandTotalDec));
                        }
                        setCheckoutError(null);
                      }}
                      className={`min-h-[44px] flex items-center justify-center gap-1.5 rounded-lg border py-2.5 px-3 text-xs font-bold transition-all ${
                        paymentMethod === method
                          ? 'border-indigo-600 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-600/20'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      } ${isDisabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      {method === 'CASH' && <DollarSign className="h-3.5 w-3.5" />}
                      {method === 'CARD' && <CreditCard className="h-3.5 w-3.5" />}
                      {method === 'QR' && <QrCode className="h-3.5 w-3.5" />}
                      {method === 'CREDIT' && <UserCheck className="h-3.5 w-3.5" />}
                      {method === 'MIXED' && <Layers className="h-3.5 w-3.5" />}
                      <span>{methodLabel}</span>
                    </button>
                  );
                })}
              </div>
              {!shop?.features.enable_credit_module ? (
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Credit module is not active for this subscription tier.
                </p>
              ) : (
                !isOnline &&
                offlineModeEnabled &&
                !allowOfflineCredit && (
                  <p className="mt-1.5 text-[11px] text-amber-700 font-medium">
                    Credit / Pay-Later sales are disabled while offline (configurable in Settings).
                  </p>
                )
              )}
            </div>

            {/* Customer Selection (Required for CREDIT / optional when credit or price lists active) */}
            {(paymentMethod === 'CREDIT' || paymentMethod === 'MIXED' || shop?.features.enable_credit_module) && (
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Customer {paymentMethod === 'CREDIT' || creditDebtDec.gt(0) ? '*' : '(Optional)'}
                </label>
                {isOnline ? (
                  <AsyncSearchableSelect<Customer>
                    ariaLabel="Select Customer"
                    value={selectedCustomerId ? String(selectedCustomerId) : ''}
                    onChange={(val, picked) => {
                      const nextId = val ? parseInt(val, 10) : null;
                      setSelectedCustomerId(nextId);
                      setSelectedCustomerObj(picked);
                      setCustomerPhone(picked?.phone || '');
                    }}
                    fetchPage={({ page: p, pageSize, search }) =>
                      fetchCustomersPage({
                        page: p,
                        page_size: pageSize,
                        search: search || undefined,
                      })
                    }
                    queryKeyPrefix={['customers', 'async-select']}
                    getOptionValue={(c) => String(c.id)}
                    getOptionLabel={(c) => c.name}
                    getOptionSublabel={(c) =>
                      `${c.phone || 'No phone'}${
                        c.price_list_name ? ` • ${c.price_list_name}` : ''
                      } • Debt: ${formatLKR(c.total_credit_balance)}`
                    }
                    selectedLabelFallback={selectedCustomer?.name}
                    allowClear
                    placeholder="-- Select Customer / Pay Later Client --"
                    clearLabel="-- Walk-in / No Customer --"
                    searchPlaceholder="Search customers by name or phone..."
                  />
                ) : (
                  <select
                    value={selectedCustomerId || ''}
                    onChange={(e) => {
                      const nextId = e.target.value ? parseInt(e.target.value, 10) : null;
                      setSelectedCustomerId(nextId);
                      const matched = nextId ? customers.find((c) => c.id === nextId) ?? null : null;
                      setSelectedCustomerObj(matched);
                      setCustomerPhone(matched?.phone || '');
                    }}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 py-2 px-3 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 bg-white"
                  >
                    <option value="">-- Select Customer / Pay Later Client --</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.phone || 'No phone'})
                        {c.price_list_name ? ` [${c.price_list_name}]` : ''}
                        {' '}- Debt: {formatLKR(c.total_credit_balance)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {/* Cash Tender & Change Calculations */}
            {paymentMethod === 'CASH' && (
              <div className="rounded-lg bg-slate-50 p-3.5 border border-slate-200/80 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <label htmlFor="amountPaid" className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Cash Paid
                  </label>
                  <input
                    id="amountPaid"
                    type="number"
                    step="0.01"
                    min="0"
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                    placeholder={formatMoneyFixed(grandTotalDec)}
                    className="w-32 min-h-[44px] rounded-lg border border-slate-300 py-1.5 px-3 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 bg-white"
                  />
                </div>

                {changeDueDec.gt(0) && (
                  <div className="flex justify-between items-center text-xs font-bold text-emerald-700 pt-1 border-t border-slate-200/60">
                    <span>Change to Return</span>
                    <span className="text-base font-black">{formatLKR(changeDueDec)}</span>
                  </div>
                )}

                {creditDebtDec.gt(0) && (
                  <div className="flex justify-between items-center text-xs font-bold text-amber-700 pt-1 border-t border-slate-200/60">
                    <span>Balance Due (Store Credit)</span>
                    <span className="text-base font-black">{formatLKR(creditDebtDec)}</span>
                  </div>
                )}
              </div>
            )}

            {/* Mixed / Split Tender Panel (Cash + Card + QR) */}
            {paymentMethod === 'MIXED' && (
              <div className="rounded-lg bg-slate-50 p-3.5 border border-slate-200/80 space-y-3">
                <div className="grid grid-cols-1 gap-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="splitCashInput" className="text-xs font-bold uppercase text-slate-700">
                      {t('pos.splitCashLabel')}
                    </label>
                    <input
                      id="splitCashInput"
                      type="number"
                      step="0.01"
                      min="0"
                      value={splitCash}
                      onChange={(e) => setSplitCash(e.target.value)}
                      placeholder="0.00"
                      className="w-32 min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="splitCardInput" className="text-xs font-bold uppercase text-slate-700">
                      {t('pos.splitCardLabel')}
                    </label>
                    <input
                      id="splitCardInput"
                      type="number"
                      step="0.01"
                      min="0"
                      value={splitCard}
                      onChange={(e) => setSplitCard(e.target.value)}
                      placeholder="0.00"
                      className="w-32 min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  {qrPaymentsEnabled && (
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="splitQrInput" className="text-xs font-bold uppercase text-slate-700">
                        {t('pos.splitQrLabel')}
                      </label>
                      <input
                        id="splitQrInput"
                        type="number"
                        step="0.01"
                        min="0"
                        value={splitQr}
                        onChange={(e) => setSplitQr(e.target.value)}
                        placeholder="0.00"
                        className="w-32 min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                <div className="flex justify-between items-center text-xs font-bold text-slate-700 pt-1.5 border-t border-slate-200/70">
                  <span>Total Tendered</span>
                  <span>{formatLKR(mixedSumDec)}</span>
                </div>

                {changeDueDec.gt(0) && (
                  <div className="flex justify-between items-center text-xs font-bold text-emerald-700">
                    <span>Change to Return</span>
                    <span className="text-base font-black">{formatLKR(changeDueDec)}</span>
                  </div>
                )}

                {creditDebtDec.gt(0) && (
                  <div className="flex justify-between items-center text-xs font-bold text-amber-700">
                    <span>Balance Due (Store Credit)</span>
                    <span className="text-base font-black">{formatLKR(creditDebtDec)}</span>
                  </div>
                )}
              </div>
            )}

            {/* QR / Digital Payment Confirmation Panel */}
            {(paymentMethod === 'QR' ||
              (paymentMethod === 'MIXED' && qrPaymentsEnabled && splitQrDec.gt(0))) && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 space-y-3">
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs font-semibold text-amber-950 flex items-start gap-2">
                  <QrCode className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                  <span>{t('pos.qrNotice')}</span>
                </div>

                <div>
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                    {t('pos.qrProviderLabel')}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {QR_PROVIDER_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setQrProvider(opt.value)}
                        className={`min-h-[44px] rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                          qrProvider === opt.value
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="qrReferenceInput"
                    className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1"
                  >
                    {t('pos.qrReferenceLabel')} {requireQrReference ? '*' : '(Optional)'}
                  </label>
                  <input
                    id="qrReferenceInput"
                    type="text"
                    maxLength={40}
                    required={requireQrReference}
                    value={paymentReference}
                    onChange={(e) => {
                      setPaymentReference(e.target.value);
                      if (checkoutError) setCheckoutError(null);
                    }}
                    placeholder={t('pos.qrReferencePlaceholder')}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>

                <label className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmedByCashier}
                    onChange={(e) => setConfirmedByCashier(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>{t('pos.qrCashierConfirmLabel')}</span>
                </label>
              </div>
            )}

            {/* Optional Customer Phone for Direct WhatsApp Receipt */}
            {(shop?.enable_pos_customer_phone ?? true) && (
              <div>
                <label
                  htmlFor="customerPhone"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1"
                >
                  Customer Phone (Optional)
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-emerald-600">
                    <Phone className="h-4 w-4" />
                  </div>
                  <input
                    id="customerPhone"
                    type="tel"
                    inputMode="tel"
                    maxLength={20}
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value);
                      if (checkoutError) setCheckoutError(null);
                    }}
                    placeholder="07X XXX XXXX (WhatsApp receipt)"
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-9 pr-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                  />
                </div>
              </div>
            )}

            {/* Optional Invoice Notes */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                Remarks / Notes
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Counter #1 walk-in sale"
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 py-1.5 px-3 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
              />
            </div>

            {/* Checkout Error Banner */}
            {checkoutError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-500 mt-0.5" />
                <span>{checkoutError}</span>
              </div>
            )}

            {!isOnline && (
              <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                <WifiOff className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  {offlineModeEnabled && !activeDeviceRevokedError
                    ? `Offline mode (${terminalDeviceCode || 'Unbound'}): Bills will be SHA-256 hash-chained and queued locally.`
                    : 'Offline mode: Checkout is disabled until internet connection is restored.'}
                </span>
              </div>
            )}

            {/* Complete Checkout Button */}
            <button
              type="button"
              onClick={handleCheckout}
              disabled={
                (!isOnline && (!offlineModeEnabled || Boolean(activeDeviceRevokedError))) ||
                isCheckingOut ||
                cart.length === 0 ||
                isShiftBlocked
              }
              className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl py-3.5 px-4 text-sm font-bold text-white shadow-md focus:outline-none focus:ring-2 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer ${
                !isOnline && offlineModeEnabled
                  ? 'bg-amber-600 shadow-amber-200 hover:bg-amber-700 focus:ring-amber-600'
                  : 'bg-indigo-600 shadow-indigo-200 hover:bg-indigo-700 focus:ring-indigo-600'
              }`}
            >
              {isCheckingOut ? (
                <>
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  <span>Processing Transaction...</span>
                </>
              ) : !isOnline && (!offlineModeEnabled || Boolean(activeDeviceRevokedError)) ? (
                <>
                  <WifiOff className="h-5 w-5" />
                  <span>Offline — Checkout Paused</span>
                </>
              ) : isShiftBlocked ? (
                <>
                  <Lock className="h-5 w-5" />
                  <span>Open Shift Required to Charge</span>
                </>
              ) : !isOnline && offlineModeEnabled ? (
                <>
                  <WifiOff className="h-5 w-5" />
                  <span>Queue Offline Bill {formatLKR(grandTotalDec)}</span>
                </>
              ) : (
                <>
                  <CheckCircle className="h-5 w-5" />
                  <span>Charge {formatLKR(grandTotalDec)}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------------------- */}
      {/* POS CHECKOUT SUCCESS & THERMAL RECEIPT PRINT MODAL                   */}
      {/* -------------------------------------------------------------------- */}
      <PrintReceiptModal
        invoice={createdInvoice}
        shop={shop}
        cashierFallback={user?.username}
        customerPhoneFallback={
          createdInvoice?.customer
            ? customers.find((c) => c.id === createdInvoice.customer)?.phone
            : undefined
        }
        width={receiptWidth}
        onWidthChange={setReceiptWidth}
        isCheckoutSuccess
        autoPrintEnabled={autoPrintEnabled}
        onToggleAutoPrint={handleToggleAutoPrint}
        primaryActionLabel={t('pos.newSale')}
        onClose={() => {
          setCreatedInvoice(null);
          barcodeRef.current?.focus();
        }}
      />

      <OpenShiftModal
        isOpen={isOpenShiftModalOpen}
        requireBlockingNotice={requirePosShift}
        onClose={() => {
          setIsOpenShiftModalOpen(false);
          barcodeRef.current?.focus();
        }}
      />

      <CloseShiftModal
        key={closingShift?.public_id || 'pos-close-shift'}
        shift={closingShift}
        onClose={() => {
          setClosingShift(null);
          barcodeRef.current?.focus();
        }}
      />

      <ManagerApprovalModal
        isOpen={isApprovalModalOpen}
        reasonText={approvalReasonText}
        isSubmitting={isCheckingOut}
        externalError={approvalError}
        onCancel={() => {
          setIsApprovalModalOpen(false);
          setApprovalError(null);
        }}
        onConfirm={(creds) => {
          void submitCheckout(creds);
        }}
      />

      <Suspense fallback={null}>
        <ProductTour tourKey="pos" forceOpenCount={tourReplayCount} />
      </Suspense>
    </>
  );
};
