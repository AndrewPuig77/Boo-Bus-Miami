// Service worker: lets the app open with a weak or no signal, shows commute alerts
// pushed by the server, and opens the map on click.
//
// Everything is fetched from the network first, so the app stays fresh. A saved copy
// is used only when the network fails or is too slow. Live data (buses, delays, trip
// plans, place search) is never saved here.

const CACHE = "ghostbus-v2";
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
      const page = await fetch("/", { cache: "reload" });
      if (!page.ok) throw new Error("App unavailable");
      const html = await page.clone().text();
      const files = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      await cache.addAll([...files, "/favicon.svg", "/manifest.webmanifest"]);
      await cache.put("/", page);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("ghostbus-") && name !== CACHE) await caches.delete(name);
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
  // Hashed same-origin bundles are identical across preload and module request headers.
  const saved = await cache.match(request, { ignoreVary: true });
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

// Tries the network; falls back to the saved copy if it fails or takes too long.
async function networkFirst(request, key = request) {
  const cache = await caches.open(CACHE);
  const network = fetch(request).then(async (response) => {
    if (response.status >= 500) return (await cache.match(key)) ?? response;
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

// A service worker cannot read the page's localStorage.
self.addEventListener("message", (event) => {
  const language = event.data?.language;
  if (language !== "en" && language !== "es") return;
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.put("/language", new Response(language))),
  );
});

// The server writes alerts in English (backend/app/alerts/checker.py and app/api/alerts.py).
async function notify(data) {
  const cache = await caches.open(CACHE);
  const language = await cache.match("/language");
  if (language && (await language.text()) === "es") {
    data.title = data.title
      ?.replace(/^Route (.+) at (.+) is canceled$/, "Ruta $1 de las $2 cancelada")
      .replace(/^Route (.+) at (.+) may not come$/, "La ruta $1 de las $2 podría no llegar")
      .replace(/^Route (.+) at (.+) has stopped moving$/, "La ruta $1 de las $2 no se mueve")
      .replace("Ya Viene Miami alerts are on", "Alertas de Ya Viene Miami activadas");
    data.body = data.body
      ?.replace(
        "You'll hear from us if your bus is canceled, has no GPS signal or stops moving.",
        "Te avisaremos si tu autobús se cancela, no tiene señal GPS o deja de moverse.",
      )
      .replace(
        "We can't see a GPS signal for this bus yet. ",
        "Aún no vemos la señal GPS de este autobús. ",
      )
      .replace(
        "No movement for 15 minutes, so it may be very late. ",
        "Lleva 15 minutos sin moverse y puede tardar mucho. ",
      )
      .replace(/(^|\. )At /, "$1Parada: ")
      .replace(" Next: ", " Próximo: ");
  }
  return self.registration.showNotification(data.title || "Ya Viene Miami", {
    body: data.body || "",
    tag: data.tag,
    icon: "/favicon.svg",
    badge: "/favicon.svg",
    data: { url: data.url || "/" },
  });
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(notify(data));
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
