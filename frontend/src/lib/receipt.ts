export type ReceiptWidth = '80mm' | '58mm';

const RECEIPT_WIDTH_STORAGE_KEY = 'modulr_receipt_width';

export function getStoredReceiptWidth(): ReceiptWidth {
  try {
    const saved = localStorage.getItem(RECEIPT_WIDTH_STORAGE_KEY);
    return saved === '58mm' ? '58mm' : '80mm';
  } catch {
    return '80mm';
  }
}

export function setStoredReceiptWidth(width: ReceiptWidth): void {
  try {
    localStorage.setItem(RECEIPT_WIDTH_STORAGE_KEY, width);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
