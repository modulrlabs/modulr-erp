import type { BillingCycle, PlanTier } from '../types/erp';

export const FOUNDER_COUPON_CODE = 'FOUNDER50';

export interface PricingPlanConfig {
  tier: PlanTier;
  name: string;
  tagline: string;
  monthlyPrice: number;
  annualPrice: number; // 10 months = 2 months free
  founderMonthlyPrice: number;
  dailyNote?: string;
  staffLimit: number;
  isPopular?: boolean;
  hasCreditModule: boolean;
  features: string[];
  ctaLabel: string;
}

export const PRICING_PLANS: PricingPlanConfig[] = [
  {
    tier: 'TRIAL',
    name: 'Free Trial',
    tagline: 'Test every feature in your store before paying.',
    monthlyPrice: 0,
    annualPrice: 0,
    founderMonthlyPrice: 0,
    staffLimit: 10,
    hasCreditModule: true,
    features: [
      '14-Day full Growth plan access unlocked',
      'Up to 10 staff accounts during trial',
      'No credit card required — start in 60 seconds',
      'POS Barcode Billing & 58mm/80mm Thermal Print',
      'Free Manual WhatsApp Receipts & Credit Reminders',
      '24/7 Register Shifts & Z-Report Reconciliation',
    ],
    ctaLabel: 'Start 14-Day Free Trial',
  },
  {
    tier: 'STARTER',
    name: 'Starter Plan',
    tagline: 'Essential POS, inventory & receipts for growing shops.',
    monthlyPrice: 1490,
    annualPrice: 14900,
    founderMonthlyPrice: 745,
    dailyNote: 'Just Rs. 25/day',
    staffLimit: 2,
    hasCreditModule: false,
    features: [
      'Single-Location Store, 2 Staff / Cashier accounts',
      'Unlimited POS sales & barcode scanning',
      '58mm & 80mm thermal receipt & EAN-13 label printing',
      'Free Manual WhatsApp digital receipts (07X...)',
      'Basic product & stock-level inventory',
      'Excel/CSV product bulk import & GST/VAT tax modes',
    ],
    ctaLabel: 'Choose Starter',
  },
  {
    tier: 'GROWTH',
    name: 'Growth Plan',
    tagline: 'Complete ERP + Credit + Shifts + True Net Profit.',
    monthlyPrice: 3490,
    annualPrice: 34900,
    founderMonthlyPrice: 1745,
    dailyNote: 'Just Rs. 58/day',
    staffLimit: 5,
    isPopular: true,
    hasCreditModule: true,
    features: [
      'Single-Location Store, 5 Staff / Cashier accounts',
      'Everything in Starter Plan, plus:',
      'Customer Credit Ledger & PD Cheque alerts',
      '24/7 Multi-Cashier Register Shifts & Z-Reports',
      'Suppliers, GRNs & FEFO Batch/Expiry tracking',
      'Operating Expenses & True Net Profit Analytics',
      'Priority WhatsApp support',
    ],
    ctaLabel: 'Claim Growth + 50% Off',
  },
  {
    tier: 'BUSINESS_PRO',
    name: 'Business Pro',
    tagline: 'Built for high-volume retail, wholesale tiers & full audit control.',
    monthlyPrice: 7990,
    annualPrice: 79900,
    founderMonthlyPrice: 3995,
    staffLimit: 15,
    hasCreditModule: true,
    features: [
      'Single-Location Store, Up to 15 Staff / Cashier accounts',
      'Everything in Growth Plan, plus:',
      'Multi-Unit Packaging & Wholesale / VIP Price Lists',
      'Supplier Ledger, Payables Aging & Debit Notes',
      'Offline-Resilient POS Sync & Tamper Review Queue',
      'Full RBAC v2 manager delegation, audit logs & CSV/XLSX exports',
    ],
    ctaLabel: 'Choose Business Pro',
  },
];

export interface PaygAddon {
  id: string;
  name: string;
  priceLabel: string;
  cadence: string;
  description: string;
}

export const PAYG_ADDONS: PaygAddon[] = [
  {
    id: 'extra_staff',
    name: 'Extra Staff / Cashier Seat',
    priceLabel: '+ Rs. 400',
    cadence: 'per month / extra user',
    description:
      'Add seasonal cashiers, stock keepers, or accountants anytime without upgrading tiers.',
  },
  {
    id: 'setup_onboarding',
    name: 'Data Import & Hardware Setup',
    priceLabel: 'Rs. 3,500',
    cadence: 'one-time fee',
    description:
      'Hands-on Excel/CSV inventory migration plus thermal printer & barcode scanner setup.',
  },
];

export function getPlanConfig(tier?: string | null): PricingPlanConfig {
  return PRICING_PLANS.find((p) => p.tier === tier) ?? PRICING_PLANS[0];
}

export function getPlanDisplayName(tier?: string | null): string {
  switch (tier) {
    case 'STARTER':
      return 'Starter Plan';
    case 'GROWTH':
      return 'Growth Plan';
    case 'BUSINESS_PRO':
      return 'Business Pro';
    case 'TRIAL':
    default:
      return '14-Day Free Trial';
  }
}

export function formatPlanLkr(amount: number): string {
  return `Rs. ${amount.toLocaleString('en-LK')}`;
}

export interface CalculatedPlanTotals {
  regularTotal: number;
  discountedTotal: number;
  savingsAmount: number;
  monthlyEquivalentDiscounted: number;
  isAnnual: boolean;
}

export function calculatePlanTotals(
  tier: PlanTier,
  cycle: BillingCycle,
  discountPercent: number
): CalculatedPlanTotals {
  const cfg = getPlanConfig(tier);
  if (tier === 'TRIAL' || cfg.monthlyPrice === 0) {
    return {
      regularTotal: 0,
      discountedTotal: 0,
      savingsAmount: 0,
      monthlyEquivalentDiscounted: 0,
      isAnnual: cycle === 'ANNUAL',
    };
  }

  const isAnnual = cycle === 'ANNUAL';
  const regularTotal = isAnnual ? cfg.annualPrice : cfg.monthlyPrice;
  const pct = Math.max(0, Math.min(100, discountPercent));

  if (pct === 0) {
    return {
      regularTotal,
      discountedTotal: regularTotal,
      savingsAmount: 0,
      monthlyEquivalentDiscounted: isAnnual ? Math.round(cfg.annualPrice / 12) : cfg.monthlyPrice,
      isAnnual,
    };
  }

  if (!isAnnual) {
    const discountedMonthly = Math.round(cfg.monthlyPrice * (1 - pct / 100));
    return {
      regularTotal: cfg.monthlyPrice,
      discountedTotal: discountedMonthly,
      savingsAmount: cfg.monthlyPrice - discountedMonthly,
      monthlyEquivalentDiscounted: discountedMonthly,
      isAnnual: false,
    };
  }

  // Annual with 50% OFF first 6 months: 6 months at discounted rate + 4 paid months at regular rate (+ 2 months free).
  const first6MonthsDiscount = Math.round(cfg.monthlyPrice * 6 * (pct / 100));
  const discountedAnnual = Math.max(0, cfg.annualPrice - first6MonthsDiscount);
  return {
    regularTotal: cfg.annualPrice,
    discountedTotal: discountedAnnual,
    savingsAmount: first6MonthsDiscount,
    monthlyEquivalentDiscounted: Math.round(cfg.monthlyPrice * (1 - pct / 100)),
    isAnnual: true,
  };
}

export function buildModulrWhatsAppUrl(text: string, whatsappIntl?: string | null): string {
  const digits = (whatsappIntl || '').replace(/[^\d]/g, '');
  if (digits) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
