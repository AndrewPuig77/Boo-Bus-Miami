import { useState } from "react";

import {
  setTextSize,
  setTheme,
  TEXT_SIZES,
  textSize,
  theme,
  type TextSize,
  type Theme,
} from "../display";
import { spanish, tr } from "../language";
import { save } from "../storage";
import { InstallApp } from "./InstallApp";

function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; lang?: string; className?: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="setting">
      <legend>{label}</legend>
      <div className="setting__options">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            lang={o.lang}
            className={o.className}
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
          >
            {o.value === value && <span aria-hidden>✓ </span>}
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const SIZE_LABELS: Record<TextSize, string> = {
  normal: tr("Normal", "Normal"),
  large: tr("Large", "Grande"),
  largest: tr("Largest", "Muy grande"),
};

/** Personal settings, kept on this device. */
export function Settings({
  nearbyStart,
  onNearbyStart,
}: {
  /** Phones only: a computer always opens on the map. */
  nearbyStart?: boolean;
  onNearbyStart?: (on: boolean) => void;
}) {
  const [size, setSize] = useState(textSize);
  const [colors, setColors] = useState(theme);
  return (
    <section className="settings">
      <Choices<TextSize>
        label={tr("Text size", "Tamaño del texto")}
        value={size}
        options={TEXT_SIZES.map((value) => ({
          value,
          label: SIZE_LABELS[value],
          className: `setting--${value}`,
        }))}
        onChange={(next) => {
          setTextSize(next);
          setSize(next);
        }}
      />
      <Choices<Theme>
        label={tr("Colors", "Colores")}
        value={colors}
        options={[
          { value: "light", label: tr("Light", "Claro") },
          { value: "dark", label: tr("Dark", "Oscuro") },
          {
            value: "system",
            label: onNearbyStart
              ? tr("Same as my phone", "Igual que mi teléfono")
              : tr("Same as my computer", "Igual que mi computadora"),
          },
        ]}
        onChange={(next) => {
          setTheme(next);
          setColors(next);
        }}
      />
      <Choices<"en" | "es">
        label={tr("Language", "Idioma")}
        value={spanish ? "es" : "en"}
        options={[
          { value: "en", label: "English", lang: "en" },
          { value: "es", label: "Español", lang: "es" },
        ]}
        onChange={(next) => {
          if (next === (spanish ? "es" : "en")) return;
          save("language", next);
          window.location.reload();
        }}
      />
      {onNearbyStart && (
        <Choices<"map" | "stops">
          label={tr("When I open the app, show", "Al abrir la app, mostrar")}
          value={nearbyStart ? "stops" : "map"}
          options={[
            { value: "map", label: tr("The map", "El mapa") },
            { value: "stops", label: tr("Stops near me", "Paradas cerca de mí") },
          ]}
          onChange={(next) => onNearbyStart(next === "stops")}
        />
      )}
      <p className="setting__note">
        {tr("Saved on this device only.", "Se guarda solo en este dispositivo.")}
      </p>
      <InstallApp />
    </section>
  );
}
