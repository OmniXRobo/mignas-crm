/** Is this an IANA time zone the runtime knows? */
export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Minutes the zone is ahead of UTC at this instant. */
function offsetMinutes(tz: string, at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** Midnight at the start of `at`'s day in `tz`, and of that week's Monday, as instants. */
export function dayAndWeekStart(tz: string, at = new Date()): { day: Date; week: Date } {
  const off = offsetMinutes(tz, at);
  const local = new Date(at.getTime() + off * 60_000);
  const midnightLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const back = (local.getUTCDay() + 6) % 7; // days since Monday
  const toInstant = (localMs: number) => {
    // The offset at midnight can differ from now's (a DST change today); use the one there.
    const guess = new Date(localMs - off * 60_000);
    return new Date(localMs - offsetMinutes(tz, guess) * 60_000);
  };
  return { day: toInstant(midnightLocal), week: toInstant(midnightLocal - back * 86_400_000) };
}
