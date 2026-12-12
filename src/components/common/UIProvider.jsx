import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-react';
import { useUIStore } from '../../store/uiStore';

const TOAST_STYLES = {
  success: {
    container: 'bg-white border-green-200 text-gray-800',
    iconWrap: 'bg-green-50 text-green-600',
    Icon: CheckCircle2
  },
  error: {
    container: 'bg-white border-red-200 text-gray-800',
    iconWrap: 'bg-red-50 text-red-600',
    Icon: AlertCircle
  },
  warning: {
    container: 'bg-white border-amber-200 text-gray-800',
    iconWrap: 'bg-amber-50 text-amber-600',
    Icon: AlertTriangle
  },
  info: {
    container: 'bg-white border-blue-200 text-gray-800',
    iconWrap: 'bg-blue-50 text-[#3B4ED8]',
    Icon: Info
  }
};

export default function UIProvider() {
  const toasts = useUIStore((state) => state.toasts);
  const removeToast = useUIStore((state) => state.removeToast);
  const confirmState = useUIStore((state) => state.confirmState);
  const closeConfirm = useUIStore((state) => state.closeConfirm);

  return (
    <>
      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-4 left-4 right-4 sm:left-auto sm:right-5 sm:w-96 z-[100] flex flex-col gap-2.5 pointer-events-none"
        >
          {toasts.map((item) => {
            const style = TOAST_STYLES[item.type] || TOAST_STYLES.info;
            const Icon = style.Icon;
            return (
              <div
                key={item.id}
                className={`pointer-events-auto flex items-start gap-3 p-3.5 rounded-2xl border shadow-lg backdrop-blur-sm animate-in fade-in slide-in-from-top-2 duration-200 ${style.container}`}
              >
                <div className={`p-1.5 rounded-xl shrink-0 mt-0.5 ${style.iconWrap}`}>
                  <Icon size={18} />
                </div>
                <div className="flex-1 min-w-0">
                  {item.title && (
                    <p className="text-xs font-black uppercase tracking-wider text-gray-700 mb-0.5">
                      {item.title}
                    </p>
                  )}
                  <p className="text-sm font-semibold text-gray-700 leading-snug break-words">
                    {item.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => removeToast(item.id)}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg transition-colors shrink-0"
                  aria-label="Cerrar notificación"
                >
                  <X size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Confirm Modal */}
      {confirmState && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => closeConfirm(false)}
        >
          <div
            className="bg-white rounded-3xl w-full max-w-sm shadow-2xl border border-gray-100 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-start gap-3.5">
                <div
                  className={`p-2.5 rounded-2xl shrink-0 ${
                    confirmState.variant === 'danger'
                      ? 'bg-red-50 text-red-600'
                      : confirmState.variant === 'success'
                        ? 'bg-green-50 text-green-600'
                        : 'bg-blue-50 text-[#3B4ED8]'
                  }`}
                >
                  {confirmState.variant === 'danger' ? (
                    <AlertTriangle size={22} />
                  ) : confirmState.variant === 'success' ? (
                    <CheckCircle2 size={22} />
                  ) : (
                    <Info size={22} />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-black text-gray-800 leading-tight">
                    {confirmState.title}
                  </h3>
                  <p className="text-sm text-gray-600 font-medium mt-1.5 leading-relaxed whitespace-pre-line">
                    {confirmState.message}
                  </p>
                </div>
              </div>

              <div className="flex gap-2.5 mt-6">
                <button
                  type="button"
                  onClick={() => closeConfirm(false)}
                  className="flex-1 py-3 px-4 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-sm transition-colors active:scale-95"
                >
                  {confirmState.cancelText}
                </button>
                <button
                  type="button"
                  onClick={() => closeConfirm(true)}
                  className={`flex-1 py-3 px-4 rounded-xl text-white font-bold text-sm shadow-sm transition-colors active:scale-95 ${
                    confirmState.variant === 'danger'
                      ? 'bg-red-600 hover:bg-red-700'
                      : confirmState.variant === 'success'
                        ? 'bg-green-600 hover:bg-green-700'
                        : 'bg-[#3B4ED8] hover:bg-[#24338F]'
                  }`}
                >
                  {confirmState.confirmText}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
