"""Walk-forward evaluation. Run python -m app.backtest with DATABASE_URL."""

import json
import statistics
from datetime import timedelta

import psycopg
from psycopg.rows import dict_row

from app.api.forecast import HISTORY, Model, key
from app.config import get_settings


def evaluate(days):
    model = Model()
    before = []
    after = []
    covered = 0
    observations = 0
    dates = []
    for day, rows in days:
        window = []
        samples = len(after)
        for row in rows:
            if window and (
                row["trip_id"] != window[-1]["trip_id"]
                or row["stop_sequence"] != window[-1]["stop_sequence"] + 1
            ):
                window = []
            window.append(row)
            if len(window) != 5:
                continue
            estimates = [
                model.estimate(key(r["stop_id"], r["dest"], r["scheduled_at"]), r["scheduled"])
                for r in window
            ]
            total = sum(r["scheduled"] for r in window)
            actual = sum(r["actual"] for r in window)
            observations += 1
            if any(used for _, used in estimates):
                covered += 1
                prediction = max(0.75 * total, min(2 * total, sum(v for v, _ in estimates)))
                before.append(abs(total - actual))
                after.append(abs(round(prediction) - actual))
            window = []
        if rows:
            dates.append([str(day), len(rows), len(after) - samples])
        model.learn(rows)
    return dict(
        dates=dates,
        windows=observations,
        matched=covered,
        schedule_mae_s=round(statistics.mean(before), 2) if before else None,
        forecast_mae_s=round(statistics.mean(after), 2) if after else None,
    )


def main():
    with psycopg.connect(get_settings().psycopg_dsn, row_factory=dict_row) as conn:
        end = conn.execute("select max(service_date) as day from stop_arrivals").fetchone()["day"]
        if not end:
            raise SystemExit("No observed stops")
        dates = [end - timedelta(days=i) for i in range(20, -1, -1)]
        print(json.dumps(evaluate((d, conn.execute(HISTORY, (d,)).fetchall()) for d in dates)))


if __name__ == "__main__":
    main()
