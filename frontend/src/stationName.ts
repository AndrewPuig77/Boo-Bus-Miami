/** "DOUGLAS ROAD STAT. RAIL SOUTHBOUND" is a platform; riders look for "Douglas Road Station". */
export function stationName(name: string): string {
  return name
    .replace(/(\s)STAT(\.\s*|\s+)RAIL\s+(NORTH|SOUTH)BOUND$/i, (m, space) =>
      m === m.toUpperCase() ? `${space}STATION` : `${space}Station`,
    )
    .replace(/\s+RAIL\s+(NORTH|SOUTH)BOUND$/i, "");
}
