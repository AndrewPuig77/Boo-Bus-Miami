import { tr } from "../language";

/** What to do while a place is being chosen on the map. */
export function PickBanner({
  picking,
  onCancel,
}: {
  picking: "from" | "to";
  onCancel: () => void;
}) {
  return (
    <div className="pick-banner" role="status">
      <span>
        {picking === "from"
          ? tr(
              "Tap where you're starting, or tap the bus you're on",
              "Toca tu origen, o toca el autobús en el que vas",
            )
          : tr("Tap the map to set where you're going", "Toca el mapa para elegir tu destino")}
      </span>
      <button type="button" onClick={onCancel}>
        {tr("Cancel", "Cancelar")}
      </button>
    </div>
  );
}
