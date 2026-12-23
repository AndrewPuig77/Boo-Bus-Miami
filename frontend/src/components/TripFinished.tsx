import { useEffect, useRef } from "react";

import { tidyName } from "../api";
import { tr } from "../language";
import { ArrivedBus } from "./BooBus";

/** The rider is there. The trip stays until they close it, in case the GPS was wrong. */
export function TripFinished({
  hidden,
  place,
  onDone,
  onBack,
}: {
  hidden: boolean;
  place?: string;
  onDone: () => void;
  onBack: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!hidden) title.current?.focus({ preventScroll: true });
  }, [hidden]);
  if (hidden) return null;
  return (
    <div className="guide-spot">
      <section className="guide guide--done">
        <div className="guide__step">
          <h2 ref={title} tabIndex={-1}>
            {tr("You made it!", "¡Llegaste!")}
          </h2>
          {place && <span>{tidyName(place)}</span>}
          <ArrivedBus />
        </div>
        <div className="guide__buttons">
          <button type="button" onClick={onBack}>
            {tr("Not there yet", "Aún no llego")}
          </button>
          <button type="button" className="guide__next" onClick={onDone}>
            {tr("Done", "Listo")}
          </button>
        </div>
      </section>
    </div>
  );
}
