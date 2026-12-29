import { tr } from "../language";
import type { ColorMode } from "../lateness";
import type { LegendItem } from "../legend";
import { Caution } from "./Caution";

const COLOR_MODES: { mode: ColorMode; label: string; caption: string }[] = [
  {
    mode: "lateness",
    label: tr("How late", "Retraso"),
    caption: tr("Estimated from each bus's next stop", "Estimación para la próxima parada"),
  },
  {
    mode: "freshness",
    label: tr("Last update", "Actualización"),
    caption: tr(
      "When each bus last sent its position",
      "Última ubicación enviada por cada autobús",
    ),
  },
];

export interface MapKeyProps {
  showOutOfService: boolean;
  onShowOutOfService: (show: boolean) => void;
  incidents: boolean;
  onIncidents: (enabled: boolean) => void;
  colorMode: ColorMode;
  onColorMode: (mode: ColorMode) => void;
  legend: LegendItem[];
}

/** What the dots on the map mean, and what's shown on it. */
export function MapKey({
  showOutOfService,
  onShowOutOfService,
  incidents,
  onIncidents,
  colorMode,
  onColorMode,
  legend,
}: MapKeyProps) {
  return (
    <details className="section" open>
      <summary className="section__title">{tr("Map key", "Leyenda")}</summary>
      <div
        className="segmented"
        role="group"
        aria-label={tr("Color buses by", "Colorear autobuses por")}
      >
        {COLOR_MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            aria-pressed={colorMode === m.mode}
            className="segmented__option"
            onClick={() => onColorMode(m.mode)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <label className="incident-toggle">
        <input
          type="checkbox"
          checked={incidents}
          onChange={(e) => onIncidents(e.target.checked)}
        />
        {tr("Show crashes and roadblocks", "Mostrar choques y bloqueos")}
      </label>
      <div className="legend">
        <span className="field__label">
          {COLOR_MODES.find((m) => m.mode === colorMode)?.caption}
        </span>
        <ul>
          {legend.map((item) => (
            <li key={item.key}>
              <span className="dot" data-shape={item.shape} style={{ background: item.color }} />
              <span>{item.label}</span>
              <span className="legend__count">{item.count}</span>
            </li>
          ))}
          <li>
            <Caution size={16} />
            <span>
              {tr(
                "30 minutes late or more. The next bus may come first.",
                "30 minutos o más de retraso. El siguiente podría llegar antes.",
              )}
            </span>
          </li>
          <li>
            <span className="key-cross" aria-hidden>
              ✕
            </span>
            <span>
              {tr(
                "Bus with a problem. Don't wait for it.",
                "Autobús con problemas. No lo esperes.",
              )}
            </span>
          </li>
        </ul>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={showOutOfService}
          onChange={(e) => onShowOutOfService(e.target.checked)}
        />
        {tr("Show buses not in service", "Mostrar autobuses fuera de servicio")}
      </label>
    </details>
  );
}
