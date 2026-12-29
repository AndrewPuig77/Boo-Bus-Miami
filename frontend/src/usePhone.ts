import { useEffect, useState } from "react";

// Narrow screens, and phones held sideways (short screens).
const PHONE = "(max-width: 600px), (max-height: 500px)";

export const isPhone = () => matchMedia(PHONE).matches;

/** Whether the phone layout is on, kept up to date as the screen turns or resizes. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(isPhone);
  useEffect(() => {
    const query = matchMedia(PHONE);
    const update = () => setPhone(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return phone;
}
