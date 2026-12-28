import assert from "node:assert/strict";
import { test } from "node:test";

import { lastUpdate } from "../src/lastUpdate.ts";

const CHECK = "2030-01-01T12:00:00Z";
const at = (seconds) => Date.parse(CHECK) + seconds * 1000;

test("new bus positions count as an update before the next status check", () => {
  assert.equal(lastUpdate(CHECK, at(15)), at(15));
  // A check that knows of a later fetch, when no bus had moved, wins.
  assert.equal(lastUpdate(CHECK, at(-15)), at(0));
});
test("either source alone is enough, and neither means no update yet", () => {
  assert.equal(lastUpdate(CHECK, null), at(0));
  assert.equal(lastUpdate(null, at(5)), at(5));
  assert.equal(lastUpdate("not a date", at(5)), at(5));
  assert.equal(lastUpdate(undefined, null), null);
});
