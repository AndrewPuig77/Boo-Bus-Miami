// Service worker: lets the app open with a weak or no signal, shows commute alerts
// pushed by the server, and opens the map on click.
//
// Everything is fetched from the network first, so the app stays fresh. A saved copy
// is used only when the network fails or is too slow. Live data (buses, delays, trip
// plans, place search) is never saved here.

const CACHE = "ghostbus-v1";
const SLOW_NETWORK_MS = 4000;

// Data that changes at most daily: route list, route lines, stops and report cards.
const SAVED_API = [
  /^\/api\/routes$/,
  /^\/api\/routes\/[^/]+\/(shapes|stops|report)$/,
  /^\/api\/report-cards$/,
  /^\/api\/today$/,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.add("/").catch(() => {});
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    // Every page is the same app; keep one copy under "/".
    event.respondWith(networkFirst(request, "/"));
  } else if (url.pathname.startsWith("/assets/")) {
    // File names change with their content, so a saved copy is always right.
    event.respondWith(cacheFirst(request));
  } else if (url.pathname === "/favicon.svg" || url.pathname === "/manifest.webmanifest") {
    event.respondWith(networkFirst(request));
  } else if (SAVED_API.some((re) => re.test(url.pathname))) {
    event.respondWith(networkFirst(request));
  }
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

// Tries the network; falls back to the saved copy if it fails or takes too long.
async function networkFirst(request, key = request) {
  const cache = await caches.open(CACHE);
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(key, response.clone());
    return response;
  });
  const saved = await Promise.race([
    network.then(
      () => null,
      () => cache.match(key),
    ),
    new Promise((resolve) => setTimeout(resolve, SLOW_NETWORK_MS)).then(() => cache.match(key)),
  ]);
  if (saved) {
    network.catch(() => {}); // still updates the saved copy if it finishes later
    return saved;
  }
  return network;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Ghost Bus Miami", {
      body: data.body || "",
      tag: data.tag,
      icon: "/favicon.svg",
      badge: "/favicon.svg",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (client.url.startsWith(self.location.origin)) {
          await client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
