import { spanish } from "./language";
import "leaflet/dist/leaflet.css";
import "./styles/index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { SharedRide } from "./components/SharedRide";
import { applyDisplay } from "./display";

applyDisplay();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* A link from "Share my ride" opens one ride, not the whole app. */}
    {window.location.pathname === "/ride" ? <SharedRide /> : <App />}
  </StrictMode>,
);

// Keeps a copy of the app so it still opens with a weak signal (see public/sw.js).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then(async () => {
        const worker = await navigator.serviceWorker.ready;
        worker.active?.postMessage({ language: spanish ? "es" : "en" });
      })
      .catch(() => {});
  });
}
