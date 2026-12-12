import { create } from 'zustand';

let nextToastId = 1;

export const useUIStore = create((set, get) => ({
  toasts: [],
  confirmState: null,

  addToast: ({ type = 'info', title = '', message = '', duration = 4000 }) => {
    const id = nextToastId++;
    const item = { id, type, title, message };
    set((state) => ({
      toasts: [...state.toasts.slice(-3), item]
    }));

    if (duration > 0 && typeof setTimeout === 'function') {
      setTimeout(() => {
        get().removeToast(id);
      }, duration);
    }
    return id;
  },

  removeToast: (id) => {
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id)
    }));
  },

  openConfirm: (options) => {
    return new Promise((resolve) => {
      const prev = get().confirmState;
      if (prev && typeof prev.resolve === 'function') {
        prev.resolve(false);
      }
      set({
        confirmState: {
          title: options?.title || 'Confirmar acción',
          message: options?.message || '',
          confirmText: options?.confirmText || 'Confirmar',
          cancelText: options?.cancelText || 'Cancelar',
          variant: options?.variant || 'primary', // 'primary' | 'danger' | 'success'
          resolve
        }
      });
    });
  },

  closeConfirm: (accepted) => {
    const current = get().confirmState;
    set({ confirmState: null });
    if (current && typeof current.resolve === 'function') {
      current.resolve(Boolean(accepted));
    }
  }
}));

export const toast = {
  success: (message, title = '') =>
    useUIStore.getState().addToast({ type: 'success', title, message }),
  error: (message, title = '') =>
    useUIStore.getState().addToast({ type: 'error', title, message, duration: 5000 }),
  warning: (message, title = '') =>
    useUIStore.getState().addToast({ type: 'warning', title, message, duration: 4500 }),
  info: (message, title = '') =>
    useUIStore.getState().addToast({ type: 'info', title, message })
};

export const confirmDialog = (options) => {
  if (typeof options === 'string') {
    return useUIStore.getState().openConfirm({ message: options });
  }
  return useUIStore.getState().openConfirm(options);
};
