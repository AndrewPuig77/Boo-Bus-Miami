import { useEffect, useRef, useState } from "react";

import type { LatLon } from "../api";
import { tidyName } from "../format";
import { tr } from "../language";
import { load, save } from "../storage";
import { CannotShare, type NewShare, type Share } from "../useShare";

export const ShareIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M12 15V3M7.5 7.5 12 3l4.5 4.5M5 12v8h14v-8" />
  </svg>
);

export const sharingWords = (share: Share) =>
  share.stopping
    ? tr("Stopping when you're back online…", "Se detendrá al volver la conexión…")
    : share.locating
      ? tr("Sharing ride and location", "Compartes viaje y ubicación")
      : tr("Sharing your ride", "Compartes tu viaje");

const denied = () =>
  tr(
    "Your phone didn't give its location. Allow it in your browser's settings to share it.",
    "Tu teléfono no dio su ubicación. Permítela en los ajustes del navegador para compartirla.",
  );

/** The sheet to send the link, and later to change or stop it. */
export function ShareRide({
  share,
  trip,
  to,
  onClose,
}: {
  share: Share;
  /** Null after the page reloads: a ride already shared can still be stopped. */
  trip: Pick<NewShare, "rides" | "arrive_at"> | null;
  to: (LatLon & { name?: string }) | null;
  onClose: () => void;
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(() => load("shareName", ""));
  const [showTo, setShowTo] = useState(true);
  // Asked every time: never remembered from another trip.
  const [locate, setLocate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const dialog = sheet.current;
    if (!dialog?.open) dialog?.showModal();
  }, []);
  const place = to?.name ? tidyName(to.name) : tr("a pin on the map", "un punto del mapa");
  const link = share.link;
  // The first button of the new view, or keyboards and screen readers would be left nowhere.
  const first = useRef<HTMLButtonElement>(null);
  const made = useRef(!!link);
  useEffect(() => {
    if (link && !made.current) first.current?.focus();
    made.current = !!link;
  }, [link]);

  const create = async () => {
    if (!trip) return;
    setBusy(true);
    setProblem("");
    save("shareName", name.trim());
    try {
      await share.start(
        {
          ...trip,
          name: name.trim() || null,
          destination: showTo && to ? { name: to.name ?? null, lat: to.lat, lon: to.lon } : null,
        },
        locate,
      );
    } catch (err) {
      setProblem(
        err instanceof CannotShare
          ? tr(
              "This trip can't be shared. Look for your trip again, then share the new one.",
              "Este viaje no se puede compartir. Busca tu viaje otra vez y comparte el nuevo.",
            )
          : tr(
              "Couldn't make a link. Check your connection and try again.",
              "No se pudo crear el enlace. Revisa tu conexión e inténtalo de nuevo.",
            ),
      );
    }
    setBusy(false);
  };
  const changeLocation = async (on: boolean) => {
    setProblem("");
    setLocate(on);
    if (await share.setLocating(on)) return;
    setLocate(false);
    setProblem(denied());
  };
  const send = async () => {
    if (!link) return;
    try {
      await navigator.share({ title: tr("Follow my ride", "Sigue mi viaje"), url: link });
    } catch {
      // They closed the phone's menu.
    }
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } catch {
      setProblem(link);
    }
  };

  const location = (
    <label>
      <input
        type="checkbox"
        checked={link ? share.locating : locate}
        onChange={(e) => changeLocation(e.target.checked)}
      />
      <span>
        {tr("Also share my live location", "Compartir también mi ubicación en vivo")}
        <small>
          {tr(
            "Updates only while Ya Viene Miami is open on your screen.",
            "Se actualiza solo mientras Ya Viene Miami está abierto en tu pantalla.",
          )}
        </small>
      </span>
    </label>
  );

  return (
    <dialog
      ref={sheet}
      className="share-sheet"
      aria-labelledby="share-title"
      onClose={onClose}
      // Escape closes this, not the trip behind it.
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="share-sheet__body">
        {link ? (
          <>
            <h2 id="share-title">{tr("Your ride is shared", "Tu viaje está compartido")}</h2>
            <p>
              {tr(
                "Anyone with this link can follow your ride. It stops by itself after your trip.",
                "Quien tenga este enlace puede seguir tu viaje. Se apaga solo después del viaje.",
              )}
            </p>
            {"share" in navigator && (
              <button
                ref={first}
                type="button"
                className="big-button big-button--main"
                onClick={send}
              >
                <ShareIcon />
                {tr("Send link", "Enviar enlace")}
              </button>
            )}
            <button
              ref={"share" in navigator ? undefined : first}
              type="button"
              className="big-button"
              onClick={copy}
            >
              <span aria-live="polite">
                {copied ? tr("Copied ✓", "Copiado ✓") : tr("Copy link", "Copiar enlace")}
              </span>
            </button>
            {location}
            <button
              type="button"
              className="big-button share-sheet__stop"
              onClick={() => {
                share.stop();
                onClose();
              }}
            >
              {tr("Stop sharing", "Dejar de compartir")}
            </button>
          </>
        ) : (
          <>
            <h2 id="share-title">{tr("Share my ride", "Compartir mi viaje")}</h2>
            <p>
              {tr(
                "Make a link so someone can follow your bus. Anyone who has it can see your ride until the trip ends.",
                "Crea un enlace para que alguien siga tu autobús. Quien lo tenga puede ver tu viaje hasta que termine.",
              )}
            </p>
            <label className="share-sheet__name">
              {tr("Your name (optional)", "Tu nombre (opcional)")}
              <input
                type="text"
                value={name}
                maxLength={30}
                autoComplete="given-name"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={showTo}
                onChange={(e) => setShowTo(e.target.checked)}
              />
              <span>
                {tr("Show where I'm going", "Mostrar adónde voy")}
                <small>{place}</small>
              </span>
            </label>
            {location}
            <button
              type="button"
              className="big-button big-button--main"
              disabled={busy || !trip}
              onClick={create}
            >
              {busy
                ? tr("Making your link…", "Creando el enlace…")
                : tr("Get link", "Crear enlace")}
            </button>
          </>
        )}
        {problem && (
          <p className="share-sheet__problem" role="alert">
            {problem}
          </p>
        )}
        <button type="button" className="big-button share-sheet__close" onClick={onClose}>
          {link ? tr("Close", "Cerrar") : tr("Cancel", "Cancelar")}
        </button>
      </div>
    </dialog>
  );
}
