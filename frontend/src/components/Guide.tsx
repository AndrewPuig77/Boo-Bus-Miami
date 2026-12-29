import { useEffect, useRef, useState } from "react";

import { fetchDepartures, type RideLeg, type Vehicle } from "../api";
import { capital } from "../format";
import {
  arrival,
  markedFill,
  nextRide,
  probablyLeft,
  stopMarks,
  type Arrival,
  type GuideStep,
  type Passed,
} from "../guide";
import { tr } from "../language";
import { delay, type Pace } from "../ranking";
import type { Share } from "../useShare";
import { useWalks, walkKey } from "../walks";
import { Arriving, waitWords, type Wait } from "./Arriving";
import { useGhosts } from "./GhostTag";
import { GuideMini } from "./GuideMini";
import { stepWords, theRide, troubleWith } from "./guideWords";
import { ShareIcon, sharingWords } from "./ShareRide";

export const WALK_COLOR = "#1d6ff2";
const rideColor = (r: RideLeg) => `#${r.route.color ?? "334155"}`;

const CHECK_MS = 60_000;

/** Whether the bus about to be taken has been canceled since the trip was planned. */
function useCanceled(ride: RideLeg | undefined): boolean {
  const [canceled, setCanceled] = useState(false);
  const stop = ride?.board.stop_id;
  const trip = ride?.trip_id;
  useEffect(() => {
    setCanceled(false);
    if (!stop) return;
    const controller = new AbortController();
    const check = () => {
      if (document.hidden) return;
      fetchDepartures(stop, undefined, controller.signal)
        .then(({ departures }) =>
          setCanceled(departures.some((d) => d.trip_id === trip && d.live.status === "canceled")),
        )
        // No signal: keep what was last known.
        .catch(() => {});
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      controller.abort();
    };
  }, [stop, trip]);
  return canceled;
}

// A bus first seen nearer than this starts with some of the bar already filled.
const BAR_M = 2500;

/**
 * How full the bar is. It follows the bus's own position; with no position it follows the
 * clock, from when the rider started waiting until the bus is due.
 */
function useProgress() {
  const first = useRef<{
    trip: string;
    at: number;
    away?: number;
    done: number;
    mark?: number;
    from?: Passed;
  } | null>(null);
  return (ride: RideLeg, where: Arrival, leaves: number, now: number) => {
    const trip = ride.trip_id;
    if (first.current?.trip !== trip) first.current = { trip, at: now, done: 0 };
    const start = first.current;
    let done: number;
    let lost = false;
    let marks = 0;
    if (where.kind === "coming" || where.kind === "arriving") {
      start.away ??= Math.max(BAR_M, where.away);
      done = Math.min(1, Math.max(0, 1 - where.away / start.away));
      if (where.stops !== null) {
        marks = stopMarks(ride.board.sequence);
        const mark = Math.min(where.stops, marks + 1);
        if (!start.from || start.mark !== mark) {
          start.mark = mark;
          start.from = { stops: where.stops, away: where.away };
        }
        done = markedFill(marks, where.stops, where.away, start.from);
      }
      if (where.kind === "arriving") done = 1;
      start.done = done;
    } else {
      lost = start.away !== undefined;
      done = leaves > start.at ? (now - start.at) / (leaves - start.at) : 1;
      // It got at least as far as it was last seen.
      done = Math.min(1, Math.max(start.done, done));
    }
    return { done, lost, marks };
  };
}

/** Always on screen while a ride is shared, so it's never on without the rider knowing. */
export const SharingButton = ({ share, onClick }: { share: Share; onClick?: () => void }) => (
  <button type="button" className="sharing" disabled={share.stopping} onClick={onClick}>
    <i className={share.locating ? "sharing__dot sharing__dot--place" : "sharing__dot"} />
    <span>{sharingWords(share)}</span>
    {!share.stopping && <b>{tr("Change", "Cambiar")}</b>}
  </button>
);

