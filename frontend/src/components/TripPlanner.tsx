import {
  clockTime,
  delayText,
  destination,
  tidyName,
  type PlanNote,
  type PlanOption,
  type RideLeg,
} from "../api";
import type { Planner } from "../usePlanner";
import { GradeBadge } from "./GradeBadge";
import { PlaceField } from "./PlaceField";
import { RouteBadge } from "./RouteBadge";

interface Props {
  planner: Planner;
  /** Show the chosen trip on the map (minimizes the panel on phones). */
  onShowOnMap: () => void;
}

// A route that misses at least this share of its trips gets a warning.
const GHOST_WARNING_PCT = 10;
const LATE_WARNING_S = 5 * 60;

export function minutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

/** Metrorail and Metromover by name; buses by their number. */
export function rideBadgeRoute(leg: RideLeg) {
  const name =
    leg.route_type === 0
      ? "Mover"
      : leg.route_type === 1 || leg.route_type === 2
        ? "Metrorail"
        : null;
  return name ? { ...leg.route, short_name: name } : leg.route;
}

/** Which way the ride goes. Rail headsigns are service notes, so trains use their last stop. */
function toward(leg: RideLeg): string {
  if (leg.route_type !== 3 && leg.last_stop) {
    return tidyName(leg.last_stop.replace(/\s+RAIL\s+(NORTH|SOUTH)BOUND$/i, ""));
  }
  return leg.headsign ? destination(leg.headsign) : leg.last_stop ? tidyName(leg.last_stop) : "";
}

function stopName(s: { name: string | null; stop_id: string }): string {
  return s.name ? tidyName(s.name) : `Stop ${s.stop_id}`;
}

const NOTES: Record<PlanNote, string> = {
  walk: "",
  no_stops_near_start: "There are no bus stops within a 12-minute walk of where you're starting.",
  no_stops_near_end: "There are no bus stops within a 12-minute walk of where you're going.",
  no_buses: "No buses can get you there in the next 90 minutes. Try again later.",
  no_schedule: "There's no bus schedule for today.",
};

type Alert = { tone: "good" | "warn"; text: string };

/** What a rider should know before trusting this trip: live state and the route's record. */
function alerts(option: PlanOption): Alert[] {
  const out: Alert[] = [];
  const rides = option.legs.filter((l): l is RideLeg => l.type === "bus");
  const first = rides[0];
  if (first?.live.status === "tracking") {
    const late = first.live.delay_s;
    out.push({
      tone: late !== null && late > LATE_WARNING_S ? "warn" : "good",
      text: `Your ${modeWord(first)} is on the road${late !== null ? `, ${delayText(late)}` : ""}`,
    });
  } else if (first?.live.status === "not_tracking") {
    out.push({
      tone: "warn",
      text: `No ${modeWord(first)} is on the road for this trip yet`,
    });
  }
  for (const r of rides) {
    const label = rideBadgeRoute(r).short_name ?? r.route.route_id;
    const ghost = r.record?.ghost_pct;
    if (ghost != null && ghost >= GHOST_WARNING_PCT) {
      out.push({
        tone: "warn",
        text: `${label} often doesn't show up (${Math.round(ghost)}% of trips)`,
      });
    }
    const running = r.live.route_running_late_s;
    if (running != null && running > LATE_WARNING_S) {
      out.push({
        tone: "warn",
        text: `${label} is running about ${delayText(running)} right now`,
      });
    }
  }
  return out.slice(0, 3);
}

function modeWord(leg: RideLeg): string {
  return leg.route_type === 3 ? "bus" : "train";
}

function OptionSummary({ option }: { option: PlanOption }) {
  const duration = (Date.parse(option.arrive_at) - Date.parse(option.leave_at)) / 1000;
  return (
    <>
      <span className="trip__times">
        <span>
          {clockTime(option.leave_at)} → {clockTime(option.arrive_at)}
        </span>
        <span className="trip__duration">{minutes(duration)}</span>
      </span>
      <span className="trip__chain">
        {option.legs.map((leg, i) => (
          <span key={i} className="trip__link">
            {i > 0 && (
              <span className="trip__sep" aria-hidden>
                ›
              </span>
            )}
            {leg.type === "walk" ? (
              <span className="trip__walk">
                <span aria-hidden>🚶</span>
                <span className="visually-hidden">Walk</span>{" "}
                {Math.max(1, Math.round(leg.duration_s / 60))}
              </span>
            ) : (
              <RouteBadge route={rideBadgeRoute(leg)} />
            )}
          </span>
        ))}
      </span>
    </>
  );
}

