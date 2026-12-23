/** "DOUGLAS ROAD STAT. RAIL SOUTHBOUND" is a platform; riders look for "Douglas Road Station". */
export function stationName(name: string): string {
  return name
    .replace(
      /([\s.])\s*STAT(\.\s*|\s+)RAIL\s+(NORTH|SOUTH)BOUND$/i,
      (m, before) => `${before.trim()} ${m === m.toUpperCase() ? "STATION" : "Station"}`,
    )
    .replace(/\s+RAIL\s+(NORTH|SOUTH)BOUND$/i, "");
}
