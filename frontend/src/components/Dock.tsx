import { tr } from "../language";

export type Page = "Map" | "Plan" | "Stops" | "Saved" | "Reports" | "Settings";

export const PAGE_NAMES: Record<Page, string> = {
  Map: tr("Map", "Mapa"),
  Plan: tr("Plan", "Viaje"),
  Stops: tr("Stops", "Paradas"),
  Saved: tr("Saved", "Guardados"),
  Reports: tr("Reports", "Informes"),
  Settings: tr("Settings", "Ajustes"),
};

const BUTTONS: { page: Page; icon: string }[] = [
  { page: "Map", icon: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16" },
  { page: "Plan", icon: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6" },
  {
    page: "Stops",
    icon: "M5 17V6q0-3 7-3t7 3v11q0 2-2 2H7q-2 0-2-2 M5 12h14 M8 15h1 M15 15h1 M7 19v2 M17 19v2",
  },
  { page: "Saved", icon: "M6 3h12v18l-6-4-6 4z" },
  { page: "Reports", icon: "M4 3v17h17 M9 15v-4 M14 15V5 M19 15V8" },
];

/** Phones: the buttons along the bottom of the screen. */
export function Dock({ page, onOpen }: { page: Page; onOpen: (page: Page) => void }) {
  return (
    <nav className="dock" aria-label={tr("Navigation", "Navegación")}>
      {BUTTONS.map((button) => (
        <button
          key={button.page}
          aria-current={button.page === page ? "page" : undefined}
          onClick={() => onOpen(button.page)}
        >
          <svg
            width="23"
            height="23"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d={button.icon} />
          </svg>
          {PAGE_NAMES[button.page]}
        </button>
      ))}
    </nav>
  );
}
