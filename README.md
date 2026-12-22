# Boo Bus Miami

[![CI](https://github.com/AndrewPuig77/ghost-bus-miami/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewPuig77/ghost-bus-miami/actions/workflows/ci.yml)

> See where your bus is, how late it is, and how often it actually shows up.

A live map of every Miami-Dade bus that also keeps a record of what actually happened. Every
GPS ping is stored, and that history is used to measure reliability: **no-shows** (scheduled trips
with no reported cancellation and no GPS trace), lateness, bunching, and arrival estimates with honest
ranges instead of a single minute.

**Live:** https://andrew-puig-ideapad-flex-5-16iau7.tail036940.ts.net

**Status:** complete. The site is self-hosted on a home server (an Ubuntu laptop running the
Docker Compose stack, published over HTTPS with Tailscale Funnel), collecting data 24/7.
See [docs/self-hosting.md](docs/self-hosting.md).

## Demo

Recorded on December 14, 2026, running locally against real Miami-Dade data
([MP4 version](docs/demo/ghost-bus-miami-demo.mp4)):

![Boo Bus Miami demo](docs/demo/ghost-bus-miami-demo.gif)

1. The live map: about 400 buses, each colored by how late it is, with the key in the bottom bar.
2. How the day's buses actually did: of 2,258 trips checked, 93% showed up, 5% were no-shows and
   2% were canceled.
3. The trip planner, from FIU to Bayside Marketplace: the 11, then the 100, step by step, with
   each route's grade, then drawn on the map.
4. A route's report card: Route 208 gets an F, with 19% of its trips never showing up.
5. A stop's upcoming buses, each with the range it usually arrives in and how often it never came.
6. Every route's grade, worst first.
7. Fallback mode. For the recording, the live data outage is simulated in the browser.

| Trip planner on a phone | Arrival ranges at a stop | Dark mode |
|---|---|---|
| ![A planned trip on a phone](docs/demo/09-phone-trip.png) | ![Upcoming buses at a stop with arrival ranges](docs/demo/06-arrival-ranges.png) | ![The live map in dark mode on a phone](docs/demo/10-phone-dark.png) |

## Features

- **Live map.** Every bus, updated over a WebSocket as new positions arrive
- **Live lateness.** Each bus is colored by how late it is right now, or by how old its GPS fix is
- **Route view.** Search routes by number or place, star favorites, and share a link to any route
- **No-show detection.** Scheduled trips that were never canceled and never appeared
- **Lateness and bunching**, measured at every stop from the GPS history
- **Route report cards.** A letter grade per route, with on-time rates by hour
- **Arrival ranges.** "Usually 7:44–7:53", from how that bus has actually run
- **Fallback mode.** When live data is down, the site says so and leans on the schedule and history
- **Bus details.** Click a bus to see which way it's heading, how late it is, its next stop, its route drawn on the map, and how that trip usually does
- **Trip planner.** Type where you're going (or tap the map) and get the buses that take you there, with at most one transfer, as steps in order. Each trip warns you if its bus isn't on the road yet, its route is running late, or it often doesn't show up
- **Longer walks.** When no trip is close enough, the planner checks up to an hour of walking and says how long it would be before you choose it. Only real walking paths count, so it never sends you across the water
- **Already on a bus.** Start a trip from the bus or train you're riding: find it by location, pick it from its route, or tap it on the map. The planner says where to get off, or lets you choose, and keeps up as the bus moves. Your location stays on your phone while it looks for your bus
- **Near me.** Shows where you are and the stops within a 10-minute walk, with their next buses
- **Phones and dark mode.** The panel minimizes to a bar on small screens, and the site follows the device's dark mode
- **Problem buses in plain words.** A bus that hasn't moved in 30 minutes ("Not moving 30+ min"), or is that late ("Very late"), is flagged at stops, on routes and in trips, however good its record
- **Early warning.** A bus stopped mid-route for 15 minutes is shown as "Not moving". The limit comes from saved history: after 10 minutes, nearly half were moving again within 5 more
- **Commute alerts.** A browser notification if your bus is canceled, no bus is tracking it or it stops moving
- **Works on a weak signal.** The site still opens with no connection, showing the last buses loaded and your saved trip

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
  before the last stop is followed for a few more minutes.
- **Report card grade:** the average of "trips that showed up" and "stops on time" (A ≥ 90,
  F < 60), shown once a route has 20 judged trips.
- **Arrival ranges:** the 10th to 90th percentile of past arrivals at that stop, for the same
  route and direction, on the same kind of day, within an hour of the same time.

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
- **CI:** GitHub Actions runs lint, tests against a real PostGIS database, a frontend
  type-check and image builds on every pull request; `main` only accepts changes that pass.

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

This is an independent project. It is not affiliated with or endorsed by Miami-Dade County,
Miami-Dade Transit, or Swiftly.

## Journey estimates and verification

The planner refreshes every 30 seconds while visible. The mobile list supports swipes and
arrow buttons. When a trip is removed, the app no longer offers its directions.
A red X flags an individual departure after 30 minutes stopped or late. A GPS gap alone
does not establish a breakdown. The live map and planner share these warnings.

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
