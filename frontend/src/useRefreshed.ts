import { useEffect, useState } from "react";

const FIRST_RETRY_MS = 5000;

/** Data that is fetched again every so often. A failed try is repeated soon, then less often. */
export function useRefreshed<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  everyMs: number,
): { data: T | null; failed: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let retry = FIRST_RETRY_MS;
    const load = async () => {
      let wait = everyMs;
      try {
        const next = await fetcher(controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setFailed(false);
        retry = FIRST_RETRY_MS;
      } catch (err) {
        if (controller.signal.aborted) return;
        console.warn(err);
        setFailed(true);
        wait = Math.min(retry, everyMs);
        retry *= 2;
      }
      timer = window.setTimeout(load, wait);
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [fetcher, everyMs]);
  return { data, failed };
}
