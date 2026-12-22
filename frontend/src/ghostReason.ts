import type { GhostReason } from "./api";
import { tr } from "./language";

export function ghostReason(reason: GhostReason) {
  if (reason === "stopped")
    return tr("No movement for 30+ minutes", "Sin movimiento durante 30 min o más");
  if (reason === "late")
    return tr("At least 30 minutes late", "Retraso de 30 min o más");
  return tr("Service has not been confirmed again", "Aún no se confirma la reanudación del servicio");
}
