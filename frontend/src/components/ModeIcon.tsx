import { escapeHtml } from "../format";
import { cautionHtml } from "./Caution";

// The front of a bus and of a train: different at a glance, wherever a route is named.
const BUS =
  "M5 18V5Q5 3 8 3H16Q19 3 19 5V18H5ZM5 6H19M5 13H19M8 15.5H10M14 15.5H16M7 18V21H9V18M15 18V21H17V18M2 7V11M22 7V11";
const TRAIN =
  "M5 14V6Q5 2 12 2T19 6V14Q19 17 16 17H8Q5 17 5 14ZM5 10H19M12 4V10M8 13H10M14 13H16M9 17L4 23M15 17L20 23M7 20H17";

export const isTrain = (type?: number | null) => type === 0 || type === 1 || type === 2;

/** Subway or elevated: labelled by its line's name rather than a number. */
export const isMetrorail = (type?: number | null) => type === 1 || type === 2;

export function ModeIcon({ train, size = 21 }: { train: boolean; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={train ? TRAIN : BUS} />
    </svg>
  );
}

/** The same icon with the route's number, as HTML for a map marker. */
export function markerHtml(
  train: boolean,
  label: string,
  color: string,
  extra = "",
  veryLate = false,
) {
  const path = train ? TRAIN : BUS;
  return (
    `<span class="vehicle ${train ? "vehicle--train" : ""} ${extra}" style="--vehicle:${escapeHtml(color)}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>` +
    `${label && `<b>${escapeHtml(label)}</b>`}${veryLate ? cautionHtml : ""}</span>`
  );
}
