import { useEffect, useMemo, useRef, useState } from "react";

import { fetchPlaces, type LatLon, type Place } from "./api";
import { tr } from "./language";
import { catalog, combine, matches, miles } from "./placeSearch";
import { locate } from "./usePlanner";

type Search =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; query: string; results: Place[] }
  | { status: "error" };

const MIN_LETTERS = 3;
const PAGE = 250;
// With this many local matches, asking the address service would add nothing.
const PLENTY = 20;

/** Places matching what's typed. Local ones as you type; the address service only when asked. */
export function usePlaceSearch({
  text,
  active,
  origin,
  useLocation,
}: {
  text: string;
  active: boolean;
  /** Sort by distance from here. */
  origin?: LatLon;
  /** Without an origin, sort by distance from the rider. */
  useLocation: boolean;
}) {
  const [search, setSearch] = useState<Search>({ status: "idle" });
  const [local, setLocal] = useState<Place[]>([]);
  const [limit, setLimit] = useState(PAGE);
  const [gps, setGps] = useState<LatLon>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const query = text.trim();
  const long = query.length >= MIN_LETTERS;

  const wantLocation = useLocation && !origin && active && long;
  useEffect(() => {
    if (!wantLocation || gps) return;
    let wanted = true;
    locate()
      .then((p) => {
        if (wanted) setGps(p);
      })
      .catch(() => {});
    return () => {
      wanted = false;
    };
  }, [wantLocation, gps]);

  useEffect(() => {
    if (!active || !long) return;
    let wanted = true;
    const timer = setTimeout(() => {
      void catalog().then((data) => {
        if (wanted) setLocal(matches(data, query, tr("Near ", "Cerca de ")));
      });
    }, 160);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [active, query]);

  const anchor = origin ?? gps;
  const all = useMemo(
    () => combine(local, search.status === "done" ? search.results : [], anchor),
    [local, search, anchor],
  );
  const shown = useMemo(() => all.slice(0, limit), [all, limit]);

  return {
    query,
    /** Enough is typed to look something up. */
    long,
    search,
    shown,
    hidden: all.length - shown.length,
    showMore: () => setLimit(limit + PAGE),
    distance: (p: Place) => (anchor ? miles(anchor, p).toFixed(1) + tr(" miles", " millas") : null),
    reset: () => {
      request.current?.abort();
      setLocal([]);
      setLimit(PAGE);
      setSearch({ status: "idle" });
    },
    /** Asks the address service. Returns false when the local matches are plenty. */
    submit: () => {
      if (!long) return true;
      if (local.length >= PLENTY) return false;
      request.current?.abort();
      const controller = (request.current = new AbortController());
      setSearch({ status: "searching" });
      fetchPlaces(query, controller.signal).then(
        (results) => {
          if (!controller.signal.aborted) setSearch({ status: "done", query, results });
        },
        () => {
          if (!controller.signal.aborted) setSearch({ status: "error" });
        },
      );
      return true;
    },
  };
}
export type PlaceSearch = ReturnType<typeof usePlaceSearch>;
