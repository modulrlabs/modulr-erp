import { create } from 'zustand';

export type ToastKind = 'error' | 'warning' | 'success' | 'info';

export interface AppToast {
  id: string;
  kind: ToastKind;
  title: string;
  message: string;
  createdAt: number;
}

interface ToastState {
  toasts: AppToast[];
  showToast: (input: { kind?: ToastKind; title: string; message: string }) => void;
  dismissToast: (id: string) => void;
  clearAll: () => void;
}

const DEDUPE_WINDOW_MS = 4000;
let lastKey = '';
let lastShownAt = 0;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  showToast: ({ kind = 'info', title, message }) => {
    const now = Date.now();
    const dedupeKey = `${kind}|${title}|${message}`;
    if (dedupeKey === lastKey && now - lastShownAt < DEDUPE_WINDOW_MS) {
      return;
    }
    lastKey = dedupeKey;
    lastShownAt = now;

    const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, title, message, createdAt: now }],
    }));
  },
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
  clearAll: () => set({ toasts: [] }),
}));
