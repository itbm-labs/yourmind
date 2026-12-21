import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../state/errors';

/** Shows one short message at a time at the bottom of the window. */
export function useToast() {
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const showError = useCallback(
    (err: unknown, fallback: string) => showToast(errorMessage(err, fallback)),
    [showToast],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  return { toast, showToast, showError };
}

export type Toasts = ReturnType<typeof useToast>;
