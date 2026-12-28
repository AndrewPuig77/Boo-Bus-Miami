/**
 * When bus positions were last fetched, in ms: the later of what the last status check said and
 * the newest positions received since, which arrive more often. Null until either is known.
 */
export function lastUpdate(lastOk: string | null | undefined, fetchedAt: number | null) {
  const checked = lastOk ? Date.parse(lastOk) : NaN;
  if (Number.isNaN(checked)) return fetchedAt;
  return Math.max(checked, fetchedAt ?? checked);
}
