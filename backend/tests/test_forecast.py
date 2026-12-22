from datetime import UTC, datetime, timedelta

from app.api.forecast import Forecast, peer_delay
from app.api.road_events import Report, nearby
from app.backtest import evaluate

NOW = datetime(2026, 12, 7, 15, tzinfo=UTC)


def sample(trip, i):
    return dict(
        trip_id=trip,
        stop_sequence=i,
        stop_id=str(i),
        dest=str(i + 1),
        scheduled_at=NOW,
        actual=120,
        scheduled=60,
    )


def test_chronological_backtest():
    training = [sample(t, i) for t in range(8) for i in range(5)]
    later = [sample(9, i) for i in range(5)]
    for row in later:
        row["scheduled_at"] += timedelta(days=1)
    report = evaluate([(1, training), (2, later)])
    assert report["matched"] == 1
    assert report["schedule_mae_s"] == 300
    assert report["forecast_mae_s"] == 150


def test_peer_congestion_and_history():
    forecast = Forecast()
    forecast.model.learn([sample(t, 0) for t in range(8)])
    rows = [dict(vehicle_id=i, trip_id=i, actual=165, at_stop=NOW) for i in range(3)]
    assert peer_delay(rows[:2], 0, 0, 90, NOW) == 0
    assert peer_delay(rows, 0, 0, 90, NOW + timedelta(minutes=16)) == 0
    assert peer_delay(rows[:2] * 3, 0, 0, 90, NOW) == 0
    forecast.peers[("0", "1")] = rows
    leg = dict(
        _segments=[("0", NOW), ("1", NOW + timedelta(seconds=60))],
        route_type=3,
        trip_id=0,
        live={"vehicle_id": 0},
        path=[],
        board={"at": NOW},
        alight={"at": NOW + timedelta(seconds=180)},
    )
    forecast.apply(leg, NOW)
    assert leg["forecast"] == dict(adjustment_s=105, traffic_s=75, segments=1, incident=None)
    assert "_segments" not in leg


def test_road_events():
    parser = Report()
    cells = [
        "Vehicle Crash",
        "12/07/2026 09:45:00",
        "",
        "",
        "<a>MIAMI-DADE</a>",
        "US1",
        "NO ROADBLOCK",
        "25.75",
        "-80.2",
    ]
    parser.feed("<tr>" + "".join(f"<td>{v}</td>" for v in cells) + "</tr>")
    route = [[25.749, -80.2], [25.751, -80.2]]
    assert nearby(parser.events, route, NOW) == "crash"
    assert nearby(parser.events, route, NOW + timedelta(hours=3)) is None
    assert nearby(parser.events, [[25.75, -80.24], [25.75, -80.25]], NOW) is None


def test_lane_status_does_not_exaggerate_unknown_blockage():
    for detail, blocked in [
        ("ROADBLOCK CENTER LANE", True),
        ("LEFT LANE CLOSED", True),
        ("UNK ROADBLOCK", False),
        ("NO ROADBLOCK", False),
        ("", False),
        ("ROADWAY CLEAR", None),
    ]:
        report = Report()
        cells = [
            "Vehicle Crash",
            "12/07/2026 09:45:00",
            "",
            "",
            "MIAMI-DADE",
            "NW 58TH ST",
            detail,
            "25.75",
            "-80.2",
        ]
        report.feed("<tr>" + "".join(f"<td>{v}</td>" for v in cells) + "</tr>")
        if blocked is None:
            assert not report.events
        else:
            (event,) = report.events
            assert (
                event.blocked is blocked and event.detail == detail and event.road == "NW 58TH ST"
            )
