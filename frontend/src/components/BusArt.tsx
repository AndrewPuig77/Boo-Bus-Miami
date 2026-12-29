// The little bus in the app's happy moments. Drawn still for people who turn off motion.

import type { CSSProperties } from "react";

const Wheel = ({ x }: { x: number }) => (
  <g className="bus-art__wheel">
    <circle cx={x} cy="34" r="6" fill="#123444" stroke="#e6fffa" strokeWidth="1.6" />
    <path
      d={`M${x} 30.5v7M${x - 3.5} 34h7`}
      stroke="#c8e7e2"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </g>
);

const Bus = () => (
  <>
    <g className="bus-art__body">
      <rect className="bus-art__edge" x="2" y="2" width="58" height="31" rx="9" />
      <path d="M3 24.5h56" stroke="#65dfc6" strokeWidth="2.4" />
      <g fill="#e6fffa">
        <rect x="8" y="8" width="10" height="11" rx="3" />
        <rect x="21" y="8" width="10" height="11" rx="3" />
        <path d="M36 8h14q6 0 6 6v5H36q-2 0-2-2v-7q0-2 2-2z" />
      </g>
      <g fill="#123444">
        <circle cx="45" cy="13" r="1.5" />
        <circle cx="51.5" cy="13" r="1.5" />
      </g>
      <path
        d="M46 16q2.3 2 4.6 0"
        fill="none"
        stroke="#123444"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <rect x="55" y="26" width="5" height="3.5" rx="1.5" fill="#ffe294" />
    </g>
    <Wheel x={16} />
    <Wheel x={47} />
  </>
);

/** While trips are being found: the road goes by under the bus. */
export const RollingBus = () => (
  <svg className="bus-art bus-art--rolling" viewBox="0 0 300 70" aria-hidden="true">
    <path
      className="bus-art__road"
      d="M6 62H642"
      strokeWidth="4"
      strokeDasharray=".1 12"
      strokeLinecap="round"
    />
    <g className="bus-art__sign">
      <path d="M0 60V32" strokeWidth="3" strokeLinecap="round" />
      <rect x="-8" y="18" width="16" height="15" rx="4" />
    </g>
    <g transform="translate(119 20)">
      <Bus />
    </g>
  </svg>
);

/** Waiting at the stop, when there's nothing to find. */
export const ParkedBus = () => (
  <svg className="bus-art bus-art--parked" viewBox="0 0 300 64" aria-hidden="true">
    <path className="bus-art__ground" d="M60 60H240" strokeWidth="3" strokeLinecap="round" />
    <g transform="translate(119 19)">
      <Bus />
    </g>
  </svg>
);

// Where each piece of confetti flies to, and its color.
const CONFETTI: [number, number, string][] = [
  [-40, -5, "#15988b"],
  [-64, -17, "#ed9661"],
  [-42, -18, "#9788e7"],
  [-22, -14, "#dca732"],
  [-31, -32, "#15988b"],
  [-14, -26, "#ed9661"],
  [-8, -38, "#9788e7"],
  [4, -22, "#dca732"],
  [18, -32, "#15988b"],
  [36, -37, "#ed9661"],
  [23, -15, "#9788e7"],
  [52, -23, "#dca732"],
  [44, -12, "#15988b"],
  [66, -8, "#ed9661"],
];

/** The trip is over: the bus pulls up, the pin gets its check, and confetti flies. */
export const ArrivedBus = () => (
  <svg className="bus-art bus-art--arrived" viewBox="0 0 300 92" aria-hidden="true">
    <path className="bus-art__ground" d="M9 79H291" strokeWidth="3" strokeLinecap="round" />
    {CONFETTI.map(([x, y, color], i) => (
      <g key={i} transform="translate(222 40)">
        <rect
          className="bus-art__confetti"
          x="-2"
          y="-4"
          width="4.6"
          height={i % 3 ? 9 : 5}
          rx="1.5"
          fill={color}
          style={
            { "--x": `${x}px`, "--y": `${y}px`, "--r": `${i % 2 ? -200 : 200}deg` } as CSSProperties
          }
        />
      </g>
    ))}
    <g transform="translate(222 77)">
      <g className="bus-art__pin">
        <path className="bus-art__edge" d="M0 0C-5-9-17-17-17-29a17 17 0 0 1 34 0C17-17 5-9 0 0z" />
        <circle cy="-29" r="11" fill="#e6fffa" />
        <path
          className="bus-art__check"
          pathLength="1"
          d="M-5.5-29l4 4.2 7.3-8"
          fill="none"
          stroke="#0f766e"
          strokeWidth="3.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </g>
    <g transform="translate(118 38)">
      <g className="bus-art__drive">
        <Bus />
      </g>
    </g>
  </svg>
);
