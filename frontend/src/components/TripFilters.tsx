import { tr } from "../language";
import type { Pace } from "../ranking";
import type { Planner } from "../usePlanner";

/** Which vehicles, and whether they must take a wheelchair. */
export function AccessChoices({ planner }: { planner: Planner }) {
  const p = planner.preferences;
  return (
    <fieldset className="journey access-choices">
      <legend>{tr("Transit & accessibility", "Transporte y accesibilidad")}</legend>
      {(["bus", "metro"] as const).map((mode) => (
        <label key={mode}>
          <input
            type="checkbox"
            checked={p.transit === mode}
            onChange={(e) =>
              planner.changePreferences({ ...p, transit: e.target.checked ? mode : "all" })
            }
          />
          {mode === "bus"
            ? tr("Buses only", "Solo autobuses")
            : tr("Metrorail only", "Solo Metrorail")}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={p.accessible}
          onChange={(e) => planner.changePreferences({ ...p, accessible: e.target.checked })}
        />
        {tr("Wheelchair access", "Acceso en silla de ruedas")}
      </label>
      {p.accessible && (
        <small>
          {tr(
            "Only vehicles and stops marked accessible. Walking paths and elevator service are unverified.",
            "Solo vehículos y paradas marcados como accesibles. No se verifican los caminos ni el servicio de ascensores.",
          )}
        </small>
      )}
    </fieldset>
  );
}

export function TripControls({ planner }: { planner: Planner }) {
  const p = planner.preferences;
  const change = planner.changePreferences;
  return (
    <fieldset className="journey">
      <legend>{tr("Trip preferences", "Preferencias de viaje")}</legend>
      <label>
        <input
          type="checkbox"
          checked={p.walk > 0}
          onChange={(e) => change({ ...p, walk: e.target.checked ? 15 : 0, night: false })}
        />
        {tr("Allow walking", "Permitir caminar")}
      </label>
      {p.walk > 0 && (
        <>
          <label>
            {tr("Total walk limit", "Máximo a pie")}
            <select value={p.walk} onChange={(e) => change({ ...p, walk: Number(e.target.value) })}>
              {[5, 10, 15, 20, 25, 30, 35, 45, 60].map((n) => (
                <option key={n} value={n}>
                  {n} min
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr("Walking speed", "Velocidad al caminar")}
            <select value={p.pace} onChange={(e) => change({ ...p, pace: e.target.value as Pace })}>
              <option value="slow">{tr("Slow", "Lenta")}</option>
              <option value="normal">{tr("Normal", "Normal")}</option>
              <option value="fast">{tr("Fast", "Rápida")}</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={p.night}
              onChange={(e) => change({ ...p, night: e.target.checked, priority: "reliable" })}
            />
            {tr("Traveling at night", "Viajo de noche")}
          </label>
          <small>
            {tr(
              "Shows the most reliable trips first, then the ones with less walking.",
              "Muestra primero los viajes más confiables y luego los que piden caminar menos.",
            )}
          </small>
          {p.night && (
            <small>
              {tr(
                "Check crossings and lighting before leaving. Street names identify stops only. Lighting is unverified.",
                "Revisa los cruces y la iluminación antes de salir. Los nombres de calles solo identifican paradas. Iluminación sin verificar.",
              )}
            </small>
          )}
        </>
      )}
      {p.walk === 0 && (
        <small>
          {tr(
            "Only stops at your exact endpoints and same-location transfers.",
            "Solo paradas en los puntos elegidos y conexiones en el mismo lugar.",
          )}
        </small>
      )}
      <label>
        <input
          type="checkbox"
          checked={p.roomy}
          onChange={(e) => change({ ...p, roomy: e.target.checked })}
        />
        {tr("More time to change buses", "Más tiempo para cambiar de autobús")}
      </label>
      <small>
        {tr(
          "Skips rushed connections. Trips may take longer.",
          "Evita las conexiones apuradas. El viaje puede tardar más.",
        )}
      </small>
    </fieldset>
  );
}
