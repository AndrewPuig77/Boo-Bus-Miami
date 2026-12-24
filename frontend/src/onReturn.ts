const CHECK_MS = 5000;

/**
 * Runs `check` every few seconds, and at once when someone comes back to the page.
 *
 * A sleeping phone or computer stops timers and silently kills connections, so whatever
 * keeps live data coming has to look at the clock again on return.
 */
export function onReturn(check: () => void): () => void {
  const visible = () => {
    if (!document.hidden) check();
  };
  const timer = window.setInterval(check, CHECK_MS);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("pageshow", check);
  window.addEventListener("online", check);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("pageshow", check);
    window.removeEventListener("online", check);
  };
}
