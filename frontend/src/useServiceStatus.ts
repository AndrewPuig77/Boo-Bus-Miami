import { useEffect, useState } from "react";

import { fetchStatus, type LiveMode, type StatusResponse } from "./api";
import { onReturn } from "./onReturn";

const POLL_MS = 30_000;
// One failed check is tried again soon: a phone that just woke up may not have signal yet.
const RETRY_MS = 5_000;
const OLD_AFTER_MS = 75_000;

export interface ServiceStatus {
  status: StatusResponse | null;
  unreachable: boolean; // the API itself didn't answer
  old: boolean; // the last answer is too old to go by, as after the device slept
  mode: LiveMode | null; // null until the first answer
}

/** Polls /api/status: feed health and whether the site should be in fallback mode. */
export function useServiceStatus(): ServiceStatus {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [old, setOld] = useState(false);

  useEffect(() => {
    let request = new AbortController();
    let asked = 0;
    let answered = Date.now();
    let failures = 0;

    const load = () => {
      request.abort();
      const { signal } = (request = new AbortController());
      asked = Date.now();
      fetchStatus(signal)
        .then((s) => {
          if (signal.aborted) return;
          answered = Date.now();
          failures = 0;
          setStatus(s);
          setUnreachable(false);
          setOld(false);
        })
        .catch((err: unknown) => {
          if (signal.aborted) return;
          failures += 1;
          if (failures > 1) setUnreachable(true);
          if (!(err instanceof DOMException)) console.warn(err);
        });
    };
    load();
    const stop = onReturn(() => {
      const now = Date.now();
      if (now - answered > OLD_AFTER_MS) setOld(true);
      if (now - asked >= (failures === 1 ? RETRY_MS : POLL_MS)) load();
    });
    return () => {
      stop();
      request.abort();
    };
  }, []);

  const mode = unreachable ? "down" : (status?.mode ?? null);
  return { status, unreachable, old, mode };
}