/** The step to do now, in words, over the map. */
export function Guide({
  hidden,
  pace,
  steps,
  index,
  now,
  bus,
  arrive,
  stopsLeft,
  onStep,
  onEnd,
  onArrive,
  share,
  onShare,
}: {
  /** Something is covering the map. The wait goes on, so it stays mounted. */
  hidden: boolean;
  pace: Pace;
  steps: GuideStep[];
  index: number;
  /** The server's clock, in ms. */
  now: number;
  /** The bus to get on now, if it's on the map. */
  bus?: Vehicle;
  /** When the trip ends, in ms. */
  arrive: number;
  /** Live, for a bus the rider said they're on. */
  stopsLeft?: number;
  onStep: (index: number) => void;
  onEnd: () => void;
  /** The rider says they're there: the trip is done. */
  onArrive: () => void;
  share: Share;
  /** Opens the sheet to share this ride, or to stop. Missing when it can't be shared. */
  onShare?: () => void;
}) {
  const step = steps[index];
  const walks = useWalks(step.kind === "walk" ? [step] : []);
  const walkPath = step.kind === "walk" ? walks.get(walkKey(step)) : undefined;
  const [small, setSmall] = useState(false);
  const [moved, setMoved] = useState({ x: 0, y: 0 });
  const spot = useRef<HTMLDivElement>(null);
  const resized = useRef(false);
  const resize = (next: boolean) => {
    resized.current = true;
    setSmall(next);
    setMoved({ x: 0, y: 0 });
  };
  useEffect(() => {
    // The button pressed is gone, so keyboards and screen readers go on from its counterpart.
    if (resized.current)
      spot.current
        ?.querySelector<HTMLElement>(".guide-mini, .guide__shrink")
        ?.focus({ preventScroll: true });
  }, [small]);
  const progress = useProgress();
  const last = index === steps.length - 1;
  const coming = nextRide(steps, index);
  const canceled = useCanceled(coming);
  const ghosts = useGhosts();
  const reason = coming && ghosts.byTrip.get(coming.trip_id);
  const leaves = coming ? Date.parse(coming.board.at) + delay(coming) * 1000 : 0;
  const boarding = step.kind === "board" ? step.ride : null;
  const where = boarding && arrival(boarding.board, bus, leaves, now);
  // Where the bus really is beats when it was due.
  const gone =
    where && where.kind !== "unseen" ? where.kind === "passed" : probablyLeft(leaves, now);
  const stopped = !!coming && ghosts.notMoving.has(coming.trip_id);
  const comes = !canceled && reason !== "unconfirmed" && where?.kind !== "passed";
  const wait: Wait | undefined =
    boarding && where && where.kind !== "passed" && comes
      ? {
          ride: boarding,
          where,
          leaves,
          now,
          stuck: stopped || reason === "stopped",
          ...progress(boarding, where, leaves, now),
        }
      : undefined;
  const trouble = coming && troubleWith({ canceled, reason, stopped, gone, boarding: !!boarding });
  const { title, detail } = stepWords(step, { path: walkPath, pace, arrive, stopsLeft });
  const color = step.kind === "walk" ? WALK_COLOR : rideColor(step.ride);
  if (hidden) return <div className="guide-spot" />;
  if (small) {
    const about = trouble?.short ? coming : wait?.ride;
    const text = about ? capital(theRide(about)) : title;
    return (
      <div className="guide-spot" ref={spot}>
        <GuideMini
          time={trouble?.short ?? (wait && waitWords(wait).time)}
          text={text}
          color={color}
          warning={!!trouble}
          moved={moved}
          onMove={setMoved}
          onOpen={() => resize(false)}
        />
        <span className="visually-hidden" aria-live="polite">
          {[trouble?.short, text].filter(Boolean).join(": ")}
        </span>
      </div>
    );
  }
  return (
    <div className="guide-spot" ref={spot}>
      <section
        className={`guide ${step.kind === "walk" ? "guide--walk" : ""}`}
        style={{ borderTopColor: color }}
        aria-label={tr("Trip guide", "Guía del viaje")}
      >
        <div className="guide__top">
          <span>
            {tr("Step", "Paso")} {index + 1} {tr("of", "de")} {steps.length}
          </span>
          {onShare && !share.link && !share.stopping && (
            <button type="button" className="guide__share" onClick={onShare}>
              <ShareIcon />
              <span>{tr("Share", "Compartir")}</span>
            </button>
          )}
          <button
            type="button"
            className="guide__shrink"
            aria-label={tr("Minimize", "Minimizar")}
            title={tr("Minimize", "Minimizar")}
            onClick={() => resize(true)}
          >
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.6" />
            </svg>
          </button>
          <button type="button" onClick={onEnd}>
            {tr("End guide", "Terminar guía")}
          </button>
        </div>
        {(share.link || share.stopping) && <SharingButton share={share} onClick={onShare} />}
        <div className="guide__step" aria-live="polite">
          {wait ? (
            <Arriving {...wait} />
          ) : (
            <>
              <strong>{title}</strong>
              <span>{detail}</span>
            </>
          )}
          {coming && trouble && (
            <p className="guide__warning">
              <b>{capital(theRide(coming))}:</b> {trouble.full}{" "}
              {tr("End the guide to see other trips.", "Termina la guía para ver otros viajes.")}
            </p>
          )}
        </div>
        <div className="guide__buttons">
          <button type="button" disabled={index === 0} onClick={() => onStep(index - 1)}>
            ‹ {tr("Back", "Atrás")}
          </button>
          <button
            type="button"
            className="guide__next"
            onClick={() => (last ? onArrive() : onStep(index + 1))}
          >
            {last
              ? tr("I'm here", "Ya llegué")
              : step.kind === "board"
                ? tr("I'm on it ›", "Ya subí ›")
                : step.kind === "ride"
                  ? tr("I got off ›", "Ya bajé ›")
                  : tr("Next ›", "Siguiente ›")}
          </button>
        </div>
      </section>
    </div>
  );
}
