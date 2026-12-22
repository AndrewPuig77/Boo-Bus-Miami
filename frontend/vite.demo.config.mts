// Demo only: everything from the live site, except the endpoints this branch adds, which
// come from a local API fed with the live site's bus positions.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const site = "https://andrew-puig-ideapad-flex-5-16iau7.tail036940.ts.net";
const local = "http://ghostbus-api-demo:8000";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api/plan": { target: local },
      "/api/places": { target: local },
      "/api/trips": { target: local },
      "/api/vehicles/delays": { target: local },
      "/api/stops/nearby": { target: local },
      "/api": { target: site, changeOrigin: true },
      "/ws": { target: site, ws: true, changeOrigin: true },
    },
  },
});
