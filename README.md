# Ya Viene Miami

[![CI](https://github.com/AndrewPuig77/Ya-Viene-Miami/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewPuig77/Ya-Viene-Miami/actions/workflows/ci.yml)

> See where your bus is, how late it is, and how often it actually shows up. Then follow your
> trip step by step, from your door to where you're going.

"Ya viene" is Spanish for "it's coming".

A live map of Miami-Dade's buses and trains, made for phones, that also keeps a record of what
actually happened. Every GPS ping is stored, and that history is used to measure reliability:
**no-shows** (scheduled trips that were never canceled and never seen running), lateness, bunching, and
arrival estimates with honest ranges instead of a single minute.

**Live:** https://andrew-puig-ideapad-flex-5-16iau7.tail036940.ts.net

**Status:** complete. The site is self-hosted on a home server (an Ubuntu laptop running the
Docker Compose stack, published over HTTPS with Tailscale Funnel), collecting data 24/7.
See [docs/self-hosting.md](docs/self-hosting.md).

## Demo

Recorded on December 28, 2026, with real Miami-Dade buses
([MP4 version](docs/demo/ya-viene-miami-demo.mp4), sharper):

![Ya Viene Miami demo](docs/demo/ya-viene-miami-demo.gif)

1. The live map, each bus colored by how late it is, then one bus's details.
2. A trip to Dadeland Mall: the most reliable one first. Another one below it has a warning that
   it often doesn't come.
3. The trip guide: walk, bus 11, Metrorail, walk. The rider's movement is simulated for the
   recording.
4. Starting from a bus you're already on. The map zooms to it.
5. A stop's buses, each with its next times, then the range each usually arrives in.
6. Whether a route can be counted on, the numbers behind it, and every route's grade.
7. Settings: text size, colors and language.

| Trip guide | The bus you're on | Usual arrival times | Route report card | Spanish, dark, larger text |
|---|---|---|---|---|
| ![One step of the trip guide, riding bus 11](docs/demo/trip-guide.png) | ![The map zoomed to the chosen bus, with a ring around it](docs/demo/your-bus.png) | ![Upcoming buses at a stop with arrival ranges](docs/demo/arrival-ranges.png) | ![Route 11's report card: grade C, shows up, but often not on time](docs/demo/reports.png) | ![The trip guide in Spanish with dark colors](docs/demo/spanish-dark.png) |

## Features

**Getting there**

- **Trip planner.** Type where you're going, or tap the map. The most reliable trip comes first, with
  up to three transfers, and each trip shows the one warning that matters most: a tight transfer, a
  crash nearby, a route that often doesn't show up. When missing a bus would mean a long wait, the
  directions say when the next one comes. You can put the earliest arrival, less walking
  or fewer transfers first instead, or ask for wheelchair-accessible trips
- **Trip guide.** The whole trip, one step at a time: walk, get on, ride, get off. The map zooms to
  each step, and walks and each ride have their own color. With location on, it moves to the next step by
  itself
- **Share my ride.** Send a private link so someone can follow your bus and see when you'll arrive, with
  nothing to install. It keeps working with your phone locked. You can add your live location too, and the
  link ends by itself after the trip
- **Already on a bus.** Start a trip from the bus or train you're riding: find it by location, pick it
  from its route, or tap it on the map. The map zooms to it so you can check it's yours, and the planner
  says where to get off and counts down the stops
- **Real walking paths.** Walks follow sidewalks and crossings. When no trip is close enough, the planner
  checks up to an hour of walking and says how long it would be before you choose it

**Right now**

- **Live map.** Every bus and train, updated over a WebSocket and colored by how late it is
- **Problem buses in plain words.** A yellow caution sign marks a bus 30 or more minutes late. A red ✕
  marks one that hasn't moved in 30 minutes, or had a problem and may not come. Stops, routes and trips
  show the same warnings
- **Early warning.** A bus stopped mid-route for 15 minutes is shown as "Not moving". The limit comes
  from saved history: after 10 minutes, nearly half were moving again within 5 more
- **Bus details.** Tap a bus to see where it's going, its next stop, how late it is, and how often that
  trip shows up
- **Near me.** The stops within a 10-minute walk. Each bus is listed once with its next three times, and
  a stop you use often can be saved
- **Commute alerts.** A notification if your bus is canceled, no bus is tracking it, or it stops moving

**How reliable it is**

- **No-show detection.** Scheduled trips that were never canceled and never appeared
- **Arrival ranges.** "Usually arrives 3:26–3:36", from how that bus has actually run
- **Route report cards.** A letter grade and a plain answer, such as "Shows up, but often not on time",
  with the numbers behind it one tap away, including how it does at each hour of the day

**Made for everyone**

- **Easy to read.** Three text sizes, light or dark colors, and English or Spanish
- **Saved places.** Home, Work, stops and favorite routes, kept on your device with no account
- **Works on a weak signal.** The site opens with no connection, showing the last buses loaded and your
  saved trip. When live data is down, it says so and leans on the schedule and history

## How it works

```mermaid
flowchart LR
    S[Swiftly GTFS-realtime<br/>vehicle positions, trip updates] -->|poll 15s / 30s| W[Ingestion worker]
    G[Miami-Dade static GTFS<br/>schedule] -->|daily| W
    W --> P[(Postgres + PostGIS<br/>full history)]
    W --> R[(Redis<br/>latest positions, pub/sub)]
    R --> A[FastAPI<br/>REST + WebSocket]
    P --> A
    P <--> J[Jobs<br/>detection every 5 min<br/>alerts every minute]
    R --> J
    J -->|Web Push| N[Riders' browsers]
    A --> C[Caddy] --> B[React + Leaflet map]
```

- **Ingestion worker** (Python, asyncio): polls vehicle positions every 15s and trip updates
  every 30s. Every request shares one rolling budget that stays under the provider's rate
  limit; failures back off exponentially and a `429` pauses everything. Each poll is logged.
- **History** (Postgres + PostGIS): pings go into daily partitions; each static schedule is
  stored as its own version (identified by its SHA-256), so old history still joins to the
  schedule that was in effect at the time.
- **Live path** (Redis): the worker writes each bus's latest position and publishes what moved.
  The API holds one subscription and fans it out to every browser, dropping any client that
  falls behind instead of letting it slow the others.
- **Map** (React, TypeScript, Leaflet): a snapshot on connect, then streamed updates.
  Ages are measured against the server's clock, so a wrong device clock can't make data look
  fresher than it is.
- **Jobs**: every 5 minutes, judge each trip that ended over an hour ago; every minute, check
  riders' saved buses and send push notifications.

### How reliability is measured

Each finished trip gets one outcome:

| Outcome | Meaning |
|---|---|
| completed | Seen at at least half its stops |
| partial | Seen at some stops, then lost |
| canceled | Announced as canceled by the agency, and never seen |
| **ghost** | Scheduled, never announced as canceled, never seen |
| no_data | Our own collection had a gap during the trip, so it isn't judged |

- **When a bus reached each stop:** pings and stops are both placed along the route's path as
  "metres from the start" (linear referencing), and the time the bus passed each stop is
  interpolated between pings. Pings may only move forward a plausible distance, so loops and
  GPS noise can't jump a bus around. A stop counts as **on time** from 1 minute early to 5
  minutes late.
- **Bunching:** a bus arriving less than a quarter of the scheduled gap behind the one ahead,
  for 3 or more stops in a row.
- **Fairness checks**, each found in the real data: routes the live feed never tracks (city
  trolleys in the county schedule) are left out instead of counted as no-shows; a bus running a
  trip without announcing it still gets credit; a bus that switches to its next trip just
  before the last stop is followed for a few more minutes; a bus that reports its next trip while
  still finishing the one before is only judged once it leaves the first stop.
- **Report card grade:** the average of "trips that showed up" and "stops on time" (A ≥ 90,
  F < 60), shown once a route has 20 judged trips.
- **Arrival ranges:** the 10th to 90th percentile of past arrivals at that stop, for the same
  route and direction, on the same kind of day, within an hour of the same time.

### Journey estimates

The planner refreshes every 30 seconds while visible. When a trip is removed, the app no longer
offers its directions. While the trip guide is on, the trip is held still instead: planning again from
a moving bus would drop it. Its delays and warnings still come from the live data, and the next stop is
checked every minute for a cancellation.

A yellow caution sign flags a departure 30 or more minutes late, and a red ✕ one that has been
stopped for 30 minutes. A GPS gap alone does not establish a breakdown. The live
map and planner share these warnings.

The API learns consecutive stop-to-stop travel times from GPS-derived arrivals over the
previous 21 service dates. Ordered stop pairs approximate road segments. Each weekday or
weekend group uses three-hour local time windows and at least five observations.
The estimate averages observations with eight schedule-weighted samples. The API refreshes
the model every six hours. During startup, uncovered segments use scheduled travel times.

Every minute the API checks recent vehicle positions. At least two other vehicles must
have traversed the same stop pair during the past 15 minutes. The median must exceed the
baseline by at least 35% and 30 seconds. Slowdowns affect the next 30 minutes of travel.
The frontend adds the predicted change to alighting times and checks transfer feasibility.
Delay at boarding is applied once. A rail leg keeps its existing timing.

Docker Compose enables TRAFFIC_REPORTS by default. Set it to false to disable external
requests. Standalone API users can enable it with TRAFFIC_REPORTS=true. The app polls
the [Florida Highway Patrol report](https://trafficincidents.flhsmv.gov/SmartWebClient/CadView.aspx)
every three minutes without transmitting trip coordinates. It flags Miami-Dade incidents
reported within two hours and 125 meters of a line connecting stops at most 1.2 km apart.
A nearby incident alone adds no delay. Missing reports and changes to the public HTML
format can limit coverage.

Run `docker compose exec api python -m app.backtest` to compare the model against
scheduled travel time on the latest 21 service dates containing the end of the archive.
The evaluation trains only on earlier dates and tests non-overlapping groups of five
consecutive segments. The two mean absolute errors in seconds use the same groups with
at least one modeled segment. This measures travel time after boarding and excludes live
traffic, missed transfers, and the walk to the destination.

### Engineering notes

- **Rate limits as a hard constraint:** a rolling-window budget (150 of the 180 allowed
  requests per 15 minutes) is enforced in one place for every request.
- **Bulk loading:** the ~1M-row schedule loads through `COPY` into staging tables in a single
  transaction; a new version becomes active only once it has loaded completely.
- **Data quality:** pings with impossible timestamps or `(0, 0)` positions are dropped, a
  repeated GPS timestamp is stored once, and canceled trips keep when they were first seen
  canceled.
- **Bounded storage:** the last 11 whole months of history are kept (raw pings are about
  0.5 GB a day). On the 1st of each month the oldest month is removed: ping days and
  monthly arrival partitions are dropped whole, which is instant and frees the disk at once.
- **Never blaming the agency for our outages:** if the worker missed more than 5 minutes of
  polls during a trip, the trip is `no_data`, not `ghost`.
- **Push alerts without accounts:** a browser is identified by its push endpoint, which only
  travels in request bodies. Endpoints are limited to the real push services, so the server
  can't be pointed at internal addresses.
- **Self-hosted:** the same Compose stack runs on a home laptop. Tailscale Funnel gives it a
  public HTTPS address without opening router ports or exposing the home IP; Postgres, Redis
  and the API listen only on localhost, and every service restarts on its own after a reboot.
- **Location stays on the phone:** the trip guide and "find my bus" compare positions in the
  browser. Planning a trip or listing nearby stops does send the starting point to the server, and
  so does sharing your live location, which is off unless you turn it on for that trip.
- **Shared rides forget themselves:** a link holds a 128-bit random id, and changing or stopping it
  takes a second secret that stays on the rider's phone. Both travel in request bodies or after the
  `#`, so they stay out of server logs. The ride lives only in Redis with an expiry, and only the
  latest location is kept. The page never says where the rider got on, and says so when it isn't sure.
- **Protected:** each address has a request limit, with lower ones on costly endpoints, so one
  visitor or script can't slow the site down for everyone.
- **CI:** GitHub Actions runs lint, tests against a real PostGIS database, the
  frontend's type-check and tests, and image builds on every pull request; `main` only accepts changes that pass.

## Tech stack

- **Backend:** Python 3.13, FastAPI, asyncio, psycopg 3, Alembic
- **Data:** PostgreSQL 17 + PostGIS, Redis
- **Frontend:** React, TypeScript, Vite, Leaflet
- **Infrastructure:** Docker Compose, Caddy, Tailscale Funnel, GitHub Actions

## Data and attribution

- Real-time vehicle positions and trip updates: [Swiftly](https://www.goswift.ly/) GTFS-realtime
  API.
- Schedule: [Miami-Dade Transit](https://www.miamidade.gov/global/transportation/home.page)
  public GTFS feed.
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- Place search: [Nominatim](https://nominatim.org/), with OpenStreetMap data. Searches run
  only when submitted, at most one a second, and are cached, as its
  [usage policy](https://operations.osmfoundation.org/policies/nominatim/) asks.
- Walking paths: [OSRM](https://routing.openstreetmap.de/about.html) run by FOSSGIS, with OpenStreetMap
  data.

Any license or permission given for this repository covers only its own code, not Swiftly's data.
That data belongs to Swiftly, is subject to its terms, and isn't included here. Running the project
needs your own Swiftly API key. Tests use made-up data.

## Copyright

© 2026 Andrew Puig. All rights reserved. This code is public to read, but it is not open source:
copying, reusing or hosting it needs written permission. See [LICENSE](LICENSE).

Outside software and data keep their own licenses. The notices for the parts included in the website
are in [third-party-licenses.txt](frontend/public/third-party-licenses.txt).

To ask for permission, or if you think something here uses your work without permission,
[open an issue](https://github.com/AndrewPuig77/Ya-Viene-Miami/issues).

This is an independent project. It is not affiliated with or endorsed by Miami-Dade County,
Miami-Dade Transit, or Swiftly.
