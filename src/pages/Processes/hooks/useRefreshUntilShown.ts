import { useCallback, useEffect, useRef } from 'react';

// How long to wait before reading the table again, and how many times at most
const RETRY_DELAY_MS = 500;
const MAX_RETRIES = 10;

interface PendingChange<T> {
  isShown: (rows: T[]) => boolean;
  retriesLeft: number;
}

/**
 * Refreshes a table until the rows it reads show a change the user just made.
 *
 * Every node of a cluster answers reads from its own copy of the data, which
 * applies a change a moment after the partition leader answered the request
 * that made it. The first read after a change may still show the rows as they
 * were, so the table is read again until they show it, a few times at most.
 */
export const useRefreshUntilShown = <T>(refresh: () => void) => {
  const pendingRef = useRef<PendingChange<T> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(retryTimerRef.current), []);

  /** Refreshes the table; given isShown, again until the rows it reads satisfy it. */
  const refreshUntilShown = useCallback(
    (isShown?: (rows: T[]) => boolean) => {
      clearTimeout(retryTimerRef.current);
      pendingRef.current = isShown ? { isShown, retriesLeft: MAX_RETRIES } : null;
      refresh();
    },
    [refresh]
  );

  /** To be called with the rows of every page the table reads. */
  const onRowsRead = useCallback(
    (rows: T[]) => {
      const pending = pendingRef.current;
      if (!pending) return;
      // A read the table makes meanwhile, such as a manual refresh, can show
      // the change before a retry is due: that retry could read a node which
      // lags behind and bring the old rows back, so it is cancelled.
      clearTimeout(retryTimerRef.current);
      if (pending.isShown(rows) || pending.retriesLeft === 0) {
        pendingRef.current = null;
        return;
      }
      pending.retriesLeft -= 1;
      retryTimerRef.current = setTimeout(refresh, RETRY_DELAY_MS);
    },
    [refresh]
  );

  return { refreshUntilShown, onRowsRead };
};
