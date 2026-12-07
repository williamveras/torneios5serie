export const BRASILIA_TIME_ZONE = "America/Sao_Paulo";

const clock = new Intl.DateTimeFormat("en-CA", {
  timeZone: BRASILIA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function localTimestamp(instant: Date) {
  const parts = Object.fromEntries(clock.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function brasiliaDate(instant = new Date()) {
  return localTimestamp(instant).split("T")[0];
}

export function brasiliaDateTime(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) return null;
  const wallTime = `${date}T${time.length === 5 ? `${time}:00` : time}`;
  const asUtc = Date.parse(`${wallTime}Z`);
  if (!Number.isFinite(asUtc) || new Date(asUtc).toISOString().slice(0, 19) !== wallTime) return null;

  // Start with the wall time treated as UTC, then correct for Brasília's offset.
  let instant = new Date(asUtc);
  for (let attempt = 0; attempt < 3; attempt++) {
    const actual = localTimestamp(instant);
    if (actual === wallTime) return instant;
    instant = new Date(instant.getTime() + asUtc - Date.parse(`${actual}Z`));
  }
  return null;
}
