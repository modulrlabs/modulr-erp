import { useEffect, useRef } from 'react';

export interface UseBarcodeScannerOptions {
  /** Callback invoked when a rapid keyboard-wedge scan completes with Enter. */
  onScan: (barcode: string) => void;
  /** Enable/disable the global listener (e.g., disable while a modal is open). */
  enabled?: boolean;
  /** Minimum barcode length required to trigger onScan (default: 4). */
  minLength?: number;
  /** Maximum milliseconds allowed between consecutive keystrokes (default: 50ms). */
  maxIntervalMs?: number;
}

const MODIFIER_KEYS = new Set([
  'Shift',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

/**
 * Listens for USB/Bluetooth HID keyboard-wedge barcode scanners at the window level.
 * Captures rapid sequential printable keystrokes (< maxIntervalMs between keys) ending
 * with Enter, without interfering with normal typing inside form inputs or textareas.
 */
export function useBarcodeScanner({
  onScan,
  enabled = true,
  minLength = 4,
  maxIntervalMs = 50,
}: UseBarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  const bufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      // Never intercept keystrokes inside inputs, textareas, selects, or editable areas
      if (isEditableElement(e.target)) {
        bufferRef.current = '';
        lastKeyTimeRef.current = 0;
        return;
      }

      if (MODIFIER_KEYS.has(e.key)) {
        return;
      }

      const now = performance.now();

      if (e.key === 'Enter') {
        const elapsed = now - lastKeyTimeRef.current;
        const code = bufferRef.current.trim();
        bufferRef.current = '';
        lastKeyTimeRef.current = 0;

        if (code.length >= minLength && elapsed <= maxIntervalMs) {
          e.preventDefault();
          onScanRef.current(code);
        }
        return;
      }

      if (e.key.length === 1) {
        const withinThreshold =
          lastKeyTimeRef.current > 0 && now - lastKeyTimeRef.current < maxIntervalMs;
        bufferRef.current = withinThreshold ? bufferRef.current + e.key : e.key;
        lastKeyTimeRef.current = now;
        return;
      }

      // Any other control/navigation key breaks the scan sequence
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, maxIntervalMs, minLength]);
}
