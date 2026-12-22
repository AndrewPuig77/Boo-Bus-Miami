const SIGN =
  '<path d="M12 2 22.5 20.5H1.5Z" fill="#facc15" stroke="#0f172a" stroke-width="2" stroke-linejoin="round"/>' +
  '<path d="M12 8.5V13.5M12 16.7V17" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/>';

/** The sign as HTML, for the corner of a vehicle on the map. */
export const cautionHtml = `<svg class="caution" viewBox="0 0 24 22" aria-hidden="true">${SIGN}</svg>`;

/** A yellow road sign: this bus is very late, but still coming. A red ✕ means don't wait. */
export function Caution({ size = 18 }: { size?: number }) {
  return (
    <svg
      className="caution"
      viewBox="0 0 24 22"
      width={size}
      height={size}
      aria-hidden
      dangerouslySetInnerHTML={{ __html: SIGN }}
    />
  );
}
