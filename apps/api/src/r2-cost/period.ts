function daysInMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Derive the operation-usage period_key from a UTC timestamp and the billing
 * start day. startDay=1 → "YYYY-MM". Otherwise → "YYYY-MM-DD" of the most recent
 * period boundary at or before `nowMs`, clamping startDay to the month length.
 */
export function derivePeriodKey(nowMs: number, startDay: number): string {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1; // 1..12

  if (startDay === 1) {
    return `${year}-${pad2(month)}`;
  }

  // Walk at most two iterations: current month, then previous.
  for (let i = 0; i < 2; i += 1) {
    const m = month - i;
    const y = m >= 1 ? year : year - 1;
    const normMonth = m >= 1 ? m : m + 12;
    const effDay = Math.min(startDay, daysInMonth(y, normMonth));
    const candidate = Date.UTC(y, normMonth - 1, effDay);

    if (candidate <= nowMs) {
      return `${y}-${pad2(normMonth)}-${pad2(effDay)}`;
    }
  }

  // Should not happen with a sane startDay and non-future clock; fall back to the
  // previous month's clamped boundary.
  const pm = month - 1 >= 1 ? month - 1 : 12;
  const py = month - 1 >= 1 ? year : year - 1;
  const effDay = Math.min(startDay, daysInMonth(py, pm));

  return `${py}-${pad2(pm)}-${pad2(effDay)}`;
}
