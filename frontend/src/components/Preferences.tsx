import { tr } from "../language";
import { useEffect, useState } from "react";
import { save } from "../storage";
import { spanish } from "../language";

interface InstallEvent extends Event {
  prompt(): Promise<void>;
}

export function Preferences() {
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(
    () => matchMedia("(display-mode: standalone)").matches,
  );
  useEffect(() => {
    function capture(e: Event) {
      e.preventDefault();
      setInstall(e as InstallEvent);
    }
    const done = () => setInstalled(true);
    window.addEventListener("beforeinstallprompt", capture);
    window.addEventListener("appinstalled", done);
    return () => {
      window.removeEventListener("beforeinstallprompt", capture);
      window.removeEventListener("appinstalled", done);
    };
  }, []);
  return (
    <section className="section">
      <button
        className="saved-row"
        lang={spanish ? "en" : "es"}
        onClick={() => {
          save("language", spanish ? "en" : "es");
          window.location.reload();
        }}
      >
        {spanish ? "Switch to English" : "Cambiar a español"}
      </button>
      {!installed &&
        (install ? (
          <button
            className="trip__map"
            onClick={() => {
              void install.prompt();
              setInstall(null);
            }}
          >
            {tr("Install Ghost Bus Miami", "Instalar Ghost Bus Miami")}
          </button>
        ) : (
          <details>
            <summary>{tr("Add to home screen", "Agregar a la pantalla de inicio")}</summary>
            <p>
              {tr(
                "Open your browser’s Share or menu button and choose Add to Home Screen if available.",
                "Abre Compartir o el menú del navegador y elige Agregar a la pantalla de inicio si está disponible.",
              )}
            </p>
          </details>
        ))}
    </section>
  );
}
