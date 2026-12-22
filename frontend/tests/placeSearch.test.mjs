// node --experimental-strip-types --test tests/placeSearch.test.mjs
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { combine, indexPlaces, matches, miles } from "../src/placeSearch.ts";

const index = indexPlaces([
  ["Publix", "1 Main St", "Miami", 25.8, -80.2, "supermarket"],
  ["Publix", "2 Main St", "~Doral", 25.81, -80.3, "supermarket"],
  ["Publix", "3 Main St", "Hialeah", 25.82, -80.28, "supermarket"],
  ["Publix Liquors", "1 Main St", "Miami", 25.8, -80.2, "alcohol"],
  ["Joe's", "4 Main St", "Miami", 25.77, -80.19, "restaurant pizza"],
  ["Pizza Rustica", "", "~Doral", 25.79, -80.13, "restaurant pizza"],
  ["Café Bustelo", "5 Main St", "Miami", 25.76, -80.21, "cafe"],
]);
const names = (query) => matches(index, query, "Near ").map((p) => p.name);

test("a supermarket chain lists its stores, not the liquor shop beside them", () => {
  assert.deepEqual(names("publix"), ["Publix", "Publix", "Publix"]);
  assert.deepEqual(names("publix liquors"), ["Publix Liquors"]);
});
test("matches categories, Spanish words and accents, with name matches first", () => {
  assert.deepEqual(names("pizza"), ["Pizza Rustica", "Joe's"]);
  assert.deepEqual(names("pizzeria").sort(), ["Joe's", "Pizza Rustica"]);
  assert.deepEqual(names("cafe bustelo"), ["Café Bustelo"]);
  assert.deepEqual(names("pi"), []);
});
test("an approximate area is labelled as nearby", () => {
  assert.equal(matches(index, "rustica", "Near ")[0].address, "Near Doral");
});
test("sorts by distance and drops an address result already listed", () => {
  const local = matches(index, "publix", "Near ");
  const origin = { lat: 25.81, lon: -80.3 };
  const remote = [
    { name: "PUBLIX", address: "", lat: 25.8001, lon: -80.2 },
    { name: "Publix", address: "9 Far Rd", lat: 25.5, lon: -80.4 },
  ];
  const all = combine(local, remote, origin);
  assert.equal(all.length, 4);
  assert.equal(all[0].address, "2 Main St, Near Doral");
  assert.equal(all.at(-1).address, "9 Far Rd");
  assert.ok(Math.abs(miles({ lat: 25, lon: -80 }, { lat: 26, lon: -80 }) - 69.09) < 0.01);
});
test("the shipped place list is well formed and covers common searches", () => {
  const { license, places } = JSON.parse(
    readFileSync(new URL("../public/places.json", import.meta.url), "utf8"),
  );
  assert.match(license, /OpenStreetMap/);
  assert.ok(places.every((p) => p.length === 6 && p[0] && p[3] > 25 && p[3] < 26 && p[4] < -80));
  const shipped = indexPlaces(places);
  assert.ok(matches(shipped, "publix", "Near ").length > 45);
  assert.ok(matches(shipped, "pizza", "Near ").length > 100);
});
