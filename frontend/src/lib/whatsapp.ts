import Decimal from 'decimal.js';
import {
  formatLKR,
  parseMoney,
  parseQuantity,
  subtractMoney,
} from './money';
import type { Customer, InvoiceResponse, UpcomingOutgoingCheque } from '../types/erp';

/**
 * Formats a Sri Lankan phone number for wa.me deep links.
 * - Strips spaces, dashes, and '+'
 * - Converts local numbers starting with '0' (10 digits, e.g. 0771234567) to 94771234567
 * - Keeps valid 11-digit numbers already starting with '94'
 * - Returns null for empty or invalid inputs
 */
export function formatSriLankanWhatsAppPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[\s\-+]/g, '').trim();
  if (!cleaned || !/^\d+$/.test(cleaned)) {
    return null;
  }

  if (cleaned.startsWith('0')) {
    const converted = `94${cleaned.slice(1)}`;
    return /^94\d{9}$/.test(converted) ? converted : null;
  }

  if (/^94\d{9}$/.test(cleaned)) {
    return cleaned;
  }

  return null;
}

/**
 * Formats a Sri Lankan phone number cleanly for display inside UI buttons
 * (e.g., 94771234567 -> 0771234567), or returns null if invalid/empty.
 */
export function formatWhatsAppDisplayPhone(phone?: string | null): string | null {
  const intl = formatSriLankanWhatsAppPhone(phone);
  if (!intl) return null;
  return `0${intl.slice(2)}`;
}

function isWalkInName(name?: string | null): boolean {
  if (!name) return true;
  const normalized = name.trim().toLowerCase();
  return normalized === '' || normalized === 'walk-in' || normalized === 'walk-in customer';
}

/**
 * Builds a clean plain-text digital receipt message for WhatsApp sharing.
 */
export function buildReceiptWhatsAppText(
  invoice: InvoiceResponse,
  shopName?: string | null
): string {
  const store = shopName?.trim() || 'Modulr Store';
  const lines: string[] = [
    `*${store}*`,
    `Receipt: ${invoice.invoice_number}`,
    `Date: ${new Date(invoice.created_at).toLocaleString()}`,
  ];

  if (!isWalkInName(invoice.customer_name)) {
    lines.push(`Customer: ${invoice.customer_name}`);
  }

  if (invoice.status === 'VOIDED') {
    lines.push('Status: VOIDED');
  }

  lines.push('', '*Items:*');
  for (const item of invoice.items) {
    const qtyStr = parseQuantity(item.qty_in_unit || item.quantity).toString();
    const unitStr = item.unit_name_snapshot ? ` ${item.unit_name_snapshot}` : '';
    lines.push(`${item.product_name} x ${qtyStr}${unitStr} = ${formatLKR(item.line_total)}`);
  }

  const discountDec = parseMoney(invoice.discount);
  const taxDec = parseMoney(invoice.tax_amount);
  const creditDec = parseMoney(invoice.credit_amount);
  const rawChangeDec = subtractMoney(invoice.amount_paid, invoice.total_amount);
  const changeDec = rawChangeDec.isNegative() ? new Decimal(0) : rawChangeDec;

  lines.push('', `Subtotal: ${formatLKR(invoice.subtotal)}`);

  if (discountDec.gt(0)) {
    lines.push(`Discount: - ${formatLKR(discountDec)}`);
  }

  if (invoice.tax_mode !== 'NONE' && taxDec.gt(0)) {
    const inclLabel = invoice.tax_mode === 'INCLUSIVE' ? ' incl.' : '';
    lines.push(
      `${invoice.tax_label || 'Tax'} (${invoice.tax_rate_pct}%${inclLabel}): ${formatLKR(taxDec)}`
    );
  }

  lines.push(`*Grand Total: ${formatLKR(invoice.total_amount)}*`);
  lines.push(`Paid (${invoice.payment_method}): ${formatLKR(invoice.amount_paid)}`);

  if (invoice.payment_method === 'QR' || parseMoney(invoice.qr_paid_amount).gt(0)) {
    lines.push(
      invoice.payment_reference
        ? `Paid by QR (ref ${invoice.payment_reference})`
        : 'Paid by QR (confirmed by cashier)'
    );
  }

  if (changeDec.gt(0)) {
    lines.push(`Change: ${formatLKR(changeDec)}`);
  }

  if (creditDec.gt(0)) {
    lines.push(`Credit Balance: ${formatLKR(creditDec)}`);
  }

  lines.push('', 'Thank you for shopping with us!');
  return lines.join('\n');
}

/**
 * Builds a polite, professional English payment reminder for credit customers.
 */
export function buildCreditReminderWhatsAppText(
  customer: Customer,
  shopName?: string | null
): string {
  const store = shopName?.trim() || 'Modulr Store';
  const balance = formatLKR(customer.total_credit_balance);

  return [
    `Hello ${customer.name},`,
    '',
    `This is a friendly reminder from *${store}* regarding your outstanding credit balance of *${balance}*.`,
    '',
    'Kindly arrange settlement at your earliest convenience. Please ignore this message if you have already settled the payment.',
    '',
    'Thank you,',
    store,
  ].join('\n');
}

/**
 * Builds a clean WhatsApp confirmation / reminder note for an upcoming outgoing supplier PD cheque.
 */
export function buildSupplierChequeAlertWhatsAppText(
  cheque: UpcomingOutgoingCheque,
  shopName?: string | null
): string {
  const store = shopName?.trim() || 'Modulr Store';
  return [
    `Hello ${cheque.supplier_name},`,
    '',
    `This is a cheque due reminder from *${store}* regarding outgoing Cheque *#${cheque.cheque_number}* (${cheque.bank_name}) for *${formatLKR(cheque.amount)}*, maturing on *${cheque.due_date}*.`,
    '',
    'Please feel free to contact us if you need any clarification ahead of clearing.',
    '',
    'Thank you,',
    store,
  ].join('\n');
}

/**
 * Opens a free https://wa.me/ deep link in a new tab with pre-filled text,
 * targeting the formatted Sri Lankan WhatsApp number when valid or opening
 * the WhatsApp contact picker for walk-in / phoneless contacts.
 */
export function openWhatsAppShare(text: string, phone?: string | null): void {
  const formattedPhone = formatSriLankanWhatsAppPhone(phone);
  const encodedText = encodeURIComponent(text);
  const url = formattedPhone
    ? `https://wa.me/${formattedPhone}?text=${encodedText}`
    : `https://wa.me/?text=${encodedText}`;

  window.open(url, '_blank', 'noopener,noreferrer');
}
