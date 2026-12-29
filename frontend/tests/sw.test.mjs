import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

/** Runs the service worker with a made-up browser, and returns the notification it shows. */
async function shown(alert, language) {
  const listeners = {};
  let result;
  const cache = { match: async () => new Response(language) };
  const self = {
    location: { origin: "https://example.com" },
    addEventListener: (name, listener) => (listeners[name] = listener),
    registration: { showNotification: async (title, { body }) => (result = { title, body }) },
  };
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self,
    caches: { open: async () => cache },
    URL,
    Response,
  });
  let done;
  listeners.push({ data: { json: () => ({ ...alert }) }, waitUntil: (p) => (done = p) });
  await done;
  return result;
}

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every alert the server sends has a Spanish version", async () => {
  const next = "At NW 7 AV & 36 ST. Next: 8:25 AM.";
  const alerts = [
    ["Route 11 at 8:05 AM is canceled", next, "Ruta 11 de las 8:05 AM cancelada"],
    [
      "Route 11 at 8:05 AM may not come",
      "We can't see a GPS signal for this bus yet. " + next,
      "La ruta 11 de las 8:05 AM podría no llegar",
    ],
    [
      "Route 11 at 8:05 AM has stopped moving",
      "No movement for 15 minutes, so it may be very late. " + next,
      "La ruta 11 de las 8:05 AM no se mueve",
    ],
    [
      "Ya Viene Miami alerts are on",
      "You'll hear from us if your bus is canceled, has no GPS signal or stops moving.",
      "Alertas de Ya Viene Miami activadas",
    ],
  ];
  const server =
    read("../../backend/app/alerts/checker.py") + read("../../backend/app/api/alerts.py");
  for (const [title, body, spanish] of alerts) {
    // The server's own words, so changing them there fails here.
    const ending = title.replace(/^Route 11 at 8:05 AM /, "");
    const opening = body.replace(next, "").trim();
    assert.ok(server.includes(ending) && server.includes(opening), title);
    const es = await shown({ title, body }, "es");
    assert.equal(es.title, spanish);
    assert.doesNotMatch(es.body, /\b(At|Next|bus is|signal|movement|hear)\b/);
    if (body.includes(next)) assert.match(es.body, /Parada: NW 7 AV & 36 ST\. Próximo: 8:25 AM\.$/);
    assert.deepEqual(await shown({ title, body }, "en"), { title, body });
  }
});
