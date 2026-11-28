import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface NativeDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}

/**
 * Native HTML <dialog> modal following modern-web-guidance:
 * - Uses showModal() for top-layer rendering, inert background, focus containment, and Esc dismissal.
 * - No redundant role="dialog" or aria-modal.
 */
export function NativeDialog({
  open,
  onClose,
  title,
  children,
  maxWidthClass = 'max-w-lg',
}: NativeDialogProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handleClose = () => {
      el.returnValue = '';
      onClose();
    };
    el.addEventListener('close', handleClose);
    return () => el.removeEventListener('close', handleClose);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`m-auto w-[calc(100%-2rem)] ${maxWidthClass} rounded-2xl bg-white p-0 text-[#17221B] shadow-xl border border-stone-200`}
    >
      <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
        <h1 id={titleId} className="text-lg font-semibold text-[#17221B]">
          {title}
        </h1>
        <button
          type="button"
          onClick={() => ref.current?.close()}
          aria-label={t('close')}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#64748B] hover:bg-stone-100 hover:text-[#17221B] focus-visible:outline-2 focus-visible:outline-[#15803D]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="p-5 max-h-[80vh] overflow-y-auto">{children}</div>
    </dialog>
  );
}
