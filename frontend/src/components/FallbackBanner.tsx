import type { LiveMode } from "../api";
import { tr } from "../language";

interface Props {
  mode: LiveMode | null;
  unreachable: boolean;
  routeSelected: boolean;
}

/**
 * Fallback mode: when live data is down, say so plainly and point riders at what still
 * works, instead of letting stale dots look like real buses.
 */
export function FallbackBanner({ mode, unreachable, routeSelected }: Props) {
  if (mode !== "down") return null;
  return (
    <div className="fallback" role="alert">
      <strong>
        {unreachable
          ? tr("Can't reach Ya Viene Miami.", "Sin conexión a Ya Viene Miami.")
          : tr("Live bus data is down.", "Sin datos en vivo.")}
      </strong>{" "}
      {unreachable
        ? tr(
            "Check your connection; the map will update when it's back.",
            "Comprueba tu conexión. El mapa se actualizará al volver la señal.",
          )
        : tr(
            "Bus positions may be out of date. ",
            "Las posiciones podrían estar desactualizadas. ",
          ) +
          (routeSelected
            ? tr(
                "Click a stop to see scheduled times and when buses usually arrive.",
                "Toca una parada para ver horarios y llegadas habituales.",
              )
            : tr(
                "Pick a route, then click a stop for scheduled times and usual arrival ranges.",
                "Elige una ruta y toca una parada para ver horarios y llegadas habituales.",
              ))}
    </div>
  );
}
