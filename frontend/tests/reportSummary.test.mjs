import assert from "node:assert/strict";
import { test } from "node:test";

import { dayHours, extremes, verdict } from "../src/reportSummary.ts";

const report = (showed_up_pct, on_time_pct, grade = "C") => ({ grade, showed_up_pct, on_time_pct });
const hour = (hour, on_time_pct, judged = 50) => ({ hour, on_time_pct, judged, missed_pct: 0 });

test("a report card's sentence follows showing up first, then being on time", () => {
  assert.equal(verdict(report(96, 54)), "late");
  assert.equal(verdict(report(97, 60)), "mixed");
  assert.equal(verdict(report(98, 80, "B")), "good");
  // Being on time doesn't make up for one trip in ten that never comes.
  assert.equal(verdict(report(90, 95, "A")), "misses");
});
test("too few checked trips give no verdict", () => {
  assert.equal(verdict(report(100, 100, null)), "unknown");
  assert.equal(verdict(report(100, null)), "unknown");
});
test("the hours run from 4 AM and leave out those without data", () => {
  const hours = [hour(0, 60), hour(3, 60), hour(4, 60), hour(12, null), hour(23, 60)];
  assert.deepEqual(
    dayHours(hours).map((h) => h.hour),
    [4, 23, 0, 3],
  );
});
test("a worst hour is named only when it clearly differs and has enough trips", () => {
  const found = extremes([hour(5, 69), hour(9, 60), hour(15, 48), hour(2, 5, 19)]);
  assert.equal(found.best.hour, 5);
  assert.equal(found.worst.hour, 15);
  assert.equal(extremes([hour(5, 60), hour(15, 51)]), null);
  assert.equal(extremes([hour(5, 60)]), null);
  assert.equal(extremes([]), null);
});