function Steps({ option }: { option: PlanOption }) {
  const legs = option.legs;
  return (
    <ol className="steps">
      {legs.map((leg, i) => {
        if (leg.type === "walk") {
          if (leg.duration_s < 30 && leg.to) {
            return (
              <li key={i} className="steps__item steps__item--walk">
                Stay at {stopName(leg.to)}
              </li>
            );
          }
          return (
            <li key={i} className="steps__item steps__item--walk">
              Walk {minutes(leg.duration_s)} to{" "}
              {leg.to ? <strong>{stopName(leg.to)}</strong> : "your destination"}
              {!leg.to && (
                <span className="steps__time"> · arrive {clockTime(option.arrive_at)}</span>
              )}
            </li>
          );
        }
        const record = leg.record;
        return (
          <li key={i} className="steps__item steps__item--ride">
            <div className="steps__ride">
              <RouteBadge route={rideBadgeRoute(leg)} />
              <span>
                toward <strong>{toward(leg)}</strong>
              </span>
              {record && <GradeBadge grade={record.grade} />}
            </div>
            <div>
              Get on at {clockTime(leg.board.at)}
              {leg.live.status === "tracking" && leg.live.delay_s !== null && (
                <span className="steps__live"> · now {delayText(leg.live.delay_s)}</span>
              )}
            </div>
            {leg.live.status === "untracked" && (
              <div className="steps__detail">This route isn't tracked live</div>
            )}
            <div className="steps__detail">
              Ride {leg.stops} {leg.stops === 1 ? "stop" : "stops"}, get off at{" "}
              <strong>{stopName(leg.alight)}</strong> ({clockTime(leg.alight.at)})
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** "Where to?": trips from here (or anywhere) to a place, best first, as steps in order. */
export function TripPlanner({ planner, onShowOnMap }: Props) {
  const { from, setFrom, to, setTo, setPicking, state, selected, setSelected, refresh } = planner;

  return (
    <section className="planner" aria-label="Plan a trip">
      <PlaceField
        label="From"
        placeholder="Starting address or place"
        value={from}
        onChange={(e) => setFrom(e ?? { kind: "me" })}
        allowMe
        onPickOnMap={() => setPicking("from")}
      />
      <PlaceField
        label="To"
        placeholder="Where to? Address or place"
        value={to}
        onChange={setTo}
        allowMe={false}
        onPickOnMap={() => setPicking("to")}
      />

      {state.status === "locating" && <p className="planner__status">Finding your location…</p>}
      {state.status === "loading" && <p className="planner__status">Finding buses…</p>}
      {state.status === "error" && (
        <p className="planner__status planner__status--error" role="alert">
          {state.message}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            Try again
          </button>
        </p>
      )}
      {state.status === "done" && state.savedAt !== undefined && (
        <p className="planner__status planner__status--error" role="status">
          No connection. This is the trip saved at{" "}
          {clockTime(new Date(state.savedAt).toISOString())}, without live bus info.{" "}
          <button type="button" className="link-button" onClick={refresh}>
            Try again
          </button>
        </p>
      )}
      {state.status === "done" && state.plan.note === "walk" && (
        <p className="planner__status">
          It's only about {minutes(state.plan.walk_only_s)} on foot, so walking is quicker than
          waiting for a bus.
        </p>
      )}
      {state.status === "done" && state.plan.note && state.plan.note !== "walk" && (
        <p className="planner__status">{NOTES[state.plan.note]}</p>
      )}

      {state.status === "done" && state.plan.options.length > 0 && (
        <>
          <ul className="trips" aria-label="Trip options">
            {state.plan.options.map((option, i) => {
              const open = selected === i;
              const notes = alerts(option);
              return (
                <li key={i} className={`trip ${open ? "trip--open" : ""}`}>
                  <button
                    type="button"
                    className="trip__head"
                    aria-expanded={open}
                    onClick={() => setSelected(open ? null : i)}
                  >
                    <OptionSummary option={option} />
                    {notes.map((n) => (
                      <span key={n.text} className={`trip__alert trip__alert--${n.tone}`}>
                        {n.text}
                      </span>
                    ))}
                  </button>
                  {open && (
                    <div className="trip__body">
                      <Steps option={option} />
                      <button type="button" className="trip__map" onClick={onShowOnMap}>
                        Show on map
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="planner__footer">
            Leaving now · times from the schedule ·{" "}
            <button type="button" className="link-button" onClick={refresh}>
              Refresh
            </button>{" "}
            ·{" "}
            <button type="button" className="link-button" onClick={() => setTo(null)}>
              Clear trip
            </button>
          </p>
        </>
      )}
    </section>
  );
}
