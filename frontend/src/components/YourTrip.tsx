import type { PlanOption } from "../api";
import { toward } from "../format";
import { tr } from "../language";
import { endpointName, type Planner } from "../usePlanner";
import type { LiveBuses } from "./BusPicker";
import { Shortcuts } from "./HomeAndWork";
import { OnBoard } from "./OnBoard";
import { PlaceField } from "./PlaceField";

/** Where the trip starts and ends, and the boxes to choose both. */
export function YourTrip({
  planner,
  buses,
  shown,
  editing,
  setEditing,
  onReset,
  onEditingFrom,
}: {
  planner: Planner;
  buses: LiveBuses;
  /** The trip on screen. */
  shown?: PlanOption;
  /** The rider is changing where the trip starts or ends. */
  editing: boolean;
  setEditing: (editing: boolean) => void;
  onReset: () => void;
  onEditingFrom: (editing: boolean) => void;
}) {
  const { from, setFrom, to, setTo, setPicking, state, updating } = planner;
  const found = state.status === "done" ? state : null;
  const bus = found?.plan.bus;

  return (
    <section className="card">
      <h2>
        {tr("Your trip", "Tu viaje")}
        {updating && <small role="status"> {tr("Updating…", "Actualizando…")}</small>}
      </h2>
      {to && !editing && state.status !== "error" ? (
        <div className="your-trip">
          <span>
            <strong>
              {endpointName(from.kind === "bus" && bus ? { ...from, toward: toward(bus) } : from)}
            </strong>
            <br />
            {tr("to", "a")} <strong>{endpointName(to)}</strong>
          </span>
          {from.kind === "bus" && bus && !found.savedAt && (
            <OnBoard key={from.trip_id} planner={planner} from={from} bus={bus} option={shown} />
          )}
          <span className="card__pair">
            <button type="button" className="big-button" onClick={() => setEditing(true)}>
              {tr("Change", "Cambiar")}
            </button>
            <button type="button" className="big-button" onClick={onReset}>
              ✕ {tr("Exit trip", "Salir")}
            </button>
          </span>
        </div>
      ) : (
        <>
          <PlaceField
            label={tr("From", "Origen")}
            placeholder={tr("Address or place", "Dirección o lugar")}
            value={from}
            onChange={(e) => setFrom(e ?? { kind: "me" })}
            allowMe
            onPickOnMap={() => setPicking("from")}
            buses={buses}
            onEditing={onEditingFrom}
          />
          <PlaceField
            label={tr("To", "Destino")}
            placeholder={tr("Address or place", "Dirección o lugar")}
            origin={from.kind === "me" ? found?.from : from}
            value={to}
            onChange={setTo}
            allowMe={false}
            onPickOnMap={() => setPicking("to")}
          />
          {!to && <Shortcuts planner={planner} />}
          {editing && (
            <button type="button" className="big-button" onClick={() => setEditing(false)}>
              {tr("Done", "Listo")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
