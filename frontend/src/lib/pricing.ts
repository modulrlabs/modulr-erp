import type { BillingCycle, PlanTier } from '../types/erp';

export const MODULR_WHATSAPP_INTL = '94742084292';
export const MODULR_WHATSAPP_DISPLAY = '074 208 4292';
export const FOUNDER_COUPON_CODE = 'FOUNDER50';

export const MODULR_BANK_DETAILS = {
  bankName: 'Commercial Bank of Ceylon',
  branch: 'Colombo Head Office',
  accountName: 'Modulrlabs (Pvt) Ltd',
  accountNumber: '1000-XXXX-XXXX (Verify via WhatsApp)',
};

export interface PricingPlanConfig {
  tier: PlanTier;
  name: string;
  tagline: string;
  monthlyPrice: number;
  annualPrice: number; // 10 months = 2 months free
  founderMonthlyPrice: number;
  dailyNote?: string;
  branches: number;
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
    branches: 1,
    staffLimit: 10,
    hasCreditModule: true,
    features: [
      '14-Day full Growth plan access unlocked',
      'Up to 10 staff accounts during trial',
      'No credit card required — start in 60 seconds',
      'POS Barcode Billing & 58mm/80mm Thermal Print',
      'Direct WhatsApp Receipts & Credit Reminders',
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
    branches: 1,
    staffLimit: 2,
    hasCreditModule: false,
    features: [
      '1 Branch, 2 Staff / Cashier accounts',
      'Unlimited POS sales & barcode scanning',
      '58mm & 80mm thermal receipt printing',
      'Direct WhatsApp digital receipts (07X...)',
      'Basic product & stock-level inventory',
      'CSV product bulk import & GST/VAT tax modes',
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
    branches: 1,
    staffLimit: 5,
    isPopular: true,
    hasCreditModule: true,
    features: [
      '1 Branch, 5 Staff / Cashier accounts',
      'Everything in Starter Plan, plus:',
      'Customer Credit Ledger & PD Cheque alerts',
      '24/7 Multi-Cashier Register Shifts & Z-Reports',
      'Suppliers, GRNs & FEFO Batch/Expiry tracking',
      'Operating Expenses & True Net Profit Analytics',
      'Priority WhatsApp & phone support',
    ],
    ctaLabel: 'Claim Growth + 50% Off',
  },
  {
    tier: 'BUSINESS_PRO',
    name: 'Business Pro',
    tagline: 'Built for multi-branch retail & high-volume teams.',
    monthlyPrice: 7990,
    annualPrice: 79900,
    founderMonthlyPrice: 3995,
    branches: 3,
    staffLimit: 15,
    hasCreditModule: true,
    features: [
      'Up to 3 Branches, 15 Staff accounts',
      'Everything in Growth Plan, plus:',
      'Multi-branch stock & profit consolidation',
      'Inter-branch stock transfer workflows',
      'Full RBAC v2 manager delegation controls',
      'Immutable audit logs & CSV financial exports',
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
    id: 'extra_branch',
    name: 'Extra Branch',
    priceLabel: '+ Rs. 2,500',
    cadence: 'per month / branch',
    description: 'Expand to a new outlet with independent POS registers and shared catalog.',
  },
  {
    id: 'extra_staff',
    name: 'Extra Staff / Cashier Seat',
    priceLabel: '+ Rs. 400',
    cadence: 'per month / extra user',
    description: 'Add seasonal cashiers, stock keepers, or accountants anytime without upgrading tiers.',
  },
  {
    id: 'whatsapp_pack',
    name: 'SMS / WhatsApp Credits Pack',
    priceLabel: 'Rs. 500',
    cadence: '250 automated messages',
    description: 'Prepaid automated receipt & credit reminder pack. Credits never expire.',
  },
  {
    id: 'setup_onboarding',
    name: 'Data Import & Hardware Setup',
    priceLabel: 'Rs. 3,500',
    cadence: 'one-time fee',
    description: 'Hands-on Excel/CSV inventory migration plus thermal printer & barcode scanner setup.',
  },
];

export function getPlanConfig(tier?: string | null): PricingPlanConfig {
  return (
    PRICING_PLANS.find((p) => p.tier === tier) ?? PRICING_PLANS[0]
  );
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

  // Monthly: pct off per month for first 6 months.
  // Annual: 2 months free already (10x monthly), plus pct off first 6 months (6 * monthly * pct/100 * 5/6 -> 5 paid months discounted, or simple 6 months * founder discount = monthly * 6 * (pct/100) wait: let's keep it exact & intuitive).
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

export function buildModulrWhatsAppUrl(text: string): string {
  return `https://wa.me/${MODULR_WHATSAPP_INTL}?text=${encodeURIComponent(text)}`;
}
